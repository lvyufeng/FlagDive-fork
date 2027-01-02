'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {runPixels}=require('../FlagDive/plugins/computer/pixels.cjs');

test('live document grants require explicit isolated input without grounding',async()=>{
  const good={executable:'/unused',keyboard:true,profile:'omni'};
  for(const [manifest,override] of [['other',{}],['isolated',{profile:'legacy'}],
    ['isolated',{grounding:true}],['isolated',{locator:()=>{}}]]){
    await assert.rejects(runPixels({manifest,x11:{...good,...override}}),/Document keyboard/);
  }
});

test('single writer refuses overlap, never replays denied or unconfirmed events',async t=>{
  let child;
  const cp=require('node:child_process');
  t.mock.method(cp,'spawn',(bin,args)=>{
    assert.equal(bin,'/operator');
    assert.deepEqual(args,['--document-input','isolated']);
    return child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),
      killed:false,kill(){this.killed=true}});
  });
  const {openWriter}=require('../FlagDive/plugins/computer/x11-writer.cjs');
  const input={action:'type',text:'fresh'};
  for(const failure of ['abort','disconnect','wrong-sequence','unknown']){
    const cancel=new AbortController();
    const send=openWriter('/operator',cancel.signal);
    await assert.rejects(send(input),/unavailable/);
    child.stdout.write('ready\n');
    await assert.rejects(send({action:'click'}),/unavailable/);
    const a=send(input);
    await assert.rejects(send(input),/unavailable/);
    child.stdout.write('1 denied\n');
    await assert.rejects(a,/denied before posting/);
    const b=send({action:'key',key:'ctrl+s'});
    child.stdout.write('2 sent\n');
    await b;
    const c=send(input);
    if(failure==='abort')cancel.abort();
    if(failure==='disconnect')child.emit('close');
    if(failure==='wrong-sequence')child.stdout.write('2 sent\n');
    if(failure==='unknown')child.stdout.write('3 unknown\n');
    await assert.rejects(c,/Unconfirmed document input/);
    await assert.rejects(send(input));
    assert.equal(child.killed,true);
    assert.deepEqual(child.stdin.read().toString().trim().split('\n').map(line=>JSON.parse(line)[0]),[1,2,3]);
  }
});

test('only opt-in live document sessions can request the action-only grant on the pixel route',async()=>{
  const {Realtime,model}=require('../FlagDive/solo/realtime.cjs');
  const all=require('../FlagDive/plugins/computer/x11.cjs').tools();
  const opts={scope:'pixels',omni:true,hz:10,transport(){},emit(){},onClose(){}};
  assert.throws(()=>new Realtime({...opts,tools:all,quiet:true}),/bounded/);
  const tools=all.filter(t=>t.name!=='click');
  assert.throws(()=>new Realtime({...opts,tools,quiet:true,unitMs:200}),/bounded/);
  for(const quiet of [false,true]){
    const v=new Realtime({...opts,tools,quiet});
    let session;
    v.state='connecting';v.start=performance.now();
    v.ws={readyState:1,bufferedAmount:0,send:msg=>session=JSON.parse(msg).session,terminate(){}};
    v.event({type:'session.created',session:{model}});
    try{
      assert.equal(session.sglang.stack_frames,10);
      assert.equal(session.sglang.sampling?.force_listen_count,quiet?96:undefined);
      assert.equal(session.sglang.finish_mode,quiet?'input_end':undefined);
      if(quiet){
        const granted={native_full_duplex:true,native_unit_ms:1000,tool_result_receipts:true,
          input_image_format:{types:['image/jpeg'],max_stack_frames:60,max_frames_per_unit:10}};
        assert.throws(()=>v.event({type:'session.updated',session:{model,tools:v.tools,
          audio:{input:{format:{rate:16000}},output:{format:{rate:24000}}},sglang:{...session.sglang,granted}}}),/action-only/);
      }
    }finally{v.close()}
  }
});
