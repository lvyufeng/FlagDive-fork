'use strict';
const {EventEmitter}=require('node:events');
const test=require('node:test');
const assert=require('node:assert/strict');
const {Realtime,model}=require('../FlagDive/solo/realtime.cjs');

test('robot camera cannot acquire desktop or actuator tools',()=>{
  const options={scope:'robot',omni:true,quiet:true,taskPrompt:'test',transport(){}};
  for(const name of ['robot_move','robot_grip','click','field']){
    assert.throws(()=>new Realtime({...options,tools:[{name}]}),/invalid policy/);
  }
  const tools=[{name:'robot_point'}];
  assert.throws(()=>new Realtime({...options,tools,scope:'verified'}),/invalid policy/);
  assert.throws(()=>new Realtime({...options,tools,screenshotPolicy:'inspect'}),/invalid screenshot policy/);
});

test('overhead calibration preserves axis directions and rejects extrapolation',async()=>{
  const {project}=await import('../scripts/rua/camera.mjs');
  assert.deepEqual(project({x:500,y:500}),{x:0,y:-50});
  assert.deepEqual(project({x:250,y:750}),{x:-320,y:-210});
  for(const x of [-1,1001,NaN,1.7,'2'])assert.throws(()=>project({x,y:0}),/Invalid camera point/);
});

const input={jpeg:'/9j/AA==',color:'blue',items:'privileged',held:'privileged'};

test('step proposals cannot switch arm interfaces or access desktop and judge tools',async()=>{
  const {proposeAction}=await import('../scripts/rua/point.mjs');
  const {createRobot}=await import('../FlagDive/plugins/robot/index.mjs');
  const tools=createRobot({}).declarations;
  const request={...input,arm:'native',taskPrompt:'Pick the blue parcel.',tools};
  const args={x:34,y:-50,z:122};
  const mock=service({unitMs:200,name:'robot_move',proposals:[args]});
  assert.deepEqual(await proposeAction(request,mock.transport),{name:'robot_move',args,frames:2});
  assert.doesNotMatch(JSON.stringify(mock.wire),/privileged|robot_point|drag_to/);
  for(const [scope,blocked] of [
    ['arm-native',['press_space','drag_to','key_hold','pick','place']],
    ['arm-gui',['robot_grip','robot_move','pick','place']],
    ['arm-skill',['press_space','drag_to','key_hold','robot_grip','robot_move','observe']],
    ['arm-planner',['press_space','drag_to','key_hold','robot_grip','robot_move','choose_order']],
    ['arm-orders',['pick','place','observe','stop_transfer','robot_grip','robot_move']]
  ]){
    for(const name of [...blocked,'robot_point','select_order','save','finish','score']){
      assert.throws(()=>new Realtime({scope,omni:true,quiet:true,transport(){},taskPrompt:'test',
        tools:[{name}]}),/invalid policy/);
    }
  }
  for(const [options,error] of [
    [{proposals:[]},/No action proposed/],
    [{proposals:[{...args,x:999}]},/validation/],
    [{proposals:[args],drop:true},/unapplied tools/]
  ]){
    const {transport}=service({unitMs:200,name:'robot_move',...options});
    await assert.rejects(proposeAction(request,transport),error);
  }
});

test('a skill session offers only pick and place and refuses unacknowledged responses',async()=>{
  const {createSkills}=await import('../scripts/rua/skills.mjs');
  const {proposeAction}=await import('../scripts/rua/point.mjs');
  const tools=createSkills({}).declarations;
  const request={...input,arm:'skill',taskPrompt:'Pick up the blue parcel and deposit in A.',tools};
  const args={bin:'A'};
  const mock=service({unitMs:200,name:'place',proposals:[args]});
  assert.deepEqual(await proposeAction(request,mock.transport),{name:'place',args,frames:2});
  assert.deepEqual(mock.wire[0].session.tools.map(t=>t.name),['pick','place']);
  assert.doesNotMatch(JSON.stringify(mock.wire),/privileged|robot_move|robot_grip/);
  const lost=service({unitMs:200,name:'pick',proposals:[{x:200,y:500}],drop:true});
  await assert.rejects(proposeAction(request,lost.transport),/unapplied tools/);
});

test('planner proposals expose only the current skill and the authorized bin',async()=>{
  const {skillPlanner}=await import('../scripts/rua/skill-planner.mjs');
  const {createSkills}=await import('../scripts/rua/skills.mjs');
  const {proposeAction}=await import('../scripts/rua/point.mjs');
  const skills={...createSkills({}),invoke:async()=>({observation:{closed:true}})};
  const planner=skillPlanner({skills,color:'blue',bin:'C',moving:false});
  const frame={tip_mm:[0,-50,240],closed:false,opening_mm:50};
  const request=()=>({...input,arm:'planner',...planner.request(frame,[])});
  const ask=(name,args)=>proposeAction(request(),service({unitMs:200,name,proposals:[args]}).transport);
  assert.equal((await ask('observe',{})).name,'observe');
  await assert.rejects(ask('place',{bin:'C'}),/undeclared/);
  await planner.invoke({choice:await ask('pick',{x:500,y:500})});
  frame.closed=true;
  await assert.rejects(ask('pick',{x:500,y:500}),/undeclared/);
  await assert.rejects(ask('place',{bin:'B'}),/validation/);
  assert.deepEqual((await ask('place',{bin:'C'})).args,{bin:'C'});
  assert.deepEqual(skills.declarations[1].parameters.properties.bin.enum,['A','B','C']);
});

test('a deposit session requires its own place proposal and cannot issue another pick',async()=>{
  const {createSkills}=await import('../scripts/rua/skills.mjs');
  const {proposeAction}=await import('../scripts/rua/point.mjs');
  const tools=createSkills({}).declarations.filter(t=>t.name==='place');
  const request={jpeg:input.jpeg,arm:'skill',tools,taskPrompt:'Deposit in A.'};
  const mock=(name,proposals)=>service({unitMs:200,name,proposals});
  const silent=mock('place',[]);
  await assert.rejects(proposeAction(request,silent.transport),/No action proposed/);
  assert.equal(silent.wire.filter(e=>e.image).length,4);
  await assert.rejects(proposeAction(request,mock('pick',[{x:1,y:2}]).transport),/undeclared/);
  const accepted=mock('place',[{bin:'A'}]);
  const action=await proposeAction(request,accepted.transport);
  assert.equal(action.args.bin,'A');
  assert.deepEqual(accepted.wire[0].session.tools.map(t=>t.name),['place']);
});

test('replanning allows abstention alongside order selection without enabling movement',async()=>{
  const {proposeAction}=await import('../scripts/rua/point.mjs');
  const {stopTransfer}=await import('../scripts/rua/skill-planner.mjs');
  const choose={name:'choose_order',parameters:{type:'object',required:['id'],
    properties:{id:{type:'integer',enum:[7,42]}},additionalProperties:false}};
  const request={jpeg:input.jpeg,arm:'orders',tools:[choose,stopTransfer],taskPrompt:'Choose again.'};
  const mock=service({unitMs:200,name:'stop_transfer',proposals:[{}]});
  const result=await proposeAction(request,mock.transport);
  assert.equal(result.name,'stop_transfer');
  assert.deepEqual(mock.wire[0].session.tools.map(t=>t.name),['choose_order','stop_transfer']);
  for(const name of ['pick','place','robot_move','robot_grip']){
    assert.throws(()=>new Realtime({scope:'arm-orders',transport(){},taskPrompt:'Choose again.',
      omni:true,quiet:true,tools:[choose,stopTransfer,{name}]}),/invalid policy/);
  }
});

test('order selection is isolated from camera, speech and write tools',async()=>{
  const {selectOrder}=await import('../scripts/rua/point.mjs');
  const order={id:'R42',red:'A',blue:'B'};
  const mock=service({unitMs:200,name:'select_order',args:order});
  const request={jpeg:input.jpeg,id:order.id,text:'R42 | A | B | - | -',privatePath:'/private/not-sent'};
  assert.deepEqual(await selectOrder(request,mock.transport),order);
  assert.deepEqual(mock.wire[0].session.tools.map(t=>t.name),['select_order']);
  assert.doesNotMatch(JSON.stringify(mock.wire),/not-sent/);
  for(const name of ['robot_point','robot_instruction','robot_move','stage_result','save']){
    assert.throws(()=>new Realtime({scope:'sorting-order',transport(){},taskPrompt:'read',
      quiet:true,omni:true,tools:[{name}]}),/invalid policy/);
  }
  const invalid=service({unitMs:200,name:'select_order',args:{...order,blue:'D'}});
  await assert.rejects(selectOrder(request,invalid.transport),/validation|permission/);
});
function service({args={x:250,y:500},receipts=true,drop=false,name='robot_point',unitMs=1000,proposals}={}){
  const wire=[];
  function transport(){
    const ws=new EventEmitter();
    const emit=(type,data)=>queueMicrotask(()=>ws.emit('message',JSON.stringify({type,...data}),false));
    let packets=0;
    const receiptsDue=[];
    Object.assign(ws,{readyState:1,bufferedAmount:0,terminate(){},close(){ws.emit('close')},
      send(raw){
        const e=JSON.parse(raw);
        wire.push(e);
        if(e.type==='session.update'){
          const granted={native_full_duplex:true,native_unit_ms:unitMs,tool_result_receipts:receipts,
            sampling_parameters:['force_listen_count'],supports_text_injection:true,
            input_image_format:{types:['image/jpeg'],max_bytes:524288,max_frames_per_unit:1,max_stack_frames:1}};
          emit('session.updated',{session:{...e.session,model,sglang:{...e.session.sglang,granted},
            audio:{input:{format:{rate:16000}},output:{format:{rate:24000}}}}});
        }
        if(e.item?.call_id)receiptsDue.push(e.item.call_id);
        if(e.type==='sglang.input_image.append')emit('sglang.input_image.accepted');
        if(e.type==='input_audio_buffer.append'){
          const seq=packets++;
          emit('sglang.input_audio.accepted',{seq,accepted_end_ms:packets*20});
          if(packets%(unitMs/20))return;
          const unit=packets*20/unitMs-1,unit_id='unit_'+unit;
          for(const call_id of drop?[]:receiptsDue.splice(0)){
            const item={call_id,type:'function_call_output',status:'completed'};
            emit('conversation.item.added',{item});
            emit('conversation.item.done',{item,sglang:{unit_id}});
          }
          const proposal=proposals?proposals[unit]:args&&(unit?{x:999,y:999}:args);
          if(proposal)emit('response.function_call_arguments.done',{call_id:unit?'late'+unit:'first',
            name,arguments:JSON.stringify(proposal)});
          emit('sglang.unit.done',{unit_id,sglang:{media_time:{t_start_ms:unit*unitMs,duration_ms:unitMs}}});
        }
        if(e.type==='sglang.input_audio.end')emit('sglang.input_audio.drained',
          {consumed_ms:packets*20,accepted_end_ms:packets*20});
        if(e.type==='session.close')emit('session.closed');
      }});
    emit('session.created',{session:{model}});
    return ws;
  }
  return {wire,transport};
}

test('only the acknowledged point survives drain and the camera has no judge context',async()=>{
  const {locate}=await import('../scripts/rua/point.mjs');
  const {wire,transport}=service();
  assert.deepEqual(await locate(input,transport),{point:{x:250,y:500},frames:2});
  assert.deepEqual(wire[0].session.tools.map(t=>t.name),['robot_point']);
  assert.match(wire[1].item.content[0].text,/blue/);
  assert.doesNotMatch(JSON.stringify(wire),/privileged|robot_move|robot_grip/);
  assert.deepEqual(wire.filter(e=>e.item?.call_id).map(e=>e.item.call_id),['first']);
  assert.deepEqual(wire.filter(e=>e.image).map(e=>e.image),[input.jpeg,input.jpeg]);
});

test('camera refuses unconfirmed, missing, unrelated and ill-typed proposals',async()=>{
  const {locate}=await import('../scripts/rua/point.mjs');
  for(const [options,reason] of [
    [{receipts:false},/receipts required/],[{drop:true},/unapplied tools/],
    [{name:'robot_move'},/undeclared tool/],[{args:null},/No camera point/],
    [{args:{x:1001,y:500}},/validation/],[{args:{x:'250',y:500}},/validation/],
    [{args:{x:250,y:500,z:0}},/validation/]
  ])await assert.rejects(locate(input,service(options).transport),reason);
});

test('scoring requires the requested lift, retention through opening and final settlement',async()=>{
  const {scoreTransfer}=await import('../scripts/rua/transfer.mjs');
  const lift={type:'lift',item:0},release={type:'release',item:0},open={type:'grip',closed:false};
  const game={items:[{color:'blue'},{color:'red'}],events:[lift,open,release],settled:['A','A'],held:null};
  const score=(patch={},color='blue')=>scoreTransfer({...game,...patch},color,{});
  assert.equal(score(),true);
  assert.equal(score({},'red'),false);
  assert.equal(score({events:[open,release]}),false);
  assert.equal(score({events:[lift,release,open]}),false);
  assert.equal(score({held:0}),false);
  assert.equal(score({settled:[null,'A']}),false);
  assert.equal(score({settled:['C','A']}),false);
});

test('short robot units require an explicit grant and keep image and audio clocks aligned',async()=>{
  const {locate}=await import('../scripts/rua/point.mjs');
  const {wire,transport}=service({unitMs:200});
  await locate(input,transport,200);
  assert.equal(wire[0].session.sglang.timebase.native_unit_ms,200);
  assert.deepEqual(wire.filter(e=>e.image).map(e=>e.sglang.t_ms),[0,200]);
  assert.equal(wire.filter(e=>e.audio).length,20);
  await assert.rejects(locate(input,service().transport,200),/incompatible/);
  await assert.rejects(locate(input,service({unitMs:200}).transport),/incompatible/);
  assert.throws(()=>new Realtime({scope:'verified',hz:5,unitMs:200,transport(){},
    tools:[{name:'click'}],taskPrompt:'test',quiet:true,omni:true}),/invalid benchmark session/);
});

test('spoken corrections use the complete PCM once and discard premature or late decisions',async()=>{
  const {listen}=await import('../scripts/rua/listen.mjs');
  const {transport,wire}=service({unitMs:200,name:'robot_instruction',proposals:[
    {intent:'B'},{intent:'C'},{intent:'resume'}
  ]});
  const pcm=Buffer.alloc(7000,17);
  const heard=await listen({...input,pcm,start:performance.now()-1000},transport);
  assert.deepEqual(heard,{intent:'C',early:1,reviews:0,frames:3});
  const audio=Buffer.concat(wire.filter(e=>e.audio).map(e=>Buffer.from(e.audio,'base64')));
  assert.deepEqual(audio,Buffer.concat([pcm,Buffer.alloc(19200-pcm.length)]));
  assert.deepEqual(wire[0].session.tools.map(t=>t.name),['robot_instruction']);
  const replies=wire.filter(e=>e.item?.call_id).map(e=>JSON.parse(e.item.output));
  assert.equal(replies[0].posted,false);
  assert.equal(replies[1].posted,true);
  assert.doesNotMatch(JSON.stringify(wire),/privileged|blue|robot_point/);
});

test('speech review stays bounded and requires valid acknowledged intent',async()=>{
  const {listen}=await import('../scripts/rua/listen.mjs');
  const audio={...input,pcm:Buffer.alloc(6400,7),start:performance.now()-1000};
  for(const [options,error] of [
    [{proposals:[]},/No spoken instruction/],
    [{proposals:[{intent:'C',item:1}]},/validation/],
    [{proposals:[{intent:'cancel'}]},/validation/],
    [{proposals:[{intent:'B'}],drop:true},/unapplied tools/]
  ]){
    const {transport,wire}=service({name:'robot_instruction',unitMs:200,...options});
    await assert.rejects(listen(audio,transport),error);
    assert(wire.filter(e=>e.image).length<=9);
  }
  const {transport}=service({name:'robot_instruction',unitMs:200,proposals:{5:{intent:'pause'}}});
  assert.equal((await listen(audio,transport)).reviews,2);
});

test('a misnamed scope gets one format correction without a second audio playback',async()=>{
  const {listen}=await import('../scripts/rua/listen.mjs');
  const pcm=Buffer.alloc(6400,17);
  const audio={...input,pcm,start:performance.now()-1000,scoped:true};
  const mock=proposals=>service({unitMs:200,name:'robot_instruction',proposals});
  const {transport,wire}=mock([{next:'C'},{intent:'next:C'}]);
  const result=await listen(audio,transport);
  assert.equal(result.intent,'next:C');
  assert.equal(result.formatRepairs,1);
  const replies=wire.filter(e=>e.item?.call_id).map(e=>JSON.parse(e.item.output));
  assert.deepEqual(replies.map(r=>r.posted),[false,true]);
  assert.equal(replies[0].status,'expected_intent_field');
  const samples=Buffer.concat(wire.filter(e=>e.audio).map(e=>Buffer.from(e.audio,'base64')));
  assert.deepEqual(samples,Buffer.concat([pcm,Buffer.alloc(samples.length-pcm.length)]));
  const correction=wire.find(e=>e.item?.role==='system'&&e.item.content[0].text.includes('只纠正格式'));
  assert.doesNotMatch(correction.item.content[0].text,/next|current|[ABC]/);
  for(const [proposals,error] of [
    [[{next:'C'},{intent:'current:C'}],/changed intent/],
    [[{next:'C'},{intent:'next:B'}],/changed intent/],
    [[{next:'C'},{intent:'resume'}],/changed intent/],
    [[{next:'C'},{next:'C'},{intent:'next:C'}],/validation/],
    [[{next:'C'}],/Missing corrected/],
    [[{next:'C',extra:true},{intent:'next:C'}],/validation/],
    [[{next:'D'},{intent:'next:C'}],/validation/]
  ]){
    const client=mock(proposals);
    await assert.rejects(listen(audio,client.transport),error);
    assert(!client.wire.some(e=>e.item?.call_id&&JSON.parse(e.item.output).posted));
  }
  const paused=await listen(audio,mock([{current:'A'},{intent:'unclear'}]).transport);
  assert.equal(paused.intent,'unclear');
});

test('the queue listener sees all allowed order numbers and no actuator tools',async()=>{
  const {listen}=await import('../scripts/rua/listen.mjs');
  const audio={...input,pcm:Buffer.alloc(6400,11),start:performance.now()-1000,orderNumbers:[20,7,41]};
  const mock=proposals=>service({unitMs:200,name:'robot_instruction',proposals});
  const {transport,wire}=mock({1:{order41:'B'},2:{intent:'order41:B'}});
  const result=await listen(audio,transport);
  assert.equal(result.intent,'order41:B');
  assert.equal(result.formatRepairs,1);
  const {tools}=wire[0].session;
  assert.deepEqual(tools.map(t=>t.name),['robot_instruction']);
  const choices=tools[0].parameters.properties.intent.enum;
  assert.equal(choices.length,12);
  for(const id of audio.orderNumbers)for(const bin of 'ABC')assert(choices.includes('order'+id+':'+bin));
  for(const intent of ['order3:B','next:B','order41:D']){
    await assert.rejects(listen(audio,mock({1:{intent}}).transport),/validation/);
  }
  await assert.rejects(listen({...audio,orderNumbers:[1,1]},mock([]).transport),/Invalid order/);
});

test('a premature numbered order never authorizes motion without a fresh post-speech call',async()=>{
  const {listen}=await import('../scripts/rua/listen.mjs');
  const audio={...input,pcm:Buffer.alloc(12800,7),start:performance.now()-1000,orderNumbers:[1,2,3]};
  const premature={intent:'order2:B'};
  const serviceFor=proposals=>service({unitMs:200,name:'robot_instruction',proposals});
  const silent=serviceFor({1:premature});
  await assert.rejects(listen(audio,silent.transport),/No spoken instruction/);
  assert.equal(silent.wire.filter(e=>e.image).length,14);
  const marker=silent.wire.findIndex(e=>e.item?.content?.[0]?.text?.startsWith('【语音结束】'));
  assert(marker>silent.wire.findIndex(e=>e.item?.call_id));
  assert(!silent.wire.some(e=>e.item?.call_id&&JSON.parse(e.item.output).posted));
  const fresh=serviceFor({0:premature,10:{intent:'order3:B'}});
  const answer=await listen(audio,fresh.transport);
  assert.deepEqual([answer.early,answer.reviews,answer.intent],[1,3,'order3:B']);
  assert.deepEqual(fresh.wire.filter(e=>e.item?.call_id).map(e=>JSON.parse(e.item.output).posted),[false,true]);
});

test('an empty queue place session permits one new proposal, with no retry for an uncertain receipt',async()=>{
  const {requestQueuePlace}=await import('../scripts/rua/pair.mjs');
  const row={};
  let attempts=0;
  const result=await requestQueuePlace(async()=>{
    if(++attempts===1)throw Error('No action proposed');
    return {name:'place',args:{bin:'C'},jpeg:'fresh'};
  },41,row);
  assert.equal(result.jpeg,'fresh');
  assert.deepEqual(row.emptyPlaceSessions,[41]);
  for(const error of ['No action proposed','unapplied tools','Tool validation or permission failed','Superseded']){
    let count=0;
    await assert.rejects(requestQueuePlace(async()=>{count++;throw Error(error)},7,{}),{message:error});
    assert.equal(count,error==='No action proposed'?2:1);
  }
});
