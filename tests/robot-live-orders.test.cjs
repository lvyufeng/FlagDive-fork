'use strict';
const {test,before}=require('node:test');
const assert=require('node:assert/strict');

let manifest,runOrders,spokenRedirect;
before(async()=>({manifest,runOrders,spokenRedirect}=await import('../scripts/rua/order-planner.mjs')));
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
  const {sequence=[7,42,19],onLift,delay=0,fault}=options;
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
  const run=()=>runOrders({orders,driver,clock,row,onLift,signal:abort.signal,
    tick:async()=>{time+=10},
    camera:async()=>{assert(reading);return 'camera-'+time},
    center:options.center??(async(_,point)=>{assert(reading);time+=40;return point}),
    async gripView(frame,color){
      assert(reading);
      observations.push({frame,color});
      time+=fault==='stale'&&observations.length===2?210:50;
      return {jpeg:'front-'+time,point:{x:500,y:500}};
    },
    async propose(request){
      assert(reading);
      requests.push(request);
      time+=900;
      if(request.arm==='orders')return {name:'choose_order',args:{id:sequence[selections++]}};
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
  const f=trial({center:async(jpeg,point,wide)=>{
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
