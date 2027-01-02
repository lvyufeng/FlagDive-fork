'use strict';
const {test,before}=require('node:test');
const assert=require('node:assert/strict');

let manifest,runOrders,spokenRedirect,PickTargetError;
before(async()=>{
  ({manifest,runOrders,spokenRedirect}=await import('../scripts/rua/order-planner.mjs'));
  ({PickTargetError}=await import('../scripts/rua/camera.mjs'));
});
const orders=[
  {id:42,color:'red',bin:'A'},
  {id:7,color:'blue',bin:'A'},
  {id:19,color:'red',bin:'C'}
];

test('speech authorizes only a valid bin for a still pending order',()=>{
  const pending=orders.slice(1);
  assert.deepEqual(spokenRedirect('order19:B',pending,3),{id:19,bin:'B',revision:3});
  for(const intent of ['order42:A','order99:C','order7:D','order07:B','unclear',['order7:A']])
    assert.throws(()=>spokenRedirect(intent,pending,3),/No authorized spoken redirect/);
});

function trial(options={}){
  const {sequence=[7,42,19],onLift,delay=0,fault,replan=false,misses=[]}=options;
  const state={tip:[0,20,240],closed:false,opening:110};
  const abort=new AbortController();
  const commands=[],requests=[],row={},observations=[],verified=[];
  let time=0,reading=false,selections=0,picks=0,checks=0;
  const driver={
    now:()=>time,read:()=>({...state,captured_ms:time}),hold(){},
    async apply(name,args,guard){
      assert.equal(reading,false);
      guard();
      commands.push({name,args});
      if(name==='robot_move')state.tip=[args.x,args.y,args.z];
      else{
        state.closed=args.closed;
        state.opening=args.closed?49:110;
        if(fault==='lost'&&!args.closed)throw Error('Lost release receipt');
      }
      time+=10;
    }
  };
  const clock={async during(fn){
    assert.equal(reading,false);
    reading=true;
    try{return await fn()}finally{reading=false}
  }};
  const run=()=>runOrders({orders:options.orders??orders,driver,clock,row,onLift,replan,signal:abort.signal,
    recoveryRounds:options.rounds,appendAfterFirst:options.appendAfterFirst,
    readback:options.readback,
    authorizeRecovery:options.authorize&&((request)=>{
      assert(reading);
      time+=1100;
      return options.authorize(request,abort);
    }),
    visible:options.visible&&((jpeg,color)=>{
      assert(reading);
      time+=60;
      return options.visible(jpeg,color);
    }),
    tick:async()=>{time+=10},
    camera:async()=>{assert(reading);return 'camera-'+time},
    center:options.center??(async(_,point,wide,color)=>{
      assert(reading);
      if(fault!=='frozen')time+=40;
      if(misses.includes(picks))throw new PickTargetError('Missing '+color);
      return point;
    }),
    async gripView(frame,color){
      assert(reading);
      observations.push({frame,color});
      time+=fault==='stale'&&observations.length===2?210:50;
      return {jpeg:'front-'+time,point:{x:500,y:500}};
    },
    async propose(request){
      assert(reading);
      requests.push(request);
      if(fault!=='frozen'||request.arm==='orders')time+=900;
      if(request.arm==='orders'){
        const id=sequence[selections++];
        if(fault==='abort-replan'&&selections===2)abort.abort();
        if(id==='stop')return {name:'stop_transfer',args:{}};
        return {name:'choose_order',args:{id}};
      }
      if(request.tools[0].name==='pick'){
        if(!picks++)time+=delay;
        return {name:'pick',args:{x:500,y:500}};
      }
      if(fault==='cancel')abort.abort();
      if(fault==='slip')state.opening=0;
      if(fault==='drift')state.tip[0]+=15;
      if(fault==='stop')return {name:'stop_transfer',args:{}};
      const [bin]=request.tools[0].parameters.properties.bin.enum;
      return {name:'place',args:{bin:fault==='wrong'?'C':bin}};
    },
    verify(receipt,previous){
      assert.deepEqual(previous,verified);
      if(fault==='unknown'&&verified.length===1)return false;
      verified.push(receipt);
      return true;
    }
  });
  return {run,commands,requests,row,observations,verified,state,
    releases:()=>commands.filter(c=>c.name==='robot_grip'&&!c.args.closed).length};
}

const grant=({taskId,kind,generation,revision})=>({authorized:true,taskId,kind,generation,revision});
const two=orders.slice(0,2);

test('a trusted append preserves the first receipt, correction and arrival order',async()=>{
  const f=trial({orders:two,onLift:({id,revision})=>id===7?{revision,id:42,bin:'B'}:null,
    appendAfterFirst:request=>{
      assert.equal(request.revision,1);
      assert.deepEqual(request.verified.map(o=>o.id),[7]);
      assert.deepEqual(request.pending.map(o=>o.id),[42]);
      return {...grant(request),order:orders[2]};
    },
    readback:receipts=>receipts.length===1&&receipts[0].id===7});
  const done=await f.run();
  assert.deepEqual(done.map(o=>[o.id,o.bin,o.revision]),[[7,'A',1],[42,'B',2],[19,'C',2]]);
  assert.deepEqual(f.row.pending,[]);
  assert.deepEqual(f.row.turns.map(t=>t.eligible),[[7,42],[42],[19]]);
  assert.deepEqual(f.row.queueEvents.map(e=>[e.kind,e.order.id]),[['append',19]]);
  assert.equal(f.releases(),3);
});

test('stale, duplicate and unverified append requests leave the verified prefix untouched',async()=>{
  for(const [patch,readback,reason] of [
    [{generation:-1},true,/stale/],[{revision:-1},true,/stale/],[{authorized:false},true,/authorization/],
    [{order:orders[1]},true,/Invalid order/],[{},false,/readback/]
  ]){
    const f=trial({orders:two,readback:()=>readback,
      appendAfterFirst:q=>({...grant(q),order:orders[2],...patch})});
    await assert.rejects(f.run(),reason);
    assert.equal(f.row.status,'paused');
    assert.deepEqual(f.row.verified.map(o=>o.id),[7]);
    assert.deepEqual(f.row.pending.map(o=>o.id),[42]);
    assert.equal(f.releases(),1);
    assert.deepEqual(f.row.queueEvents,[]);
  }
});

test('fresh recovery rounds preserve the confirmed prefix, target revision and miss history',async()=>{
  let checks=0;
  const calls=[];
  const f=trial({orders:two,replan:true,rounds:2,visible:()=>![2,3].includes(++checks),
    authorize:request=>{
      calls.push(request);
      assert.equal(request.failures[0].id,42);
      assert.equal(request.failures[0].history.length,request.round+1);
      assert.deepEqual(request.pending.map(o=>[o.id,o.bin]),[[42,'B']]);
      request.pending[0].bin='C';
      return grant(request);
    },readback:confirmed=>confirmed.length===1&&confirmed[0].id===7,
    onLift:({id,revision})=>id===7?{id:42,bin:'B',revision}:null});
  const done=await f.run();
  assert.deepEqual(done.map(o=>[o.id,o.bin]),[[7,'A'],[42,'B']]);
  assert.deepEqual(calls.map(c=>[c.revision,c.round]),[[1,0],[1,1]]);
  assert.ok(calls[1].generation>calls[0].generation);
  const frames=f.row.turns.slice(1).map(t=>t.recheck);
  assert.equal(frames.length,3);
  assert.ok(frames.every((v,i)=>!i||v.ms>frames[i-1].ms&&v.frame>frames[i-1].frame));
  assert.equal(f.row.failures[0].history.length,2);
  assert.equal(f.requests.length,6);
  assert.equal(f.releases(),2);
});

test('recovery rejects stale grants, refused readback, cancellation and exhausted rounds',async()=>{
  for(const [authorize,readback,reason] of [
    [q=>({...grant(q),generation:-1}),true,/stale/],
    [q=>({...grant(q),taskId:'other-task'}),true,/stale/],
    [q=>({...grant(q),kind:'append'}),true,/stale/],
    [q=>({...grant(q),revision:2}),true,/stale/],
    [grant,false,/readback/],
    [(q,abort)=>{abort.abort();return grant(q)},true,/abort/i],
    [grant,true,/No visible pending target/]
  ]){
    const f=trial({replan:true,rounds:1,authorize,readback:()=>readback,visible:()=>false});
    await assert.rejects(f.run(),reason);
    assert.deepEqual(f.commands,[]);
    assert.equal(f.requests.length,1);
    assert.equal(f.row.turns.length,authorize===grant&&readback?2:1);
  }
});

test('no recovery after a lost receipt, unverified delivery or attempted return motion',async()=>{
  for(const fault of ['lost','unknown','return']){
    let n=0;
    const f=trial({replan:true,rounds:2,fault,readback:()=>true,
      visible:()=>fault!=='return'||++n<3,
      authorize:()=>assert.fail('No authorization after commands')});
    await assert.rejects(f.run(),/Lost release receipt|Effect not verified|Observation budget exhausted/);
    assert.deepEqual(f.row.queueEvents,[]);
    assert.equal(f.releases(),fault==='unknown'?2:1);
  }
});

test('two resumed rounds do not replace the original per-order policy or its exhausted budget',async()=>{
  let checks=0;
  const f=trial({orders:two,replan:true,rounds:3,authorize:grant,readback:()=>true,
    sequence:[7,7,7],visible:()=>[4,5,9,10].includes(++checks)});
  await assert.rejects(f.run(),/Observation budget exhausted/);
  assert.equal(checks,11);
  assert.deepEqual(f.row.turns.map(t=>t.round),[0,1,2]);
  assert.deepEqual(f.row.queueEvents.map(e=>e.kind),['resume','resume']);
  assert.equal(f.requests.length,3);
  assert.deepEqual(f.commands,[]);
});

test('an append callback cannot run before verification and an interrupted grant cannot restart',async()=>{
  const unverified=trial({orders:two,fault:'lost',readback:()=>true,
    appendAfterFirst:()=>assert.fail('No order admission after a lost receipt')});
  await assert.rejects(unverified.run(),/Lost release receipt/);
  assert.deepEqual(unverified.row.queueEvents,[]);
  const f=trial({orders:two,replan:true,rounds:1,visible:()=>false,
    authorize:(request,abort)=>{abort.abort();return grant(request)},
    readback:()=>assert.fail('Cancelled grants cannot request readback')});
  await assert.rejects(f.run(),/abort/i);
  assert.equal(f.row.status,'cancelled');
  assert.deepEqual(f.commands,[]);
});

test('manifest validation and eligibility protect parcel identity before motion',async()=>{
  for(const bad of [[],[...orders,orders[0]],[orders[0],orders[2]],
    [orders[0],{...orders[1],id:42}],[{...orders[0],bin:'Z'}],[{...orders[0],item:0}]])
    assert.throws(()=>manifest(bad));
  for(const id of [19,999,'7']){
    const f=trial({sequence:[id]});
    await assert.rejects(f.run(),/Order unavailable/);
    assert.deepEqual(f.commands,[]);
  }
});

test('model chooses non-FIFO orders, a delayed pick relocalizes, and a future revision is isolated',async()=>{
  const f=trial({delay:2600,onLift:({id,revision})=>id===7?{id:19,bin:'B',revision}:null});
  const done=await f.run();
  assert.deepEqual(done.map(o=>[o.id,o.bin]),[[7,'A'],[42,'A'],[19,'B']]);
  assert.equal(orders[2].bin,'C');
  assert.equal(f.row.status,'complete');
  assert.equal(f.releases(),3);
  assert.deepEqual(f.row.turns.map(t=>t.eligible),[[7,42],[42],[19]]);
  assert.equal(f.requests.filter(r=>r.arm==='orders').length,3);
  assert.equal(f.requests.length,10);
  assert.notEqual(f.requests[1].jpeg,f.requests[2].jpeg);
  assert.ok(f.row.turns[0].tracks[0].expired.age>3000);
  assert.deepEqual(f.observations.map(v=>v.color),['blue','blue','red','red','red','red']);
  for(const t of f.row.turns){
    assert.ok(t.grip[1].ms-t.grip[0].ms>200);
    assert.equal(t.tracks[0].views.length,3);
  }
  assert.doesNotMatch(JSON.stringify(f.requests),/settled|game\.held|privileged/);
});

test('fresh selection can defer a miss and still honor a redirect to the deferred ID',async()=>{
  const f=trial({replan:true,misses:[1],sequence:[7,42,7,19],
    onLift:({id,revision})=>id===42?{id:7,bin:'B',revision}:null});
  const done=await f.run();
  assert.deepEqual(done.map(o=>[o.id,o.bin]),[[42,'A'],[7,'B'],[19,'C']]);
  const [first,second]=f.row.turns;
  assert.deepEqual(first.selections.map(s=>s.id),[7,42]);
  assert.deepEqual(first.tracks.map(t=>t.orderId),[7,42]);
  assert.deepEqual(first.choices[0].motion,[]);
  assert.deepEqual(second.eligible,[7]);
  assert.equal(second.revision,1);
  assert.equal(f.releases(),3);
  const frames=[first.selections[0],first.tracks[0],first.selections[1],first.tracks[1]];
  for(let i=1;i<frames.length;i++){
    assert.ok(frames[i].frame>frames[i-1].frame);
    assert.ok(frames[i].ms>frames[i-1].ms);
  }
  const retry=f.requests[2];
  assert.deepEqual(retry.tools.map(t=>t.name),['choose_order','stop_transfer']);
  assert.deepEqual(retry.tools[0].parameters.properties.id.enum,[7,42]);
  assert.match(retry.taskPrompt,/in sequence: 7\./);
  assert.doesNotMatch(retry.taskPrompt,/Missing blue|settled|held|19/);
  assert.equal(new Set(f.requests.slice(0,4).map(r=>r.jpeg)).size,4);
  assert.match(f.requests[3].taskPrompt,/red parcel/);
  assert.equal(f.requests.length,11);
});

test('a hidden target yields to another order before pick and requires a new image on return',async()=>{
  const seen=[];
  const f=trial({replan:true,sequence:[7,42,7,19],visible:(jpeg,color)=>{
    seen.push([jpeg,color]);
    return seen.length>2;
  }});
  assert.deepEqual((await f.run()).map(o=>o.id),[42,7,19]);
  assert.deepEqual(seen.map(s=>s[1]),['blue','blue','red','red','blue','blue','red']);
  assert.equal(f.row.turns[0].tracks[0].insufficientColor,true);
  assert.equal(f.row.turns[0].choices.length,2);
  assert.equal(f.requests[1].arm,'orders');
  assert.deepEqual(f.requests[1].tools[0].parameters.properties.id.enum,[42]);
  assert.equal(f.requests[1].jpeg,seen[1][0]);
  assert.equal(f.requests[1].jpeg,seen[2][0]);
  assert.equal(f.requests[2].jpeg,seen[3][0]);
  assert.notEqual(seen[2][0],seen[3][0]);
  assert.notEqual(seen[4][0],seen[5][0]);
  assert.doesNotMatch(JSON.stringify(f.requests),/occlusion|removal|insufficientColor|maskedFrames/);
});

test('a missing parcel preserves verified work and blocks even the return to the belt',async()=>{
  const f=trial({replan:true,sequence:[7,42,7],visible:(_,color)=>color!=='blue'});
  await assert.rejects(f.run(),/Remaining target not visible/);
  assert.deepEqual(f.row.verified.map(o=>o.id),[42]);
  assert.equal(f.row.status,'paused');
  assert.equal(f.row.turns[1].recheck.orderId,7);
  assert.equal(f.releases(),1);
  assert.deepEqual(f.commands.at(-1),{name:'robot_grip',args:{closed:false}});
  assert.equal(f.requests.length,4);
});

test('visibility vetoes share the localization budget and malformed results stop immediately',async()=>{
  const empty=trial({visible:()=>false});
  await assert.rejects(empty.run(),/Observation budget exhausted/);
  assert.equal(empty.row.turns[0].tracks.length,3);
  assert.equal(empty.requests.length,1);
  assert.deepEqual(empty.commands,[]);
  let checks=0;
  const mixed=trial({visible:()=>++checks===2,misses:[1]});
  await assert.rejects(mixed.run(),/Observation budget exhausted/);
  assert.equal(checks,3);
  assert.deepEqual(mixed.commands,[]);
  const malformed=trial({replan:true,visible:()=>null});
  await assert.rejects(malformed.run(),/Invalid belt visibility/);
  assert.equal(malformed.requests.length,1);
  assert.deepEqual(malformed.commands,[]);
});

test('a filtered ID, model refusal or an empty belt cannot authorize any pick',async()=>{
  for(const [id,reason] of [[7,/Order unavailable/],['stop',/Replanning stopped/]]){
    const f=trial({replan:true,sequence:[7,id],visible:(_,color)=>color==='red'});
    await assert.rejects(f.run(),reason);
    assert.deepEqual(f.row.turns[0].selections[1].offered,[42]);
    assert.equal(f.requests.length,2);
    assert.deepEqual(f.commands,[]);
  }
  const f=trial({replan:true,visible:()=>false});
  await assert.rejects(f.run(),/No visible pending target/);
  assert.deepEqual(f.row.turns[0].selections[1].offered,[]);
  assert.equal(f.requests.length,1);
  assert.deepEqual(f.commands,[]);
});

test('a target disappearing during delayed inference blocks replacement and motion',async()=>{
  const checks=[];
  const f=trial({replan:true,delay:2600,visible:(jpeg,color)=>{
    checks.push([jpeg,color]);
    return checks.length===1;
  }});
  await assert.rejects(f.run(),/No visible pending target/);
  const track=f.row.turns[0].tracks[0];
  assert.ok(track.expired.age>3000);
  assert.equal(track.insufficientColor,true);
  assert.equal(track.replacement,undefined);
  assert.notEqual(checks[0][0],checks[1][0]);
  assert.deepEqual(checks.map(c=>c[1]),['blue','blue','blue','red']);
  assert.equal(f.requests.length,2);
  assert.deepEqual(f.commands,[]);
});

test('the E4 fault starts once, masks for five seconds or removes only arrival zero',async()=>{
  const {visibilityTrial}=await import('../scripts/rua/visibility.mjs');
  const game={cfg:{n:3},spawned:2,t:17,closed:false,held:null,classify:()=>'belt',
    parts:[{q:2,v:1}],data:{qpos:new Float64Array(16).fill(1),qvel:new Float64Array(14).fill(2)}};
  const row={};
  const screen=visibilityTrial(game,'occlusion',row);
  assert.equal(game.cfg.n,2);
  assert.equal(screen.occluded(),false);
  screen.afterSelection();
  game.t=21.99;
  screen.afterSelection();
  assert.equal(screen.occluded(),true);
  game.t=22;
  assert.equal(screen.occluded(),false);
  assert.equal(row.fault.maskedFrames,1);
  const removal=visibilityTrial(game,'removal',{});
  removal.afterSelection();
  assert.equal(removal.occluded(),false);
  assert.deepEqual([...game.data.qpos.slice(0,6)],[1,1,1.5,0,-.70,1]);
  assert.deepEqual([...game.data.qvel.slice(0,8)],[2,0,0,0,0,0,0,2]);
  game.closed=true;
  assert.throws(()=>visibilityTrial(game,'removal',{}).afterSelection(),/Invalid intervention/);
});

test('reselection can keep the original order, while the baseline retries it directly',async()=>{
  for(const replan of [false,true]){
    const f=trial({replan,misses:[1],sequence:replan?[7,7,42,19]:[7,42,19]});
    const done=await f.run();
    assert.deepEqual(done.map(o=>o.id),[7,42,19]);
    assert.equal(f.requests.filter(r=>r.arm==='orders').length,replan?4:3);
    assert.equal(f.releases(),3);
  }
});

test('switching orders cannot replenish the observation budget, even across a verified turn',async()=>{
  const f=trial({replan:true,misses:[1,2,4],sequence:[7,7,42,7]});
  await assert.rejects(f.run(),/Observation budget exhausted/);
  assert.deepEqual(f.row.verified.map(o=>o.id),[42]);
  assert.equal(f.releases(),1);
  assert.equal(f.row.turns[1].selections.length,1);
  assert.deepEqual(f.row.turns[1].choices[0].motion,[]);
  const alternating=trial({replan:true,misses:[1,2,3,4,5],sequence:[7,42,7,42,7]});
  await assert.rejects(alternating.run(),/Observation budget exhausted/);
  assert.equal(alternating.requests.length,10);
  assert.deepEqual(alternating.commands,[]);
});

test('reselection follows a failed replacement fix and never replays an uncertain release',async()=>{
  for(const fault of ['lost','unknown']){
    const f=trial({replan:true,delay:2600,misses:[2],sequence:[7,42,7,19],fault});
    await assert.rejects(f.run(),/Lost release receipt|Effect not verified/);
    const first=f.row.turns[0];
    assert.ok(first.tracks[0].expired.age>3000);
    assert.deepEqual(first.tracks[0].replacement,{x:500,y:500});
    assert.deepEqual(first.selections.map(s=>s.id),[7,42]);
    assert.deepEqual(first.choices[0].motion,[]);
    assert.deepEqual(f.row.verified.map(o=>o.id),fault==='lost'?[]:[42]);
    assert.equal(f.releases(),fault==='lost'?1:2);
    assert.equal(f.row.turns.length,f.releases());
  }
});

test('replanning requires a newer frame and a miss after staging never reopens selection',async()=>{
  const frozen=trial({replan:true,misses:[1],fault:'frozen'});
  await assert.rejects(frozen.run(),/Missing fresh replanning frame/);
  assert.equal(frozen.requests.length,2);
  assert.deepEqual(frozen.commands,[]);
  let checks=0;
  const late=trial({replan:true,center:async(_,point)=>{
    if(++checks===3)throw new PickTargetError('Lost after staging');
    return point;
  }});
  await assert.rejects(late.run(),/Lost after staging/);
  assert.equal(late.requests.length,2);
  assert.equal(late.commands.length,1);
  assert.equal(late.commands[0].name,'robot_move');
  assert.equal(late.releases(),0);
});

test('deferred, unknown, stopped or cancelled replans authorize no command',async()=>{
  for(const [id,fault,reason] of [[19,null,/unavailable/],[999,null,/unavailable/],
    ['stop',null,/Replanning stopped/],[42,'abort-replan',/abort/i]]){
    const f=trial({replan:true,misses:[1],sequence:[7,id],fault});
    await assert.rejects(f.run(),reason);
    assert.equal(f.requests.length,3);
    assert.deepEqual(f.commands,[]);
    assert.deepEqual(f.row.verified,[]);
  }
});

test('current order change precedes place proposal, stale edits and changes to delivered IDs stop',async()=>{
  const f=trial({onLift:({id,revision})=>id===7?{id,revision,bin:'B'}:null});
  await f.run();
  assert.equal(f.verified[0].bin,'B');
  assert.deepEqual(f.requests[2].tools[0].parameters.properties.bin.enum,['B']);
  for(const change of [{id:7,revision:0,bin:'B'},{id:42,revision:2,bin:'B'}]){
    const bad=trial({onLift:({id})=>id===42?change:null});
    await assert.rejects(bad.run(),/Invalid order revision/);
    assert.equal(bad.releases(),1);
    assert.equal(bad.state.closed,true);
  }
});

test('an isolated wrong color stops a live pick without widening, replanning or moving',async()=>{
  const {ParcelColorError}=await import('../scripts/rua/camera.mjs');
  const widths=[];
  const f=trial({replan:true,center:async(jpeg,point,wide)=>{
    widths.push(wide);
    throw new ParcelColorError();
  }});
  await assert.rejects(f.run(),ParcelColorError);
  assert.deepEqual(widths,[false]);
  assert.deepEqual(f.commands,[]);
  assert.deepEqual(f.row.verified,[]);
  assert.equal(f.requests.length,2);
});

test('no release after cancellation, changed grip, stale inspection, refusal or wrong destination',async()=>{
  for(const [fault,reason] of [['cancel',/abort/i],['slip',/grip/],['drift',/Grip changed/],
    ['stale',/Stale grip/],['wrong',/withheld/],['stop',/withheld/]]){
    const f=trial({fault});
    await assert.rejects(f.run(),reason);
    assert.equal(f.releases(),0);
    assert.equal(f.state.closed,true);
    assert.equal(f.row.turns.length,1);
    assert.deepEqual(f.row.verified,[]);
  }
});

test('lost release and unknown verification preserve the verified prefix and never repeat a pick',async()=>{
  for(const [fault,count] of [['lost',1],['unknown',2]]){
    const f=trial({fault});
    await assert.rejects(f.run(),/Lost release receipt|Effect not verified/);
    assert.equal(f.row.status,'paused');
    assert.equal(f.row.verified.length,count-1);
    assert.equal(f.row.turns.length,count);
    assert.equal(f.releases(),count);
    assert.equal(f.commands.filter(c=>c.name==='robot_grip'&&c.args.closed).length,count);
  }
});
