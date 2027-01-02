'use strict';
const {test,before}=require('node:test');
const assert=require('node:assert/strict');
let createRobot,createSkills,operate,PickTargetError;
before(async()=>{
  ({PickTargetError}=await import('../scripts/rua/camera.mjs'));
  ({createRobot}=await import('../FlagDive/plugins/robot/index.mjs'));
  ({createSkills}=await import('../scripts/rua/skills.mjs'));
  ({operate}=await import('../scripts/rua/autonomy.mjs'));
});

const pick={name:'pick',args:{x:500,y:500}};
const place={name:'place',args:{bin:'A'}};
function fixture({moving=false,refine,drift=false,verified=true,planner=false,loseAt,gripView,slip}={}){
  const state={tip:[-150,20,300],closed:false,opening:40,captured_ms:0};
  const calls=[],row={},requests=[];
  const driver={
    now:()=>state.captured_ms,read:()=>state,hold(){},
    async apply(name,args,guard){
      guard();
      calls.push([name,args]);
      if(name==='robot_move')state.tip=[args.x,args.y,args.z];
      else state.closed=args.closed;
      if(calls.length===loseAt)throw Error('Lost command receipt');
      if(drift&&calls.length===6)state.tip[0]=0;
      if(slip&&calls.length===6)state.opening=0;
      state.captured_ms+=10;
    }
  };
  const skills=createSkills({moving,refine,now:driver.now,tick(){state.captured_ms+=10}});
  const run=plan=>operate({arm:'skill',color:'red',moving,row,robot:createRobot({driver}),skills,planner,gripView,
    camera:async()=>Buffer.from('camera'+driver.now()).toString('base64'),
    propose:async input=>{
      requests.push(input);
      const next=plan[requests.length-1];
      if(!next)throw Error('No next proposal');
      return {...next,frames:2};
    },verify:()=>verified,settle(){}});
  return {run,state,requests,row,calls};
}

test('two independent proposals, seven guarded commands and a fresh second image',async()=>{
  const f=fixture({moving:true});
  await f.run([pick,place]);
  assert.equal(f.row.calls,2);
  assert.equal(f.calls.length,7);
  assert.deepEqual(f.calls[0],['robot_move',{x:51,y:-50,z:240}]);
  assert.deepEqual(f.calls[6],['robot_grip',{closed:false}]);
  assert.notEqual(f.requests[0].jpeg,f.requests[1].jpeg);
  assert.match(f.requests[1].taskPrompt,/CLOSED/);
  assert.deepEqual(f.requests.map(r=>r.tools.map(t=>t.name)),[['pick','place'],['pick','place']]);
  assert.deepEqual(f.row.steps.map(s=>s.motion.length),[4,3]);
});

test('the host cannot insert place, accept another bin or repeat pick while closed',async()=>{
  for(const [plan,reason] of [
    [[pick],/No next/],[[pick,pick],/open gripper/],
    [[pick,{name:'place',args:{bin:'B'}}],/Bin not authorized/]
  ]){
    const f=fixture();
    await assert.rejects(f.run(plan),reason);
    assert.equal(f.calls.length,4);
    assert.equal(f.state.closed,true);
  }
});

test('invalid skill or unsafe point leaves the world untouched',async()=>{
  for(const action of [place,{name:'robot_move',args:{x:0,y:0,z:120}},
    {name:'pick',args:{x:500,y:0}},{name:'pick',args:{x:500,y:500,id:2}},
    {name:'pick',args:{x:'500',y:500}}]){
    const f=fixture();
    await assert.rejects(f.run([action]));
    assert.equal(f.calls.length,0);
  }
});

test('centering cannot renew a stale decision frame',async()=>{
  const f=fixture({refine:async(jpeg,point)=>{f.state.captured_ms+=201;return point}});
  await assert.rejects(f.run([pick]),/Stale robot frame/);
  assert.equal(f.calls.length,0);
});

test('planner observes without dispatch and replaces a stale pick with a fresh proposal',async()=>{
  let first=true;
  const f=fixture({planner:true,refine:async(jpeg,point)=>{
    if(first){f.state.captured_ms+=201;first=false}
    return point;
  }});
  await f.run([pick,{name:'pick',args:{x:550,y:500}},{name:'observe',args:{}},place]);
  assert.deepEqual(f.requests.map(r=>r.tools.map(t=>t.name)),
    [['pick','observe'],['pick','observe'],['place','observe'],['place']]);
  assert.match(f.requests[1].taskPrompt,/stale robot frame/i);
  assert.notEqual(f.requests[0].jpeg,f.requests[1].jpeg);
  assert.equal(f.calls.length,7);
  assert.equal(f.calls[0][1].x,64);
  assert.equal(f.row.commands,2);
  assert.equal(new Set(f.row.steps.map(s=>s.frame)).size,4);
});

test('a rejected point and explicit observation consume the same finite budget',async()=>{
  const outside={name:'pick',args:{x:500,y:0}};
  const f=fixture({planner:true});
  await assert.rejects(f.run([outside,{name:'observe',args:{}},outside,pick]),/budget/);
  assert.equal(f.requests.length,3);
  assert.match(f.requests[1].taskPrompt,/outside pickup/);
  assert.deepEqual(f.calls,[]);
  const invalid=fixture({planner:true});
  await assert.rejects(invalid.run([{name:'observe',args:{bin:'B'}}]),/Invalid observation/);
  assert.equal(invalid.calls.length,0);
});

test('planner never retries after a lost close or release receipt',async()=>{
  for(const loseAt of [3,7]){
    const f=fixture({planner:true,loseAt});
    await assert.rejects(f.run([pick,place,pick,place]),/Lost command receipt/);
    assert.equal(f.requests.length,loseAt===3?1:2);
    assert.equal(f.calls.length,loseAt);
  }
});

test('one new front image after a pick permits only a scoped place or a hold',async()=>{
  const front=Buffer.from('front').toString('base64');
  const f=fixture({planner:true,gripView:async frame=>{
    assert.equal(frame.closed,true);
    assert.equal(frame.tip_mm[2],240);
    return {jpeg:front,point:{x:500,y:500}};
  }});
  await f.run([pick,place]);
  assert.equal(f.requests.length,2);
  assert.equal(f.requests[1].jpeg,front);
  assert.deepEqual(f.requests[1].tools.map(t=>t.name),['place','stop_transfer']);
  assert.deepEqual(f.requests[1].tools[0].parameters.properties.bin.enum,['A']);
  assert.equal(f.row.steps[1].view,'front');
  assert.equal(f.calls.length,7);
});

test('a front miss refreshes only the observation after an acknowledged pick',async()=>{
  const frames=[],jpeg=Buffer.from('fresh').toString('base64');
  const f=fixture({planner:true,gripView:async frame=>{
    frames.push(frame.frame);
    if(frames.length===1)throw new PickTargetError('Missing parcel');
    return {jpeg,point:{x:500,y:500}};
  }});
  await f.run([pick,place]);
  assert.equal(frames.length,2);
  assert.ok(frames[1]>frames[0]);
  assert.equal(f.row.missedGripFrame,frames[0]);
  assert.equal(f.row.steps[1].frame,frames[1]);
  assert.deepEqual(f.row.steps.map(s=>s.name),['pick','place']);
  assert.equal(f.requests[1].jpeg,jpeg);
  assert.equal(f.calls.length,7);
});

test('front refresh is bounded, shares the capture budget and rechecks the grip',async()=>{
  const {ParcelColorError}=await import('../scripts/rua/camera.mjs');
  const miss=new PickTargetError('Missing parcel');
  const outside={name:'pick',args:{x:500,y:0}};
  for(const [prior,error,slip,pattern,expected] of [
    [[],miss,false,/Missing parcel/,2],
    [[outside,{name:'observe',args:{}}],miss,false,/budget/,1],
    [[],Error('Camera transport'),false,/Camera transport/,1],
    [[],new ParcelColorError(),false,/Parcel color mismatch/,1],
    [[],Error('Grip crop outside camera frame'),false,/outside camera frame/,1],
    [[],miss,true,/Unconfirmed lifted grip/,1]
  ]){
    let reads=0;
    const f=fixture({planner:true,gripView:async()=>{
      reads++;
      if(slip)f.state.opening=0;
      throw error;
    }});
    await assert.rejects(f.run([...prior,pick,place]),pattern);
    assert.equal(reads,expected);
    assert.equal(f.requests.length,prior.length+1);
    assert.equal(f.calls.length,4);
    assert.equal(f.state.closed,true);
  }
});

test('side view never supplies a missing place proposal or overrides slip, silence or refusal',async()=>{
  const gripView=async()=>({jpeg:Buffer.from('front').toString('base64'),point:{x:500,y:500}});
  for(const point of [null,{x:566,y:500},{x:500,y:NaN}]){
    const bad=fixture({planner:true,gripView:async()=>({...await gripView(),point})});
    await assert.rejects(bad.run([pick,place]),/outside gripper center/);
    assert.equal(bad.requests.length,1);
    assert.equal(bad.calls.length,4);
  }
  for(const [plan,pattern] of [
    [[pick],/No next proposal/],
    [[pick,{name:'stop_transfer',args:{}}],/Placement withheld/],
    [[pick,{name:'observe',args:{}}],/Expected place or stop_transfer/],
    [[pick,{name:'place',args:{bin:'B'}}],/Bin not authorized/]
  ]){
    const f=fixture({planner:true,gripView});
    await assert.rejects(f.run(plan),pattern);
    assert.equal(f.calls.length,4);
    assert.equal(f.state.closed,true);
  }
  const empty=fixture({planner:true,gripView});
  empty.state.opening=0;
  await assert.rejects(empty.run([pick,place]),/Unconfirmed lifted grip/);
  assert.equal(empty.requests.length,1);
  const slip=fixture({planner:true,gripView,slip:true});
  await assert.rejects(slip.run([pick,place]),/Release not authorized/);
  assert.equal(slip.calls.length,6);
  assert.equal(slip.state.closed,true);
  const stale=fixture({planner:true,gripView:async()=>{
    stale.state.captured_ms+=201;
    return gripView();
  }});
  await assert.rejects(stale.run([pick,place]),/Stale robot frame/);
  assert.equal(stale.calls.length,4);
});

test('place needs live authorization and independently verified retention',async()=>{
  const drift=fixture({drift:true});
  await assert.rejects(drift.run([pick,place]),/Release not authorized/);
  assert.equal(drift.calls.length,6);
  assert.equal(drift.state.closed,true);
  const miss=fixture({verified:false});
  await assert.rejects(miss.run([pick,place]),/Effect not verified/);
  assert.equal(miss.row.commands,2);
});

test('speech invalidates a place in motion and only a fresh revision may release',async()=>{
  const {TaskState}=require('../FlagDive/solo/task-state.cjs');
  const {armInterrupt,applyInstruction}=await import('../FlagDive/plugins/robot/interrupt.mjs');
  const task=new TaskState({plan:[{kind:'deposit',item:0,bin:'A'},{kind:'deposit',item:1,bin:'A'}]});
  const next=task.snapshot().steps[1].step_id;
  const feed=armInterrupt(task,0,0);
  const state={tip:[0,-50,240],closed:true,opening:40,captured_ms:0};
  const calls=[];
  let ticket;
  const robot=createRobot({driver:{
    now:()=>state.captured_ms,read:()=>state,hold(){assert.equal(state.closed,true)},
    async apply(name,args,guard){
      calls.push({name,args});
      state.captured_ms+=10;
      if(!ticket){
        feed(Buffer.alloc(640,32),0);
        ticket=feed(Buffer.alloc(640,32),20);
        guard();
      }
      if(name==='robot_move')state.tip=[args.x,args.y,args.z];
      else state.closed=args.closed;
    }
  }});
  const skills=createSkills({});
  const run=(generation,bin)=>robot.run({task,generation,index:0,model:'test',
    execute:(step,{capture,dispatch})=>skills.invoke({
      step,capture,dispatch,frame:capture(),id:'p'+generation,model:'test',deadline(){},
      choice:{name:'place',args:{bin}}
    }),
    allowRelease:(step,live)=>step.bin==='C'&&live.tip_mm[0]===270,verify:()=>!state.closed
  });
  await assert.rejects(run(0,'A'),/Superseded|paused/);
  assert.equal(calls.length,1);
  assert.equal(state.closed,true);
  await assert.rejects(applyInstruction(task,ticket,'C',()=> 'unknown'),/still unknown/);
  assert.equal(await applyInstruction(task,ticket,'C',()=> 'absent'),'redirected');
  await assert.rejects(run(0,'A'),/Superseded/);
  await run(task.generation,'C');
  assert.deepEqual(calls.map(c=>c.args.x??c.args.closed),[-270,270,270,false]);
  assert.equal(task.snapshot().steps[1].step_id,next);
  assert.equal(task.snapshot().confirmed,1);
});

test('three-way report aligns all fixtures and keeps assistance and failures separate',async()=>{
  const {summarize}=await import('../scripts/rua/skill-report.mjs');
  const base=require('../docs/rua-autonomous.json');
  const raw=require('../docs/rua-skills.json');
  const centered=require('../docs/rua-skills-centered.json');
  const result=summarize(base,raw.toReversed());
  assert.deepEqual(result.map(r=>[r.pairs,r.gui.successes,r.native.successes,r.skill.successes]),
    [[6,0,4,3],[6,0,3,2],[12,0,7,5]]);
  assert.deepEqual(result[2].skill,{successes:5,lifts:5,calls:20});
  assert.deepEqual(summarize(base,centered)[2].skill,{successes:8,lifts:9,calls:21});
  assert.throws(()=>summarize(base,raw.slice(1)),/unmatched/);
  assert.throws(()=>summarize(base,[centered[0],...raw.slice(1)]),/mixed/);
  const changed=structuredClone(raw);
  changed[0].image=changed[0].skill.steps[0].image='different';
  assert.throws(()=>summarize(base,changed),/mismatched/);
  assert.throws(()=>summarize(base,[...raw,changed[0]]),/duplicate/);
  const bad=structuredClone(raw);
  bad[0].skill.lift=false;
  assert.throws(()=>summarize(base,bad),/malformed/);
});
