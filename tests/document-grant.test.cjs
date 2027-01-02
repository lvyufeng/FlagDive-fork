'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {documentGrant}=require('../FlagDive/plugins/computer/x11.cjs');
const {toolsFor,decide,WriteFence}=require('../benchmarks/verified.cjs');
const {receipt}=require('../FlagDive/solo/omni.cjs');

test('document profile narrows controls without changing the screenshot profile',()=>{
  const profile=pointer=>toolsFor('bound',{splitPointer:true,...documentGrant(async()=>false,{pointer})});
  assert.throws(()=>documentGrant(null));
  assert.equal(profile(false).some(t=>t.name==='click'),false);
  assert.equal(profile(true).some(t=>t.name==='click'),true);
  assert.deepEqual(profile(true).find(t=>t.name==='type').parameters.required,['text']);
  assert.deepEqual(toolsFor('bound').find(t=>t.name==='type').parameters.required,['field','purpose','text']);
  for(const evidence of [undefined,null,1,'true',{address:'private'}])
    assert.equal(receipt({action:'key',posted:true,document_focus:evidence}).document_focus,undefined);
  for(const value of [true,false])
    assert.equal(receipt({action:'key',posted:true,document_focus:value}).document_focus,value);
});

test('a fresh role is required on each edit, independent of identical pixels',async()=>{
  const {createRuntime}=await import('../FlagDive/pi/runtime.mjs');
  const cancel=new AbortController(),audit=[],posted=[],answers=[];
  let round=0;
  const options=documentGrant(async jpeg=>{
    assert.equal(jpeg,'same');
    return answers.shift();
  });
  const runtime=createRuntime({plugins:[{id:'computer',tools:()=>toolsFor('bound',options)}]});
  const writes=new WriteFence();
  async function call(name,args,answer){
    answers.splice(0,answers.length,answer);
    let offered=false;
    const actor={...options,
      snapshot:async()=>offered?null:(offered=true,{id:String(++round),name,args}),
      reply(id,facts){audit.push(facts);return true},
      inspect(){assert.fail('unexpected visual fallback')}
    };
    return decide({actor,runtime,writes,bound:true,signal:cancel.signal,observation:{step:0,jpeg:'same'},
      note(){},async step(input){posted.push(input);return {type:'observation',step:1,jpeg:'same',documentFocus:true}}});
  }
  await call('type',{text:'one'},true);
  assert.equal(audit.at(-1).document_focus,true);
  await call('type',{text:'one'},true);
  assert.equal(audit.at(-1).status,'duplicate_input_check_focus');
  await call('type',{text:'two'},false);
  assert.equal(audit.at(-1).status,'field_mismatch_refocus');
  await call('type',{text:'two'},null);
  assert.equal(audit.at(-1).status,'scene_changed');
  await call('type',{text:'two',field:'content',purpose:'content'},true);
  assert.equal(audit.at(-1).posted,false);
  await call('key',{key:'ctrl+s'},false);
  assert.equal(audit.at(-1).posted,false);
  await call('key',{key:'alt+tab'},false);
  await call('type',{text:'two'},true);
  assert.deepEqual(posted,[{action:'TYPING',text:'one'},{action:'HOTKEY',keys:['alt','tab']},{action:'TYPING',text:'two'}]);
});

test('revoking the task while checking the role blocks the pending action',async()=>{
  const {createRuntime}=await import('../FlagDive/pi/runtime.mjs');
  const cancel=new AbortController();
  const options=documentGrant(async()=>{cancel.abort();return true});
  const runtime=createRuntime({plugins:[{id:'computer',tools:()=>toolsFor('bound',options)}]});
  await assert.rejects(decide({
    actor:{...options,snapshot:async()=>({id:'a',name:'type',args:{text:'late'}})},
    runtime,bound:true,signal:cancel.signal,observation:{step:1,jpeg:'same'},note(){},
    async step(){assert.fail('posted after cancellation')}
  }),{name:'AbortError'});
});
