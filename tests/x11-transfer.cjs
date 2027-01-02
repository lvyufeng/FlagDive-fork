#!/usr/bin/env node
'use strict';
// The task, operator and final file judge are separate from the actor.
// Use an ephemeral Xvfb display, never the user's desktop.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {createInterface}=require('node:readline');
const {isAbsolute}=require('node:path');
const {WebSocket}=require('ws');
const {model}=require('../FlagDive/solo/realtime.cjs');
const x11=require('../FlagDive/plugins/computer/x11.cjs');
const {InputGuard,ShortcutGuard}=require('../FlagDive/plugins/computer/live-input.cjs');
const {reviewedSession,decide,toolsFor,WriteFence}=require('../benchmarks/verified.cjs');
const hash=value=>createHash('sha256').update(value).digest('hex');
const cities=['杭州','广州','深圳','成都','上海'];

function translate(input){
  switch(input.action){
    case 'CLICK':return {action:'click',x:Math.round(input.x*1000/1919),y:Math.round(input.y*1000/1079)};
    case 'PRESS':return {action:'key',key:input.key};
    case 'HOTKEY':return {action:'key',key:input.keys.join('+')};
    case 'TYPING':return {action:'type',text:input.text};
    case 'WAIT':return {action:'wait'};
  }
}

function grant(input){
  if(['DONE','FAIL','WAIT','CLICK'].includes(input.action))return;
  const command=translate(input);
  if(command?.action==='key'&&command.key==='alt+tab')return;
  try{x11.command(command.action,command)}catch{throw Error('outside_input_grant')}
}

async function run(seed,city,mode,scope='broad',editor='mousepad',second,front='source'){
  assert.match(seed,/^[a-f0-9]{16}$/);
  assert.ok(['mousepad','pluma'].includes(editor)&&['source','editor'].includes(front));
  assert.ok(!second||cities.includes(second)&&city!==second);
  const native=['native','keyboard'].includes(mode);
  const reserve=native||mode==='reserve'||mode==='resume'||mode==='scoped';
  const review=['review','limits'].includes(mode)||reserve;
  assert.ok(cities.includes(city)&&(['base','cold'].includes(mode)||review&&scope==='seat'));
  assert.ok(['broad','seat'].includes(scope));
  const binary=process.env.FD_TRANSFER_HOST;
  assert.ok(binary&&isAbsolute(binary));
  const {createRuntime}=await import('../FlagDive/pi/runtime.mjs');
  const child=spawn(binary,[],{stdio:['pipe','pipe','inherit']});
  const exit=once(child,'close'),lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  child.stdin.on('error',()=>child.kill());
  async function exchange(message){
    child.stdin.write(JSON.stringify(message)+'\n');
    const reply=await lines.next();
    assert.ok(!reply.done);
    return JSON.parse(reply.value);
  }
  const cancel=new AbortController(),signal=cancel.signal;
  const row={seed,city,mode,scope,editor,second,front,posts:[],events:{},failures:[]};
  const audit=process.env.FD_TRACE_SLOTS==='1'?require('./slot-audit.cjs').observe(row.slots=[]):null;
  const focus=process.env.FD_TRACE_FOCUS==='1';
  let sample;
  const note=(type,data)=>{
    audit?.note(type,data);
    if(type==='pi.dispatch')(row.calls??=[]).push(data.name);
    if(type==='decision.reobserved')row.refreshed=true;
    if(type==='focus.native')(row.native??=[]).push(data);
    if(type==='field.resume')(row.resume??=[]).push({same:data.same,agrees:data.agrees});
    if(focus&&type==='focus.sample')sample=data;
    if(focus&&type==='field.resume'){
      (row.fields??=[]).push({step:row.posts.length,purpose:data.purpose,role:data.role,...sample});
      sample=undefined;
    }
    if(['field.scoped','field.restored','field.stale'].includes(type))row.events[type]=(row.events[type]??0)+1;
    if(type==='decision.challenge')row.challenge={...data,proposals:0,idle:0,refused:0};
    if(row.challenge&&!row.challenge.advanced){
      if(type==='pi.dispatch')row.challenge.proposals++;
      if(type==='no_call')row.challenge.idle++;
      if(type==='refused')row.challenge.refused++;
      if(type==='decision.limit'||type==='decision.unsettled')row.challenge.stop=type;
    }
    if(['tool_call','tool.applied','argument.rejected','ready','no_call','focus.read','tool.retired',
      'idle.review','decision.unsettled','input.rejected'].includes(type))
      row.events[type]=(row.events[type]??0)+1;
    if(type==='refused'){
      row.failures.push(data.status);
      if(data.status==='verify_after_rejected_input')row.withheldAt=row.posts.length;
    }
    if(type==='decision.followup')row.followup=data;
    if(type==='decision.restart')row.restart=data;
  };
  const transport=()=>{
    const socket=new WebSocket('ws://127.0.0.1:51284/v1/realtime?model='+model,
      {perMessageDeflate:false,followRedirects:false,handshakeTimeout:6000,maxPayload:2097152});
    if(audit)socket.on('message',data=>audit.incoming(JSON.parse(data)));
    return socket;
  };
  const matchView=async()=> (await exchange({match:true})).same===true;
  const options={followup:mode==='cold'?'cold':false,reviewDenied:review,matchView,checkPointer:matchView,
    reserveReview:reserve,resumeField:mode==='resume',scopeField:mode==='scoped',
    keyDenial:reserve||mode==='limits'?x11.keyDenial:undefined};
  if(scope==='seat')Object.assign(options,{splitPointer:true,restrictTools:x11.restrictTools,
    checkGrant(input){
      try{grant(input)}catch(e){
        const category=input.action==='HOTKEY'&&/^ctrl\+[cvx]$/.test(input.keys.join('+'))?'clipboard':input.action;
        (row.denials??=[]).push(category);
        throw e;
      }
    }});
  if(native)Object.assign(options,x11.documentGrant(
    async()=> (await exchange({focus:true})).content,{pointer:mode==='native'}),
    {refreshView:async()=> (await exchange({refresh:true})).jpeg});
  // An independent recovery arm may spend one extra fresh proposal on a
  // settled receipt and matching view. It never repeats a submitted input.
  if(native&&process.env.FD_DOCUMENT_FOLLOWUP==='1')options.followup=row.allowFollowup=true;
  const app=editor==='pluma'?'Pluma':'Mousepad';
  const instruction=second?
    '请把浏览器里'+city+'和'+second+'的分站编号按这个顺序填入已打开的 '+app+' 文稿并保存，只写两个编号，中间用一个短横线连接。':
    '请把浏览器里'+city+'的分站编号填入已打开的 '+app+' 文稿并保存，只写编号。';
  const actor=reviewedSession(instruction,note,cancel,transport,4,options);
  const runtime=createRuntime({plugins:[{id:'computer',tools:()=>toolsFor('bound',options)}],note});
  const guard=new InputGuard(),shortcuts=new ShortcutGuard(),writes=new WriteFence();
  try{
    const first=await exchange({seed,native,audit:focus,editor,front,keyboard:mode==='keyboard'});
    if(native)assert.equal(first.grant,mode);
    row.initial=hash(first.jpeg);
    let observation={type:'observation',step:0,jpeg:first.jpeg};
    const start=performance.now(),elapsed=()=>Math.round(performance.now()-start);
    await actor.connect();
    while(row.posts.length<8){
      const next=await decide({actor,runtime,signal,guard,shortcuts,writes,observation,note,bound:true,
        async step(input){
          if(['DONE','FAIL'].includes(input.action)){
            row.posts.push(input.action);
            return {type:'ended'};
          }
          const command=translate(input),sent=elapsed();
          const after=command?await exchange({input:command}):{blocked:true};
          if(after.blocked){
            row.veto=input.action;
            row.reason=['stale_or_limit','read_only_window','seat_veto'].includes(after.blocked)?after.blocked:'unspecified';
            return {type:'not_posted'};
          }
          assert.equal(typeof after.jpeg,'string');
          if(command.action==='key')(row.keys??=[]).push(command.key);
          if(command.action==='type')(row.typed??=[]).push(hash(command.text));
          if(input.action!=='WAIT'){
            row.first_ms??=sent;
            if(observation.jpeg!==after.jpeg)row.change_ms??=elapsed();
          }
          row.posts.push(input.action);
          return {type:'observation',step:row.posts.length,jpeg:after.jpeg,documentFocus:after.documentFocus};
        }});
      if(!next||next.type==='ended')break;
      observation=next;
      if(row.challenge)row.challenge.advanced=true;
    }
    const stats=await actor.finish(observation.jpeg);
    row.elapsed_ms=elapsed();
    assert.equal(stats.errors,0);
    const result=await exchange({judge:true});
    if(focus){
      assert.equal(result.writable.length,result.count+1);
      assert.ok(result.writable.every(b=>typeof b==='boolean'));
      row.writable=result.writable;
    }
    assert.equal(result.count,row.posts.filter(v=>!['DONE','FAIL'].includes(v)).length);
    const wanted=[city,second].filter(Boolean).map(c=>result.codes[result.keys.indexOf(c)]).join('-');
    assert.match(wanted,/^[1-9][0-9]{4}(-[1-9][0-9]{4})?$/);
    row.expected=hash(wanted);
    row.final=result.final;
    row.size=result.size;
    row.exact=[row.expected,hash(wanted+'\n')].includes(row.final);
    child.stdin.end();
    assert.equal((await exit)[0],0);
    console.log(JSON.stringify(row));
  }finally{cancel.abort();child.stdin.end();if(child.exitCode===null)child.kill()}
}
if(require.main===module)run(...process.argv.slice(2)).catch(e=>{console.error(e.name);process.exitCode=1});
module.exports={translate,grant};
