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
