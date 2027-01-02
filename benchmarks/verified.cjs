#!/usr/bin/env node
'use strict';
// The operator owns setup, step and judge. The session sees only a task
// and the screenshot at each step. No live feed, evaluator hints or ASR.
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {WebSocket}=require('ws');
const {Realtime,model}=require('../FlagDive/solo/realtime.cjs');
const {ScreenReview,OutcomeReview,DecisionGuard}=require('../FlagDive/plugins/computer/guards.cjs');
const {WaitTurn}=require('../FlagDive/plugins/computer/wait-turn.cjs');
const {linuxChord}=require('../FlagDive/plugins/computer/key-name.cjs');
const {KeyProgress}=require('../FlagDive/plugins/computer/key-progress.cjs');
const {tool,point,InputGuard,ShortcutGuard}=require('../FlagDive/plugins/computer/live-input.cjs');
const target={point:'x,y normalized from 0,0 (top left) to 1000,1000 (bottom right).'};
const {StepHistory,roles}=require('../FlagDive/plugins/computer/step-history.cjs');
const fieldLabels=['file for a file dialog','search for a query','content for a document',
  'address for navigation','value for a form','none if unclear'];
const mouse={click:'CLICK',double_click:'DOUBLE_CLICK',right_click:'RIGHT_CLICK',move:'MOVE_TO',drag_to:'DRAG_TO'};
const declarations=[
  tool('click','Single left click.',target),
  tool('double_click','Double click.',target),
  tool('right_click','Open a context menu.',target),
  tool('move','Move pointer without clicking.',target),
  tool('drag_to','Drag from the current pointer to this point.',target),
  tool('key','Press a key or shortcut.',{key:'One key or plus-separated Linux key combination.'}),
  tool('type','Type printable ASCII, max 256 characters.',{text:'Literal text.'}),
  tool('scroll','Scroll at pointer.',{dy:'Signed number of ticks from -12 to 12. Positive means up.'}),
  tool('wait','Wait for the screen to update.'),
  tool('finish','Stop after checking the result.'),
  tool('fail','Stop if the task is impossible.')
];
function toolsFor(policy,{splitPointer=false,locate,separateWait=false,describeKeys=false,restrictTools}={}){
  if(policy==='readback')return [tool('readback','Read visible controls without acting.',{
    values:'Current label and displayed value pairs, or unknown if unclear.'
  })];
  if(policy==='selection')return [{name:'read_selection',description:'Read visible selection without taking action.',
    parameters:{type:'object',properties:{labels:{type:'array',items:{type:'string'},
      description:'Exact labels of selected items only. Empty array if none.'}},required:['labels'],additionalProperties:false}}];
  if(policy==='confirm')return declarations.filter(t=>t.name==='finish'||t.name==='fail');
  if(policy==='evidence')return [tool('evidence','Judge the visible result only.',{
    state:'satisfied if all requested outcomes are visible, contradicted if any visible detail conflicts, uncertain otherwise.'
  })];
  if(policy==='inspect')return [tool('field','Classify what would receive typing now.',{
    role:fieldLabels.join(', ')+'.'
  })];
  if(!['focus','bound'].includes(policy))return declarations;
  const key=tool('key','Use a standard shortcut in the active application or press one key.',
    {key:describeKeys?'Send a whole chord in one call. Use + between up to two modifiers (ctrl, shift, alt) and a letter, digit, F1-F11, arrow, enter, space, backspace, tab, esc, delete, home, end, pageup or pagedown. No ctrl with alt or alt with F2.':
      'One key or plus-separated Linux key combination.'});
  const position=locate?{target:'Short visible label or description and relative position.'}:target;
  const pointer=tool('pointer','Use a mouse when no reliable shortcut is available.',
    {kind:'click, double_click, right_click, move or drag_to.',...position});
  const type=policy==='bound'?tool('type','Only type when the visible field matches the intended use.',{
    field:'Current focus: file, content, search, address or value.',
    purpose:'Intended destination: file, content, search, address or value.',
    text:'Literal printable ASCII, max 256 characters.'
  }):declarations.find(t=>t.name==='type');
  const pointing=splitPointer?declarations.filter(t=>Object.hasOwn(mouse,t.name))
    .map(t=>locate?tool(t.name,t.description,position):t):[pointer];
  const rest=declarations.filter(t=>['wait','finish','fail','scroll'].includes(t.name))
    .map(t=>separateWait&&t.name==='wait'?tool('wait','Only while the screen is loading. Call alone. Each input already returns a new screen.'):t);
  const inputs=[key,type,...rest,...pointing];
  return restrictTools?restrictTools(inputs):inputs;
}

// Syntax recognition alone does not authorize a key. Keep the Linux
// command gate and the diagnostic categories on the same allowlist.
function keyboard(raw){
  const chord=linuxChord(raw);
  if(!chord)return {shape:'invalid_syntax'};
  const keys=chord.split('+');
  if(keys.every(k=>['ctrl','shift','alt'].includes(k)))return {shape:'modifier_only'};
  if(!keys.slice(0,-1).every(k=>['ctrl','shift','alt'].includes(k)))return {shape:'invalid_modifier'};
  if(!/^(?:[a-z0-9]|left|right|up|down|enter|space|backspace|tab|esc|delete|home|end|pageup|pagedown|f[1-9]|f1[01])$/.test(keys.at(-1)))
    return {shape:'unsupported_name'};
  if(keys.includes('alt')&&(keys.includes('ctrl')||keys.includes('f2')))return {shape:'restricted_chord'};
  return {shape:chord===raw.toLowerCase()?'standard_name':'normalized_name',
    input:keys.length===1?{action:'PRESS',key:keys[0]}:{action:'HOTKEY',keys}};
}

// Diagnostic categories only. Never log model argument values or turn
// a guessed pointer kind into an executable action.
function proposalInfo({id,name,args}){
  if(name==='key'){
    return {id,name,shape:keyboard(args.key).shape};
  }
  if(name!=='pointer'&&!Object.hasOwn(mouse,name))return {id,name};
  let shape='valid';
  if(name==='pointer'&&!Object.hasOwn(args,'kind'))shape='missing_kind';
  else if(name==='pointer'&&typeof args.kind!=='string')shape='non_string_kind';
  else if(name==='pointer'&&!Object.hasOwn(mouse,args.kind))shape='unknown_kind';
  else if(typeof args.target==='string'&&!Object.hasOwn(args,'point'))shape='description';
  else if(!Object.hasOwn(args,'point'))shape='missing_point';
  else if(Object.keys(args).length!==(name==='pointer'?2:1))shape='extra_fields';
  else try{point(args.point)}catch{shape='invalid_point'}
  return {id,name,shape};
}
function command(name,args){
  if(name==='pointer'){
    if(typeof args.kind!=='string'||!Object.hasOwn(mouse,args.kind))throw Error('invalid pointer kind');
    name=args.kind;
  }
  if(Object.hasOwn(mouse,name)){
    const [x,y]=point(args.point,1920,1080);
    return {action:mouse[name],x,y};
  }
  if(name==='key'){
    const {input}=keyboard(args.key);
    if(!input)throw Error('invalid key');
    return input;
  }
  if(name==='type'&&typeof args.text==='string'&&/^[ -~]{1,256}$/.test(args.text)){
    // Pi requires both attributes in the bound profile. Strip them before
    // passing plain keyboard input to the guest. Agreement is not proof.
    if(('field' in args||'purpose' in args)&&(!roles.includes(args.field)||
      args.field!==args.purpose))throw Error('field_mismatch_refocus');
    return {action:'TYPING',text:args.text};
  }
  if(name==='scroll'&&/^[+-]?(?:[1-9]|1[012])$/.test(args.dy))return {action:'SCROLL',dy:Number(args.dy)};
  if(['finish','fail','wait'].includes(name))return {action:name==='finish'?'DONE':name.toUpperCase()};
  throw Error('invalid input');
}

function refusal(proposal,error,descriptive=false){
  const {name,args}=proposal;
  // Never include rejected text or arbitrary exception strings in feedback.
  if(['repeated_without_change','duplicate_input_check_focus','field_mismatch_refocus','verify_unchanged_pointer_effect',
      'focus_unclear_refocus',
      'scene_changed','target_unconfirmed','locator_unavailable','previous_shortcut_already_sent',
      'terminal_review_only','visible_conflict','expired_input','outside_input_grant',
      'verify_after_rejected_input'].includes(error.message))return error.message;
  if(name==='pointer'||Object.hasOwn(mouse,name)){
    if(name==='pointer'&&(typeof args?.kind!=='string'||!Object.hasOwn(mouse,args.kind)))
      return descriptive?'pointer_requires_kind_and_target':'pointer_requires_kind_and_point';
    return descriptive?'describe_one_visible_target':'use_one_normalized_x_y_point';
  }
  if(name==='key'){
    if(typeof args?.key==='string'&&/^(?:(?:ctrl|control|shift|alt)\+?)+$/i.test(args.key))
      return 'modifier_only_send_complete_shortcut_in_one_key_call';
    return 'unsupported_key_choose_another_control';
  }
  return 'invalid_input';
}

const screenHash=jpeg=>require('node:crypto').createHash('sha256').update(jpeg).digest('hex');
// Keep a bounded history of write attempts inside this task only. A tooltip,
// a new notification or another click at the same point is not a new field.
// This prevents retries. It cannot identify the foreground app from pixels.
class WriteFence {
  recent=[];
  conflicts=new Map();
  #unclear;
  // Only cache negative evidence from this episode. Equal pixels never
  // transfer permission to type, even when the intended role matches.
  digest(jpeg){return screenHash(jpeg)}
  remember(jpeg,role){
    this.#unclear=role==='none'?this.digest(jpeg):undefined;
    if(!roles.includes(role))return;
    this.conflicts.set(this.digest(jpeg),role);
    if(this.conflicts.size>4)this.conflicts.delete(this.conflicts.keys().next().value);
  }
  veto(jpeg,purpose){
    const prior=this.conflicts.get(this.digest(jpeg));
    return prior!==undefined&&prior!==purpose;
  }
  // A deliberate abstention can spare one redundant handoff. No result
  // (including matching pixels) ever grants a future write.
  defer(jpeg){
    const prior=this.#unclear;
    this.#unclear=undefined;
    return prior!==undefined&&this.digest(jpeg)===prior;
  }
  check(input){
    if(input.action!=='TYPING')return;
    if(this.recent.some(write=>write.text===input.text&&(!this.point||!write.point||
      Math.hypot(this.point.x-write.point.x,this.point.y-write.point.y)<=8)))
      throw Error('duplicate_input_check_focus');
  }
  record(input,changed){
    if(input.action!=='WAIT'||changed!==false)this.#unclear=undefined;
    if(input.action==='TYPING'){
      this.recent.push({text:input.text,point:this.point});
      if(this.recent.length>4)this.recent.shift();
    }else if(changed&&input.action.endsWith('CLICK')){
      if(!this.point)this.recent=this.recent.filter(w=>w.point);
      this.point={x:input.x,y:input.y};
    }else if(changed&&input.action==='PRESS'&&input.key==='tab'){
      this.point=undefined;
      this.recent=[];
    }
  }
}

function session(instruction,note,cancel,transport,screenshotSlices,screenshotPolicy,options){
  const navigation=options?.navigation;
  if(navigation&&typeof options.matchView!=='function')throw Error('navigation requires a live view check');
  const review=screenshotPolicy==='bound'&&options?.reviewEffects===true?new ScreenReview():null;
  const waits=options?.waitTurn?new WaitTurn():null;
  if(waits&&(screenshotPolicy!=='bound'||typeof options.matchView!=='function'||navigation||
      options.followup||options.reviewOutcome||options.separateWait||options.reviewWait||review))
    throw Error('Wait turn requires isolated bound decisions with live checks');
  let next=Promise.withResolvers(),candidate,summary,idle=0,reminders=0;
  let reminderAt=-Infinity,repair,conflictId,reviewAt,closing=false;
  let waitConflict,checkPrior,observationWindow;
  const keys=screenshotPolicy==='bound'?new KeyProgress():null;
  let pressed,scene;
  const closed=Promise.withResolvers();
  const voice=new Realtime({scope:'verified',taskPrompt:instruction,tools:toolsFor(screenshotPolicy,options),transport,
    hz:1,quiet:true,omni:true,screenshotSlices,
    screenshotPolicy:screenshotPolicy==='bound'&&options?.slotGuidance?'slots':screenshotPolicy,
    emit(type,data){
      // A delayed receipt can arrive between a proposal and unit.done.
      // It cannot retroactively inform the model's earlier proposal.
      if(checkPrior&&(type==='tool_call'||type==='argument.rejected')){
        checkPrior();
        checkPrior=undefined;
      }
      observationWindow?.event(type,data);
      if(type==='tool_call')options?.recovery?.proposal();
      if(waits&&!closing&&data)waits.observe(type,data);
      if(navigation&&(type==='input.rejected'||type==='argument.rejected'))navigation.invalidate();
      if(type==='tool.applied')review?.consumed(data.id);
      if(options?.reviewMixed&&type==='input.rejected'&&data.name==='finish'&&data.reason==='conflicting_actions')
        conflictId=candidate?.id;
      if(!['wire','text'].includes(type))note(type,type==='tool_call'?proposalInfo(data):data);
      if(type==='ready'||type==='unit.done')next.resolve();
    },
    onCall(id,name,args){
      if(observationWindow&&name!=='wait'){
        if(!voice.respond(id,{posted:false,status:'stale_view_no_input'}))throw Error('missing revoked receipt');
        return;
      }
      if(!candidate&&name==='key')keys?.offer(id,voice.calls);
      if(!candidate){candidate={id,name,args};return}
      if(options?.auditKeys&&candidate.name==='key'&&name==='key'){
        const a=linuxChord(candidate.args.key),b=linuxChord(args.key);
        note('key.compared',{relation:!a||!b?'unknown':a===b?'same':'different'});
      }
      // Only the isolated navigation diagnostic can retain a tentative
      // key. The regular operator always refuses subsequent calls.
      if(!closing&&navigation?.hold(candidate,{id,name,args}))return;
      // Remember the wait ID, never an action or its arguments. An input
      // proposed alongside a wait is not authorized on the next screen.
      if(!closing&&options?.reviewWait&&candidate.name==='wait'&&
          !['wait','finish','fail'].includes(name))waitConflict=candidate.id;
      const separate=options?.separateWait&&(candidate.name==='wait'||name==='wait');
      const status=separate?'wait_must_be_alone_reassess_next_screen':'one_action_per_step';
      voice.respond(id,{posted:false,status});
    },
    onClose(stats){
      cancel.signal.removeEventListener('abort',onAbort);
      summary=stats;
      note('closed',stats);
      if(stats.errors)cancel.abort(Error('model connection ended'));
      next.resolve();
      closed.resolve(stats);
    }
  });
  function onAbort(){navigation?.clear();voice.close('cancelled')}
  cancel.signal.addEventListener('abort',onAbort,{once:true});
  function declineTail(){
    for(const id of navigation?.clear()??[])voice.respond(id,{posted:false,status:'one_action_per_step'});
  }
  const atLimit=()=>!voice.inputSeal&&voice.units>=90;
  async function snapshot(jpeg){
    cancel.signal.throwIfAborted();
    repair=undefined;
    // Keep one unit available to drain the final receipt.
    if(atLimit())return null;
    const held=!closing&&navigation?.take();
    if(held)return held;
    next=Promise.withResolvers();
    candidate=null;
    pressed=scene=undefined;
    waitConflict=undefined;
    if(!closing)navigation?.begin(voice.calls);
    voice.screenshot(jpeg);
    await next.promise;
    cancel.signal.throwIfAborted();
    if(waits&&!closing){
      const turn=waits.end(screenHash(jpeg));
      if(candidate)candidate.waitTurn=turn;
    }
    if(!closing&&navigation&&!navigation.ready())declineTail();
    if(keys&&!closing){
      if(candidate?.name==='key')scene=screenHash(jpeg);
      else keys.clear();
    }
    if(!closing&&screenshotPolicy==='bound'&&!voice.inputSeal){
      idle=candidate?0:idle+1;
      if(candidate)reminderAt=-Infinity;
      // Use an existing reminder earlier only after the fresh unit consumed
      // both receipts and made no decision. No old input survives this check.
      const mixed=idle===1&&reviewAt===voice.units&&!atLimit();
      if((mixed||idle===2&&reminderAt!==voice.units-1)&&reminders<2&&voice.canRemind&&voice.state==='ready'&&
          [...voice.calls.values()].every(status=>status==='applied')){
        const text=mixed?
          'The input was sent. Finish was rejected because it came with another action. Inspect the new screen. If the original request is satisfied, call finish alone. Otherwise choose one next action. Do not repeat completed changes.':
          'Review the latest screen and the original goal. Choose a fresh action, wait if needed, or finish if verified. Do not repeat a completed change.';
        voice.post({type:'conversation.item.create',item:{type:'message',role:'system',
          content:[{type:'input_text',text}]}});
        reminderAt=voice.units;
        if(mixed)note('finish.reconsider',{unit:voice.units});
        note('idle.review',{count:++reminders,unit:voice.units});
      }
    }
    return candidate;
  }
  // One fresh decision with no actuator. A terminal report is a model
  // claim, never an environment step or proof that the goal was met.
  async function terminal(jpeg,runtime){
    const result={units:0,claim:'unavailable'};
    if(atLimit()||!await options?.matchView?.(jpeg))return result;
    const earlier=[...voice.calls.keys()];
    const proposal=await snapshot(jpeg);
    result.units=1;
    result.proposals=voice.calls.size-earlier.length;
    if(!proposal)return result;
    const {id,name,args}=proposal;
    if(result.proposals===1&&['finish','fail'].includes(name)&&!Object.keys(args).length&&
        earlier.every(k=>voice.calls.get(k)==='applied')){
      result.claim=await runtime.dispatch({...proposal,signal:cancel.signal,model,
        execute:async(_,progress,authorize)=>{
          const current=await options.matchView(jpeg);
          authorize();
          return current?name:'unavailable';
        }});
    }
    if(!voice.respond(id,{posted:false,status:'observation_only'}))throw Error('missing observation receipt');
    return result;
  }
  return {
    async connect(context){
      context??=options?.clickReview?.reminder;
      cancel.signal.throwIfAborted();
      voice.connect();
      await next.promise;
      cancel.signal.throwIfAborted();
      if(!voice.receipts)throw Error('explicit tool receipts required');
      if(context&&screenshotPolicy==='bound')voice.post({type:'conversation.item.create',
        item:{type:'message',role:'system',content:[{type:'input_text',text:context}]}});
    },
    snapshot(jpeg){
      if(closing)throw Error('session closing');
      return snapshot(jpeg);
    },atLimit,
    async passive(jpeg){
      if(closing||summary||navigation||atLimit())return null;
      const earlier=[...voice.calls.keys()];
      // Fix permissions before the unit opens. Never pull a wait out of a
      // previously rejected batch or convert a different tool into one.
      const settled=()=>earlier.every(id=>voice.calls.get(id)==='applied');
      const window=options?.recovery?.window(settled);
      observationWindow=window;
      let proposal;
      try{proposal=await snapshot(jpeg)}finally{observationWindow=undefined}
      if(!proposal)return null;
      const allowed=window?window.allows(proposal.id):voice.calls.size===earlier.length+1;
      if(allowed&&proposal.name==='wait'&&
          !earlier.includes(proposal.id)&&settled()&&
          !Object.keys(proposal.args).length)return proposal;
      if(!voice.respond(proposal.id,{posted:false,status:'stale_view_no_input'}))
        throw Error('missing passive receipt');
      return null;
    },
    opportunity(){
      if(summary||voice.state!=='ready'||voice.inputSeal||atLimit())return;
      const reason=repair??(voice.units-reminderAt<=1?'idle.review':undefined);
      if(reason)return {reason};
    },
    receiptFence(){
      // Only earlier calls can block a proposal on this connection.
      const ids=[...voice.calls.keys()];
      const applied=()=>ids.every(id=>voice.calls.get(id)==='applied');
      let late=false;
      checkPrior=()=>{late=!applied()};
      return ()=>!late&&applied();
    },
    check(input){
      if(keys&&input.action==='PRESS')pressed=input;
      if(input.action==='DONE'&&review?.reviewFinish()){
        note('finish.review',{unit:voice.units});
        throw Error('verify_unchanged_pointer_effect');
      }
    },
    reply(id,facts){
      if(voice.calls.get(id)!=='waiting'){
        if(options?.clickReview&&facts.posted)throw Error('unverified_receipt');
        return false;
      }
      const waited=id===waitConflict&&facts.posted===true&&facts.action==='wait'&&
        ['screen_changed','screen_unchanged'].includes(facts.status);
      const reminder=review?.sent(id,facts);
      const effect=keys?.record(facts.posted===true&&id===candidate?.id?pressed:null,scene,facts.status);
      pressed=scene=undefined;
      const prompt=effect?.review&&options?.reviewKeys===true;
      const hint=prompt?'same_key_twice_no_visible_change_reassess':
        waited?'wait_only_no_input_sent_choose_one_on_current_screen':reminder;
      const sent=voice.respond(id,hint?{...facts,review:hint}:facts);
      if(options?.clickReview&&facts.posted&&!sent)throw Error('unverified_receipt');
      if(sent&&effect)note('key.effect',{...effect,unit:voice.units,prompt});
      if(navigation&&(!sent||!facts.posted||facts.status!=='screen_changed'))declineTail();
      if(sent&&id===conflictId&&facts.posted===true&&facts.action!=='wait'&&
          ['screen_changed','screen_unchanged'].includes(facts.status))reviewAt=voice.units+1;
      if(sent&&facts.posted===false&&['pointer_requires_kind_and_point',
          'pointer_requires_kind_and_target','describe_one_visible_target',
          'use_one_normalized_x_y_point','modifier_only_send_complete_shortcut_in_one_key_call',
          'unsupported_key_choose_another_control'].includes(facts.status))repair=facts.status;
      if(sent&&hint&&!prompt)note(waited?'wait.conflict':'wait.review',{unit:voice.units});
      if(sent&&screenshotPolicy==='bound'&&facts.posted&&facts.action==='type'&&
          facts.status==='field_pending'){
        voice.post({type:'conversation.item.create',item:{type:'message',role:'system',
          content:[{type:'input_text',text:'Typing was sent. Inspect the current field and the effect on the screen. Decide what remains from the original request. Do not repeat a completed change.'}]}});
        note('field.pending',{unit:voice.units});
      }
      return sent;
    },
    async finish(jpeg,observer){
      if(closing)return closed.promise;
      closing=true;
      let report;
      if(!summary){
        declineTail();
        if(observer)report=await terminal(jpeg,observer);
        voice.sealInputs();
        if([...voice.calls.values()].some(v=>v!=='applied'))await snapshot(jpeg);
        voice.end();
      }
      const stats=await closed.promise;
      if(!report)return stats;
      if(stats.errors||!await options?.matchView?.(jpeg)||cancel.signal.aborted)report.claim='unavailable';
      return {...stats,report};
    }
  };
}

// Fresh context, one observation, no desktop authority, action history or
// judge feedback. Only the outcome comparison needs the original request.
async function inspectScreen(policy,prompt,jpeg,transport,slices,signal,note){
  signal.throwIfAborted();
  const cancel=new AbortController();
  const stop=()=>cancel.abort(Error('screen inspection cancelled'));
  signal.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,3500);
  let calls=0;
  try{
    const reader=session(prompt,
      (type,data)=>{
        if(type==='tool_call'||type==='argument.rejected')calls++;
        note(policy+'.'+type,data);
      },cancel,transport,slices,policy);
    await reader.connect();
    const p=await reader.snapshot(jpeg);
    if(p)reader.reply(p.id,{posted:false,status:'observation_only'});
    const stats=await reader.finish(jpeg);
    signal.throwIfAborted();
    const arity=policy==='confirm'?0:1;
    if(policy==='inspect'){
      const label=p?.name==='field'?p.args.role:undefined;
      note('focus.sample',{calls,valid:!!p&&Object.keys(p.args).length===1&&
        (roles.includes(label)||label==='none'||fieldLabels.includes(label))});
    }
    if(stats.errors||calls!==1||!p||Object.keys(p.args).length!==arity)return;
    return p;
  }finally{
    clearTimeout(timer);
    signal.removeEventListener('abort',stop);
    stop();
  }
}

async function inspectField(jpeg,transport,slices,signal,note=()=>{}){
  const p=await inspectScreen('inspect','Which field currently has keyboard focus? Report its role, no other information.',
    jpeg,transport,slices,signal,note);
  const label=p?.name==='field'?p.args.role:undefined;
  if(roles.includes(label)||label==='none')return label;
  return fieldLabels.includes(label)?label.split(' ')[0]:'unavailable';
}

async function inspectOutcome(instruction,jpeg,transport,slices,signal,note=()=>{}){
  const p=await inspectScreen('evidence',instruction,jpeg,transport,slices,signal,note);
  const state=p?.name==='evidence'?p.args.state:undefined;
  return ['satisfied','contradicted','uncertain'].includes(state)?state:'unavailable';
}

// Same-model observation only. A finish name here grants no permission
// to terminate a task or submit a further action.
async function inspectFinish(instruction,jpeg,transport,slices,signal,note=()=>{}){
  const p=await inspectScreen('confirm',instruction,jpeg,transport,slices,signal,note);
  return ['finish','fail'].includes(p?.name)?p.name:'unavailable';
}

async function inspectValues(brief,jpeg,transport,slices,signal,note=()=>{}){
  const prompt=(brief?'Original request for context only: '+brief+'\n':'')+'Read the visible current values.';
  const p=await inspectScreen('readback',prompt,jpeg,transport,slices,signal,note);
  const text=p?.name==='readback'?p.args.values:undefined;
  if(typeof text==='string'&&text.length<=1024&&text.trim())return text;
}

// A separate, goal-free observation. Never infer active state by matching
// words in a sentence that may also describe inactive controls.
async function inspectSelection(jpeg,transport,slices,signal,note=()=>{}){
  const p=await inspectScreen('selection','Read the current selection.',jpeg,transport,slices,signal,note);
  const labels=p?.name==='read_selection'?p.args.labels:undefined;
  if(Array.isArray(labels)&&labels.length<=64&&new Set(labels).size===labels.length&&
      labels.every(v=>typeof v==='string'&&v.length>0&&v===v.trim()&&!/\p{Cc}/u.test(v))&&
      JSON.stringify(labels).length<=1024)return labels;
}

function reviewedSession(instruction,note,cancel,transport,slices,options){
  const outcome=options?.reviewOutcome?new OutcomeReview():null;
  let followup=options?.followup===true;
  let refresh=options?.refreshView;
  let cold=options?.followup==='cold',reason;
  const denied=options?.reviewDenied?new DecisionGuard():null;
  const scoped=options?.scopeField===true;
  const resume=options?.resumeField===true||scoped;
  if((outcome||followup||refresh||cold||denied||resume)&&typeof options.matchView!=='function')throw Error('review needs a live view check');
  const history=options?.stepHistory?new StepHistory():null;
  const actorNote=history?(kind,data)=>{
    if(kind==='tool_result')history.result(data.result);
    note(kind,data);
  }:note;
  let generation=0,editing=false,restore=false,stale=false;
  let ended=false,restoring=false;
  function open(edit=false){
    if(ended)throw Error('session closing');
    editing=edit;
    const owner=++generation;
    // A temporary vocabulary can only narrow the operator's existing grant.
    // WAIT returns control to the full actor without sending a keystroke.
    const profile=edit?{...options,restrictTools(tools){
      const granted=options.restrictTools?options.restrictTools(tools):tools;
      return granted.filter(t=>['type','wait','fail'].includes(t.name));
    }}:options;
    return session(instruction,(type,data)=>{
      if(denied&&owner===generation&&type==='tool.applied')denied.consumed(data.id);
      if(owner===generation)actorNote(type,data);
      else note(type,data);
    },cancel,transport,slices,'bound',profile);
  }
  let current=open();
  const recent=[];
  let reviewed;
  async function restoreControls(jpeg){
    const owner=current,settled=owner.receiptFence(),stats=await owner.finish(jpeg);
    cancel.signal.throwIfAborted();
    if(ended||owner!==current)return null;
    if(stats.errors||!settled())throw Error('unconfirmed field result');
    const same=await options.matchView(jpeg);
    cancel.signal.throwIfAborted();
    if(ended||owner!==current)return null;
    if(same!==true){
      stale=true;
      note('field.stale',{});
      return null;
    }
    current=open();
    restore=false;
    await current.connect('Continue the original request. Already sent: '+recent.join(', ')+
      '. Inspect the current view and decide what remains. Do not repeat completed changes.');
    if(ended)return null;
    note('field.restored',{});
    return current.snapshot(jpeg);
  }
  return {
    recovery:options?.recovery,
    passive:jpeg=>current.passive(jpeg),
    locate:options?.locate,
    clickReview:options?.clickReview,
    checkPointer:options?.checkPointer,
    keyDenial:options?.checkGrant&&options.keyDenial,
    documentFocus:options?.checkGrant&&options.documentFocus,
    reserveReview:!!denied&&options.reserveReview===true,
    checkFinish:options?.checkFinish,
    outcome,
    history,
    matchView:options?.matchView,
    pointerView:options?.pointerView,
    // Only a provider with permission to read this same surface can opt in.
    // Take one new observation, never carry the old proposal to that screen.
    async reobserve(previous){
      if(ended||stale||!refresh||outcome?.needsView||current.atLimit())return null;
      const owner=current,read=refresh;
      refresh=undefined;
      cancel.signal.throwIfAborted();
      const jpeg=await read(cancel.signal);
      cancel.signal.throwIfAborted();
      if(typeof jpeg!=='string'||!jpeg||jpeg===previous.jpeg)return null;
      const matches=await options.matchView(jpeg);
      cancel.signal.throwIfAborted();
      if(ended||stale||matches!==true||owner!==current)return null;
      return {type:'observation',step:previous.step,jpeg,reobserved:true};
    },
    atLimit:()=>ended||stale||current.atLimit(),
    receiptFence(){
      const owner=current,settled=owner.receiptFence();
      // null means the proposal no longer has a live return address.
      return ()=>current===owner?settled():null;
    },
    opportunity(){
      if(cold&&reason&&!recent.length){
        cold=false;
        const owner=current,refusal=reason;
        return {reason:refusal,async renew(jpeg){
          // This is a dead end before the first step. Close and retire all
          // old proposals. No call IDs or argument values cross contexts.
          if(current!==owner||recent.length)return false;
          const settled=owner.receiptFence(),stats=await owner.finish(jpeg);
          cancel.signal.throwIfAborted();
          if(stats.errors||!settled()||current!==owner||recent.length)return false;
          current=open();
          await current.connect('No input was sent. The previous attempt was refused: '+refusal+
            '. Reassess the original request on the current screen. Use a different permitted approach if needed.');
          return true;
        }};
      }
      if(!followup||outcome?.needsView)return;
      const ticket=current.opportunity();
      if(ticket)followup=false;
      return ticket;
    },
    async connect(){
      if(options?.documentFocus&&(!options.checkGrant||!options.matchView))throw Error('Document input requires a live operator grant');
      return current.connect(options?.documentFocus?await options.initialContext():undefined);
    },
    fieldOnly:()=>editing,
    snapshot(jpeg){
      if(ended)throw Error('session closing');
      if(restoring)throw Error('restoration in progress');
      if(stale)return null;
      if(!restore)return current.snapshot(jpeg);
      restoring=true;
      return restoreControls(jpeg).finally(()=>{restoring=false});
    },
    reply(id,result){
      const sent=current.reply(id,result);
      if(sent&&denied){
        if(result.posted)denied.posted();
        else if(result.status==='outside_input_grant')denied.rejected(generation,id);
      }
      if(cold){
        // A permission, focus, delivery or unknown failure is terminal for
        // this recovery route. Silence alone cannot arm a restart.
        if(sent&&result.posted===false&&['pointer_requires_kind_and_point','pointer_requires_kind_and_target',
          'describe_one_visible_target','use_one_normalized_x_y_point','unsupported_key_choose_another_control',
          'modifier_only_send_complete_shortcut_in_one_key_call','target_unconfirmed'].includes(result.status))
          reason=result.status;
        else cold=false;
      }
      return sent;
    },
    finish(jpeg,observer){
      ended=true;
      return current.finish(jpeg,observer);
    },
    record(input){
      cold=false;
      if(editing)restore=true;
      // Retain only trusted action names and validated shortcut identifiers.
      recent.push(input.keys?.join('+')??input.action);
      if(recent.length>5)recent.shift();
      reviewed=undefined;
    },
    check(input){
      if(reviewed&&input.keys?.join('+')===reviewed)throw Error('previous_shortcut_already_sent');
      current.check(input);
      options?.checkGrant?.(input);
      if(input.action==='DONE'&&denied?.reviewFinish(generation))throw Error('verify_after_rejected_input');
    },
    async reviewGoal(jpeg){
      const stats=await current.finish(jpeg);
      if(stats.errors)throw Error('failed to close before review');
      cancel.signal.throwIfAborted();
      const state=await inspectOutcome(instruction,jpeg,transport,slices,cancel.signal,note);
      cancel.signal.throwIfAborted();
      if(ended)throw Error('session closing');
      outcome.bind(state,screenHash(jpeg));
      if(outcome.unresolved)return state;
      // On a visual match there is no legal edit. Remove the write tools
      // from the new connection as well as guarding the executor.
      const confirm=state==='satisfied';
      current=confirm?session(instruction,note,cancel,transport,slices,'confirm'):open();
      reviewed=recent.at(-1);
      await current.connect(confirm?undefined:
        'Your finish was withheld. Already sent: '+(recent.join(', ')||'none')+
        '. A screen check found a possible conflict. Recheck what remains. Do not repeat completed changes.');
      return state;
    },
    async inspect(jpeg,purpose){
      const stats=await current.finish(jpeg);
      if(stats.errors)throw Error('failed to close before review');
      const role=await inspectField(jpeg,transport,slices,cancel.signal,note);
      // Carry a validated destination category only. No draft, coordinates,
      // deferred call or authorization crosses the connection boundary.
      const pending=resume&&roles.includes(purpose);
      if(pending){
        const same=await options.matchView(jpeg);
        cancel.signal.throwIfAborted();
        note('field.resume',{same:same===true,agrees:role===purpose,purpose,role});
        if(same!==true)return null;
      }
      current=open(scoped&&pending&&role===purpose);
      reviewed=recent.at(-1);
      const facts='Continue the task. '+(history?history.describe()+'Recent steps were ':'Already sent: ')+(recent.join(', ')||'none')+
        '. Do not repeat the last shortcut. Typing was withheld. Current focus estimate: '+role+'.';
      if(editing){
        note('field.scoped',{});
        await current.connect(facts+' Pending destination: '+purpose+
          '. Recheck the screen. If the edit is still appropriate, propose the text afresh using type. '+
          'Use wait for normal controls or fail if impossible.');
        if(history)note('focus.handoff',history.counts());
        return role;
      }
      await current.connect(facts+(pending?
        ' Pending intent: type into '+purpose+'. Recheck the screen. If already focused, avoid refocusing. '+
        'Make a fresh proposal using the original task and current view. Otherwise reassess the destination.':
        ' Decide again from the image. Change focus first if it does not match the intended destination.'));
      if(history)note('focus.handoff',history.counts());
      return role;
    }
  };
}

// Pi validates the tool and arguments first. Resolving a proposal has
// no input authority: the driver still owns every subsequent write gate.
async function resolveInput(actor,proposal,args,jpeg,signal,authorize){
  if(actor.locate&&(proposal.name==='pointer'||Object.hasOwn(mouse,proposal.name))){
    const grouped=proposal.name==='pointer';
    if(grouped&&(typeof args.kind!=='string'||!Object.hasOwn(mouse,args.kind)))throw Error('invalid pointer kind');
    let point;
    if(actor.clickReview){
      await actor.clickReview.fresh(jpeg);
      authorize();
    }
    try{
      point=await actor.locate({jpeg,target:args.target,id:proposal.id,signal});
    }catch(err){
      signal.throwIfAborted();
      if(err.message==='scene_changed')throw err;
      throw Error('locator_unavailable');
    }
    authorize();
    if(!point)throw Error('target_unconfirmed');
    args=grouped?{kind:args.kind,point}:{point};
  }
  const input=command(proposal.name,args);
  if(actor.clickReview){
    await actor.clickReview.fresh(jpeg);
    authorize();
    actor.clickReview.check(input,jpeg);
  }
  if(actor.checkPointer&&(proposal.name==='pointer'||Object.hasOwn(mouse,proposal.name))){
    if(!await actor.checkPointer(jpeg))throw Error('scene_changed');
    authorize();
  }
  return input;
}

async function decide({actor,runtime,signal,observation,step,note,guard,writes,shortcuts,bound=false,opening}){
  let focus,reviewed=false,extra,reserve=false,passive=false;
  if(!bound||observation.step!==0)opening=undefined;
  for(let attempt=1;;attempt++){
    if(actor.atLimit?.()){
      note('decision.limit',{step:observation.step,attempt});
      return null;
    }
    // A conflicting wait uses the normal refusal budget. Other recovery
    // tickets can grant one extra unit.
    const reconsider=extra?.reason==='wait_conflict';
    const budget=3+Number(!!focus)+Number(reviewed)+Number(!!extra&&!reconsider);
    if(!passive&&attempt>budget){
      if(reconsider)note('wait.exhausted',{step:observation.step,attempt});
      if(extra||!bound)return null;
      if(opening){
        const next=await opening.renew(actor,observation);
        if(!next)return null;
        ({actor,runtime}=next);
        signal.throwIfAborted();
        extra={reason:'opening'};
      }else{
        extra=reserve?{reason:'finish.review'}:actor.opportunity?.();
        if(!extra)return null;
        signal.throwIfAborted();
        const same=await actor.matchView(observation.jpeg);
        signal.throwIfAborted();
        note('decision.followup',{step:observation.step,attempt,reason:extra.reason,same});
        if(same!==true)return null;
        if(extra.renew){
          const start=performance.now();
          if(!await extra.renew(observation.jpeg))return null;
          signal.throwIfAborted();
          const matched=await actor.matchView(observation.jpeg);
          signal.throwIfAborted();
          note('decision.restart',{step:observation.step,ms_reopen:Math.round(performance.now()-start),matched});
          if(matched!==true)return null;
        }
      }
    }
    // A focus or outcome review drains the old session and opens a new
    // one. Capture the live connection on each attempt, even after review.
    if(reconsider){
      signal.throwIfAborted();
      const same=await actor.matchView(observation.jpeg);
      signal.throwIfAborted();
      if(same!==true){note('wait.stale',{step:observation.step,attempt});return null}
    }
    const fenced=!!extra||observation.reobserved===true;
    const settled=actor.recovery?.fence(observation.step)||(fenced&&actor.receiptFence());
    // The model alone may see a one-shot derivative. Keep original pixels
    // for geometry, guards, locator, readback, terminal audit and retry.
    const project=!passive&&actor.pointerView?.take(observation);
    const jpeg=project?await project():observation.jpeg;
    if(project)signal.throwIfAborted();
    const proposal=passive?await actor.passive(observation.jpeg):await actor.snapshot(jpeg);
    const ready=!settled||settled()&&!(reconsider&&proposal?.waitTurn?.late);
    if(!ready){
      if(ready===false&&proposal)actor.reply(proposal.id,{posted:false,status:'receipt_pending'});
      note('decision.unsettled',{step:observation.step,attempt});
      return null;
    }
    if(passive&&!proposal){note('reobserve.stopped',{step:observation.step});return null}
    if(!proposal){note('no_call',{step:observation.step,attempt});continue}
    // Refuse the entire conflict, including WAIT. Only a later decision
    // on the same live view may post. A standalone WAIT is always legal.
    if(!passive&&(proposal.waitTurn?.repeat||reconsider&&proposal.waitTurn?.mixed)){
      if(!actor.reply(proposal.id,{posted:false,status:'wait_must_be_alone_reassess_next_screen'}))
        throw Error('missing wait refusal');
      note('wait.reconsider',{step:observation.step,attempt});
      extra={reason:'wait_conflict'};
      continue;
    }
    let posted=false,next,sealing=false;
    try{
      const facts=await runtime.dispatch({...proposal,signal,model,execute:async(args,_,authorize)=>{
        if(passive&&(proposal.name!=='wait'||Object.keys(args).length))throw Error('Stale view');
        if(actor.outcome?.needsView){
          actor.outcome.check(screenHash(observation.jpeg),{finish:proposal.name==='finish',fail:proposal.name==='fail'});
        }
        const input=await resolveInput(actor,proposal,args,observation.jpeg,signal,authorize);
        actor.check?.(input);
        // Only this explicitly scoped tool has a fixed destination role.
        const document=actor.documentFocus&&input.action==='TYPING';
        if(document&&(!bound||'field' in args||'purpose' in args))throw Error('field_mismatch_refocus');
        const purpose=document?'content':args.purpose;
        writes?.check(input);
        if(actor.documentFocus&&proposal.name==='key'){
          await actor.documentFocus(input,observation.jpeg);
          authorize();
        }
        // Bind intent before any cached or fresh focus decision can reject it.
        if(actor.history&&input.action==='TYPING'&&!actor.history.accepts(purpose)){
          note('focus.intent_changed',{step:observation.step});
          throw Error('field_mismatch_refocus');
        }
        if(input.action==='DONE'&&actor.outcome?.needsCheck)throw Error('review_before_finish');
        if(bound&&input.action==='TYPING'){
          if(!focus&&writes?.defer?.(observation.jpeg)){
            note('focus.deferred',{step:observation.step});
            throw Error('focus_unclear_refocus');
          }
          if(!focus&&writes?.veto(observation.jpeg,purpose)){
            note('focus.veto',{step:observation.step});
            throw Error('field_mismatch_refocus');
          }
          // In native mode the trusted operator rechecks this proposal at
          // the keyboard boundary too. Do not cache a positive role or fall
          // through to a visual guess on a missing/negative answer.
          let current=focus;
          if(actor.documentFocus){
            const start=performance.now();
            current=await actor.documentFocus(input,observation.jpeg)===true?'content':null;
            signal.throwIfAborted();
            authorize();
            note('focus.native',{step:observation.step,matched:current===purpose,ms_read:Math.round(performance.now()-start)});
          }else if(!current)throw Error('review_before_typing');
          if(!roles.includes(current)||current!==purpose)throw Error('field_mismatch_refocus');
        }
        // Reopening the same menu against identical pixels can otherwise
        // exhaust the episode. Keep plain keys, waits and scrolls repeatable.
        const guarded=input.action.endsWith('CLICK');
        const before={stamp:observation.jpeg};
        shortcuts?.check(input,before.stamp);
        if(guarded)guard?.check(input,before);
        sealing=input.action==='DONE'&&actor.checkFinish!==undefined;
        if(sealing||fenced||actor.fieldOnly?.()||actor.outcome?.needsView||proposal.heldUntil!==undefined||actor.pointerView){
          const same=sealing?await actor.checkFinish(observation.jpeg):await actor.matchView?.(observation.jpeg);
          if(same!==true)throw Error('scene_changed');
          authorize();
          if(proposal.heldUntil!==undefined&&!(performance.now()<proposal.heldUntil))throw Error('expired_input');
          if(fenced&&!settled())throw Error('receipt_pending');
        }
        signal.throwIfAborted();
        opening?.stop();
        posted=true;
        next=await step(input);
        // A trusted operator can explicitly veto a dispatch before OS
        // input. Missing or exceptional replies have unknown effects.
        if(next?.type==='not_posted')return {posted:false,status:'operator_veto'};
        if(passive&&(!['observation','ended'].includes(next?.type)||next.step!==observation.step+1||
            (next.type==='observation'&&!next.jpeg)))throw Error('Unknown wait outcome');
        if(next.type==='withheld'){
          if(input.action!=='TYPING'||next.step!==observation.step||!['scene_changed','view_limit'].includes(next.status))
            throw Error('Unexpected withheld input');
          return {posted:false,status:next.status};
        }
        actor.record?.(input);
        actor.pointerView?.posted(input,next);
        const seen=next.type==='observation';
        const changed=seen&&next.jpeg!==before.stamp;
        if(actor.history&&next.type!=='ended'){
          if(!seen||!next.jpeg)throw Error('Missing observation');
          actor.history.confirmed(input.action,{step:next.step,changed,purpose});
        }
        if(changed&&actor.outcome?.needsView)actor.outcome.observed(screenHash(next.jpeg));
        writes?.record(input,changed);
        shortcuts?.record(input,before.stamp,changed);
        // Invalidate the previous scene on every visible transition, even
        // one caused by another kind of input.
        if(guard&&(guarded||changed))guard.record(input,before,seen?{stamp:next.jpeg}:null);
        const status=seen?(changed?'screen_changed':'screen_unchanged'):'stepped';
        const pending=seen&&bound&&input.action==='TYPING';
        return {action:proposal.name==='pointer'?args.kind:proposal.name,posted:true,
          ...(seen&&actor.documentFocus?{document_focus:next.documentFocus===true}:{}),
          status:pending?'field_pending':status};
      }});
      const acknowledged=actor.reply(proposal.id,facts);
      if(passive&&facts.posted){
        if(!acknowledged)throw Error('missing wait receipt');
        note('reobserve.wait',{step:observation.step});
        if(next.type==='observation')actor.recovery.observe(next.step,actor.receiptFence());
      }
      // A writer refusal already ended the operator. Do not send a second stop.
      return facts.posted||next?.type==='withheld'?next:null;
    }catch(err){
      if(posted||signal.aborted)throw err; // unknown side effects must never be replayed
      if(sealing&&err.message!=='scene_changed')throw err; // no more proposals after a terminal comparison
      if(passive){
        actor.reply(proposal.id,{posted:false,status:'stale_view_no_input'});
        note('reobserve.stopped',{step:observation.step});
        return null;
      }
      if(err.message==='receipt_pending'){
        // Never address a previous connection's call ID on its replacement.
        note('decision.unsettled',{step:observation.step,attempt});
        return null;
      }
      if(err.message==='review_before_finish'&&actor.outcome?.needsCheck&&!reviewed){
        opening?.stop();
        if(!actor.reply(proposal.id,{posted:false,status:'review_before_finish'}))throw Error('review receipt missing');
        const start=performance.now();
        note('outcome.defer',{step:observation.step,attempt});
        const state=await actor.reviewGoal(observation.jpeg);
        signal.throwIfAborted();
        note('outcome.read',{step:observation.step,state,ms_read:Math.round(performance.now()-start)});
        if(actor.outcome.unresolved)return null;
        reviewed=true;
        continue;
      }
      if(err.message==='review_before_typing'){
        opening?.stop();
        if(!actor.reply(proposal.id,{posted:false,status:'review_before_typing'}))throw Error('review receipt missing');
        const start=performance.now();
        note('focus.defer',{step:observation.step,attempt});
        focus=await actor.inspect(observation.jpeg,proposal.args.purpose);
        if(focus===null)return null;
        writes?.remember(observation.jpeg,focus);
        signal.throwIfAborted();
        note('focus.read',{step:observation.step,role:focus,ms_read:Math.round(performance.now()-start)});
        continue;
      }
      const status=refusal(proposal,err,!!actor.locate);
      note('refused',{step:observation.step,status,attempt,action:proposal.name});
      if(status==='scene_changed'&&proposal.name!=='finish'&&bound&&!extra&&!opening&&!actor.outcome&&
          actor.recovery?.claim(observation.step)){
        if(!actor.reply(proposal.id,{posted:false,status:'scene_changed_only_wait_can_refresh'}))
          throw Error('missing stale receipt');
        note('reobserve.offered',{step:observation.step});
        passive=true;
        continue;
      }
      const keyDenied=proposal.name==='key'&&status==='outside_input_grant'&&actor.keyDenial;
      const sent=actor.reply(proposal.id,keyDenied||{posted:false,status});
      opening?.rejected(status,sent);
      if(status==='verify_after_rejected_input'){
        const same=sent&&await actor.matchView(observation.jpeg)===true;
        note('decision.challenge',{step:observation.step,attempt,remaining:Math.max(0,budget-attempt),sent,same});
        if(!same)return null;
        signal.throwIfAborted();
        // A challenge at the boundary would otherwise spend the last
        // decision on a refusal. Use the existing single follow-up lease,
        // including its ACK and current-view fences. Never replay input.
        reserve=!!actor.reserveReview&&attempt===budget&&!extra;
      }
      if(status==='scene_changed'&&sent&&!sealing&&!actor.recovery&&!opening&&bound&&!extra&&!observation.reobserved&&
          proposal.heldUntil===undefined&&actor.reobserve){
        const fresh=await actor.reobserve(observation);
        if(fresh)note('decision.reobserved',{step:observation.step});
        return fresh;
      }
      if(status==='scene_changed'||status==='expired_input')return null; // no further decisions on this stale observation
    }
  }
}

// Each connection has one immutable vocabulary. Adaptive starts grouped
// and can replace it once before input, keeping the same bound instructions.
function interfaceFor(layout='grouped',locate=false){
  if(!['grouped','discrete','adaptive'].includes(layout))throw Error('Invalid tool interface');
  const discrete=layout==='discrete';
  return {splitPointer:discrete,slotGuidance:discrete,locate};
}

// No assignment, image, task text or expected result belongs in this identity.
function fingerprint(policy,track='solo',checkPointer=false,layout='grouped',followup=false,stepHistory=false,waitTurn=false,reobserve=false,checkFinish=false){
  const digest=require('node:crypto').createHash('sha256').update(JSON.stringify({
    tools:toolsFor(policy,interfaceFor(layout,track==='owl4b')),track,checkPointer,layout,followup,stepHistory,waitTurn,checkFinish}));
  digest.update(fs.readFileSync(require.resolve('../FlagDive/plugins/computer/wait-turn.cjs')));
  if(track==='owl4b')digest.update(fs.readFileSync(require.resolve('../scripts/x11/owl/locate.cjs')));
  if(reobserve)
    digest.update(String(reobserve)).update(fs.readFileSync(require.resolve('../FlagDive/plugins/computer/reobserve.cjs')));
  if(layout==='adaptive')digest.update(fs.readFileSync(require.resolve('../FlagDive/plugins/computer/opening.cjs')));
  for(const source of [__filename,require.resolve('../FlagDive/plugins/computer/live-input.cjs'),
      require.resolve('../FlagDive/plugins/computer/key-progress.cjs'),
      require.resolve('../FlagDive/plugins/computer/guards.cjs'),
      require.resolve('../third_party/desktop-feedback/history.cjs'),
      require.resolve('../third_party/desktop-feedback/guard.cjs'),
      require.resolve('../FlagDive/plugins/computer/step-history.cjs'),
      require.resolve('../FlagDive/plugins/computer/key-name.cjs'),
      require.resolve('../FlagDive/solo/realtime.cjs'),require.resolve('../FlagDive/solo/omni.cjs'),
      require.resolve('../FlagDive/pi/runtime.mjs')])digest.update(fs.readFileSync(source));
  return digest.digest('hex');
}

function profileFor(slices='1'){
  const base=screenshotProfile(slices);
  const reviewKeys=process.env.FD_OSWORLD_REVIEW_KEYS==='1';
  if(!['0','1'].includes(process.env.FD_OSWORLD_REVIEW_KEYS??'0')||
      reviewKeys&&(base.screenshotPolicy!=='bound'||base.followup))throw Error('Invalid key review policy');
  const actorHash=reviewKeys?screenHash(base.actorHash+'|reviewKeys'):base.actorHash;
  return {...base,reviewKeys,actorHash};
}

function screenshotProfile(slices){
  if(!['1','4','9'].includes(slices))throw Error('Invalid screenshot slice count');
  const screenshotSlices=Number(slices);
  const screenshotPolicy=process.env.FD_OSWORLD_POLICY??'baseline';
  const stepHistory=process.env.FD_OSWORLD_STEP_HISTORY==='1';
  if(!['0','1'].includes(process.env.FD_OSWORLD_STEP_HISTORY??'0')||stepHistory&&screenshotPolicy!=='bound')
    throw Error('Step history requires independent focus review');
  if(!['baseline','slots','focus','bound'].includes(screenshotPolicy))throw Error('Invalid screenshot policy');
  const track=process.env.FD_OSWORLD_TRACK??'solo';
  const layout=process.env.FD_OSWORLD_INTERFACE??'grouped';
  const checkPointer=track==='owl4b'||layout!=='grouped'||process.env.FD_OSWORLD_CHECK_POINTER==='1';
  if(!['solo','owl4b'].includes(track)||checkPointer&&screenshotPolicy!=='bound')throw Error('Invalid pointer profile');
  const checkFinish=process.env.FD_OSWORLD_CHECK_FINISH==='1';
  if(!['0','1'].includes(process.env.FD_OSWORLD_CHECK_FINISH??'0')||checkFinish&&!checkPointer)
    throw Error('Finish comparison requires the bound profile with live checks');
  const followupMode=process.env.FD_OSWORLD_FOLLOWUP??'0';
  const followup=followupMode==='cold'?'cold':followupMode==='1';
  if(layout==='adaptive'&&followup)throw Error('Choose a single recovery policy');
  if(!['0','1','cold'].includes(followupMode)||followup&&!checkPointer)
    throw Error('Follow-up requires the bound profile with live checks');
  const waitTurn=process.env.FD_OSWORLD_WAIT_TURN==='1';
  if(!['0','1'].includes(process.env.FD_OSWORLD_WAIT_TURN??'0')||
      waitTurn&&(!checkPointer||followup||!['grouped','discrete'].includes(layout)))
    throw Error('Wait turn requires live checks without follow-up');
  const ram=process.env.FD_OSWORLD_RAM??'2560M';
  const timeoutAudit=process.env.FD_OSWORLD_TIMEOUT_AUDIT??'0';
  if(!['0','1'].includes(timeoutAudit))throw Error('Invalid timeout audit setting');
  const mode=process.env.FD_OSWORLD_REOBSERVE??'0';
  const readOnly=mode==='readonly',reobserve=mode!=='0';
  if(!['0','1','readonly'].includes(mode)||
      reobserve&&(!checkPointer||followup||layout==='adaptive'))
    throw Error('Reobservation requires checked pointers without other recovery modes');
  if(!['2G','2560M','3G','4G'].includes(ram))throw Error('Invalid VM memory profile');
  const operatorHash=require('node:crypto').createHash('sha256')
    .update(fs.readFileSync(path.join(__dirname,'verified.py'))).digest('hex');
  return {ram,model,service:'patched',track,layout,checkPointer,reobserve,screenshotSlices,screenshotPolicy,writeFence:true,operatorHash,
    timeoutAudit:timeoutAudit==='1',
    followup,stepHistory,waitTurn,readOnly,checkFinish,
    actorHash:fingerprint(screenshotPolicy,track,checkPointer,layout,followup,stepHistory,waitTurn,readOnly?mode:reobserve,checkFinish)};
}

function assignment(key,full){
  if(!/^[a-z_]+\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(key))return false;
  const [domain,id]=String(key).split('/');
  // Full membership is checked against the pinned manifest on the VM
  // before creating the guest. The pilot has a second local check.
  return full||require('./pilot50.json')[domain]?.includes(id)===true;
}

// The operator consumes this request and ends the step on a negative
// verdict. A missing or malformed response is an unknown outcome.
function typingCheck(reply,step){
  if(reply?.type!=='typing.checked'||reply.step!==step||![true,false,null].includes(reply.same))
    throw Error('Unknown typing outcome');
  if(reply.same===true)return;
  return {type:'withheld',step,status:reply.same===null?'view_limit':'scene_changed'};
}

// In audit mode a local stop must wait for a clean actor drain.
// Cancellation or drain failure closes the pipe without authorization.
async function closeEpisode(actor,jpeg,pipe,signal,exhausted,steps,audit=false){
  const stop=exhausted?JSON.stringify({step:steps,stop:true})+'\n':undefined;
  const defer=exhausted&&audit;
  if(!defer)pipe.end(stop);
  const stats=await actor.finish(jpeg);
  signal.throwIfAborted();
  if(stats.errors)throw Error('incomplete drain');
  if(defer)pipe.end(stop);
}

// The isolated guest may still need to unwind its evaluator and delete
// disposable state. Retire the result without killing its cleanup process.
async function terminalResult(read,signal){
  signal.throwIfAborted();
  let cancel;
  const aborted=new Promise((_,reject)=>{
    cancel=()=>reject(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
  });
  try{
    const result=await Promise.race([read(),aborted]);
    signal.throwIfAborted();
    return result;
  }finally{
    signal.removeEventListener('abort',cancel);
  }
}

async function main(){
  const argv=process.argv.slice(2),guest=process.env.FD_GUEST;
  if(argv[0]==='--profile'&&argv.length<=2){
    console.log(JSON.stringify(profileFor(argv[1])));
    return;
  }
  const full=argv[0]==='--full';
  if(full)argv.shift();
  const isolated=argv[0]==='--isolated';
  if(isolated)argv.shift();
  const guest_network=isolated?'internal':'user';
  const [key,dir,slices,...rest]=argv;
  const profile=profileFor(slices);
  if(profile.timeoutAudit&&!isolated)throw Error('Timeout audit requires --isolated');
  const {ram,operatorHash,screenshotSlices,screenshotPolicy}=profile;
  const checkTyping=screenshotPolicy==='bound';
  if(!dir||rest.length||!path.isAbsolute(guest||'')||!assignment(key,full))
    throw Error('Set FD_GUEST and supply an assigned domain/uuid and a fresh directory');
  const [domain,id]=key.split('/');
  const {createRuntime}=await import('../FlagDive/pi/runtime.mjs');
  fs.mkdirSync(dir,{mode:0o700});
  const log=fs.openSync(path.join(dir,'events.jsonl'),'wx',0o600);
  const start=performance.now();
  function note(type,data={}){fs.writeSync(log,JSON.stringify({...data,type,ms:Math.round(performance.now()-start)})+'\n')}
  function audit(obs){
    if(process.env.FD_OSWORLD_AUDIT!=='1')return;
    const filename='step-'+String(obs.step).padStart(2,'0')+'.jpg';
    fs.writeFileSync(path.join(dir,filename),Buffer.from(obs.jpeg,'base64'),{flag:'wx',mode:0o600});
  }
  const assisted=profile.track==='owl4b';
  const makeRuntime=options=>createRuntime({plugins:[{id:'computer',tools:()=>toolsFor(screenshotPolicy,options)}],note});
  const cancel=new AbortController(),{signal}=cancel;
  const cmd='cd ~/goal1/osworld && op=verified-'+operatorHash+'.py && '+
    'if [ ! -f "$op" ]; then op=verified.py; fi && echo "'+operatorHash+'  $op" | sha256sum --check --status && '+
    'PYTHONPATH=upstream env/bin/python -Bu "$op" Ubuntu.qcow2 --ram '+ram+(full?' --full':'')+
    (profile.reobserve?' --reobserve':'')+
    (profile.checkFinish?' --check-finish':'')+
    (profile.checkPointer?' --check-pointer':'')+(checkTyping?' --check-typing':'')+(assisted?' --locator':'')+
    (isolated?' --isolated':'')+(isolated&&profile.timeoutAudit?' --timeout-audit':'')+' --case '+key;
  const child=spawn(guest,[cmd],{stdio:['pipe','pipe',fs.openSync(path.join(dir,'operator.log'),'wx',0o600)]});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const stop=()=>cancel.abort(Error('interrupted'));
  child.on('error',stop);
  child.stdin.on('error',stop);
  signal.addEventListener('abort',()=>child.stdin.end(),{once:true});
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  const timer=setTimeout(stop,600000);
  async function read(limit=800000){
    const {done,value}=await lines.next();
    if(done||value.length>limit)throw Error('operator unavailable');
    return JSON.parse(value);
  }
  let steps=0,actor,runtime,opening;
  let outcome={domain,id,reward:0,steps,status:'error',guest_network};
  try{
    note('boot',{domain,id,...profile,guest_network,checkTyping});
    let obs=await read();
    let withheldWrite=false;
    signal.throwIfAborted();
    if(obs.type!=='observation'||obs.step!==0)throw Error('invalid initial state');
    note('desktop',{audit:process.env.FD_OSWORLD_AUDIT==='1'});
    audit(obs);
    const transport=()=>new WebSocket(
      'ws://127.0.0.1:51284/v1/realtime?model='+model,
      {perMessageDeflate:false,followRedirects:false,handshakeTimeout:8000,maxPayload:2097152});
    const options=interfaceFor(profile.layout);
    options.reviewKeys=profile.reviewKeys;
    let viewReads=0;
    options.stepHistory=profile.stepHistory;
    if(profile.checkPointer){
      if(profile.reobserve){
        const {Reobserve}=require('../FlagDive/plugins/computer/reobserve.cjs');
        options.recovery=new Reobserve({readOnly:profile.readOnly});
      }
      async function view(kind){
        signal.throwIfAborted();
        if(profile.waitTurn&&viewReads>=8){
          note('wait.view_limit',{step:steps});
          throw Error('scene_changed');
        }
        viewReads++;
        child.stdin.write(JSON.stringify({step:steps,view:kind})+'\n');
        const reply=await read(kind==='png'?4000000:256);
        if(reply.step!==steps||reply.type!==kind)throw Error('Out of order view check');
        return reply;
      }
      async function checkPointer(jpeg){
        if(jpeg!==obs.jpeg)throw Error('scene_changed');
        const reply=await view('match');
        if(typeof reply.same!=='boolean')throw Error('Invalid live view verdict');
        const same=options.recovery?.compared(steps,reply.same)??reply.same;
        note('pointer.checked',{step:steps,same});
        return same;
      }
      if(profile.checkFinish)options.checkFinish=async jpeg=>{
        // Use the existing read budget. A finish verdict never unlocks a wait.
        const same=jpeg===obs.jpeg&&viewReads<8&&(await view('finish')).same===true;
        note('finish.checked',{step:steps,same});
        return same;
      };
      if(profile.waitTurn){
        options.waitTurn=true;
        options.matchView=async jpeg=>{
          if(viewReads>=8){note('wait.view_limit',{step:steps});return false}
          const same=jpeg===obs.jpeg&&(await view('match')).same===true;
          note('wait.checked',{step:steps,same});
          return same;
        };
      }
      if(profile.followup){
        options.followup=profile.followup;
        let first=true;
        options.matchView=async jpeg=>{
          // Preserve the guest's existing ceiling of eight read-only
          // requests. Reserve both checks plus any locator conversion.
          if(viewReads>(first?(profile.followup==='cold'?3:4):7)){
            note('followup.exhausted',{step:steps});
            return false;
          }
          first=false;
          const same=jpeg===obs.jpeg&&(await view('match')).same===true;
          note('followup.checked',{step:steps,same});
          return same;
        };
      }
      if(assisted)options.locate=require('../scripts/x11/owl/locate.cjs').screenshotLocator({
        note,
        encode:async jpeg=>{
          if(jpeg!==obs.jpeg)throw Error('scene_changed');
          return (await view('png')).png;
        },
        read:async()=>await checkPointer(obs.jpeg)?obs.jpeg:null
      });
      else options.checkPointer=checkPointer;
      if(profile.layout==='adaptive')options.matchView=jpeg=>
        steps===0&&viewReads<8&&checkPointer(jpeg);
    }
    const instruction=obs.instruction;
    function bind(grant){
      signal.throwIfAborted();
      runtime=makeRuntime(grant);
      actor=screenshotPolicy==='bound'?reviewedSession(instruction,note,cancel,transport,screenshotSlices,grant):
        session(instruction,note,cancel,transport,screenshotSlices,screenshotPolicy);
    }
    if(profile.layout==='adaptive'){
      const {OpeningDecision}=require('../FlagDive/plugins/computer/opening.cjs');
      // Reserve three handoff reads, up to two for a locator and a
      // final match. Never enlarge the operator's eight-read allowance.
      opening=new OpeningDecision({signal,note,
        match:(jpeg,phase)=>(phase!=='before'||viewReads<=(assisted?2:3))&&options.matchView(jpeg),
        async replace(){
          bind({...options,splitPointer:true});
          await actor.connect();
          return {actor,runtime};
        }});
    }
    bind(options);
    await actor.connect();
    const guard=new InputGuard(),writes=new WriteFence(),bound=screenshotPolicy==='bound';
    const shortcuts=bound?new ShortcutGuard():null;
    let exhausted=false;
    while(true){
      viewReads=0;
      const next=await decide({actor,runtime,signal,observation:obs,note,guard,writes,bound,shortcuts,opening,
        step:async input=>{
        child.stdin.write(JSON.stringify({step:steps,input})+'\n');
        if(checkTyping&&input.action==='TYPING'){
          const start=performance.now();
          const withheld=typingCheck(await read(256),steps);
          withheldWrite=!!withheld;
          note('typing.checked',{step:steps,status:withheld?.status??'matched',ms_check:Math.round(performance.now()-start)});
          if(withheld)return withheld;
        }
        note('post',{step:steps,action:input.action,x:input.x,y:input.y,
          navigation:process.env.FD_OSWORLD_AUDIT==='1'&&['enter','esc','tab','up','down','left','right'].includes(input.key)?input.key:undefined,
          shortcut:process.env.FD_OSWORLD_AUDIT==='1'?input.keys?.join('+'):undefined});
        const reply=await read();
        if(reply.step!==steps+1||!['observation','ended'].includes(reply.type))throw Error('unknown action outcome');
        steps++;
        if(reply.type==='observation')audit(reply);
        note('stepped',{step:steps,changed:reply.jpeg?reply.jpeg!==obs.jpeg:undefined});
        return reply;
      }});
      if(!next){exhausted=true;break}
      if(next.type==='ended'||next.type==='withheld')break;
      obs=next;
    }
    await closeEpisode(actor,obs.jpeg,child.stdin,signal,exhausted,steps,profile.timeoutAudit);
    const result=await terminalResult(read,signal);
    signal.throwIfAborted();
    if(result.domain!==domain||result.id!==id||result.steps!==steps||result.guest_network!==guest_network||
        !['evaluated','timeout'].includes(result.status)||
        (withheldWrite&&(result.status!=='timeout'||result.reward!==0)))
      throw Error('invalid operator outcome');
    if((exhausted||withheldWrite)!==(result.status==='timeout')||('timeout_check' in result&&
        (!exhausted||!isolated||!profile.timeoutAudit||result.reward!==0)))throw Error('unexpected timeout outcome');
    outcome=result;
  }finally{
    clearTimeout(timer);
    if(!child.stdin.writableEnded)child.stdin.end();
    if(outcome.status==='error')stop();
    outcome.steps=steps;
    outcome.profile=profile;
    note('result',outcome);
    fs.writeFileSync(path.join(dir,'outcome.json'),JSON.stringify(outcome)+'\n',{flag:'wx',mode:0o600});
    console.log(JSON.stringify(outcome));
  }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1});
module.exports={profileFor,assignment,fingerprint,interfaceFor,resolveInput,command,declarations,session,decide,WriteFence,toolsFor,inspectField,inspectOutcome,inspectFinish,inspectValues,inspectSelection,reviewedSession,proposalInfo,closeEpisode,terminalResult,typingCheck};
