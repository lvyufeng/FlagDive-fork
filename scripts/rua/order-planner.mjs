// Real-time E4 pilot. The host binds IDs to parcels in arrival order. The
// model selects a ready order after each verified transfer and optionally
// after a pre-motion localization miss. It never chooses the bin.
import {TaskState} from '../../FlagDive/solo/task-state.cjs';
import {model} from '../../FlagDive/solo/realtime.cjs';
import {createRobot,maxFrameAgeMs} from '../../FlagDive/plugins/robot/index.mjs';
import {createSkills,bins} from './skills.mjs';
import {checkGripPoint,checkLiftedGrip,plausibleGap,skillPlanner,stopTransfer} from './skill-planner.mjs';
import {visualAim} from './tracking.mjs';
import {gripViewLimitX,PickTargetError} from './camera.mjs';
import {orderRounds} from './order-rounds.mjs';

const validBin=bin=>typeof bin==='string'&&Object.hasOwn(bins,bin);
export function manifest(orders){
  if(!Array.isArray(orders)||!orders.length||orders.length>3)throw Error('Expected 1–3 E4 orders');
  const ids=new Set(),colors=new Set();
  return Array.from(orders,(o,item)=>{
    if(!Number.isSafeInteger(o?.id)||o.id<1||ids.has(o.id)||!validBin(o.bin)||
        !['red','blue'].includes(o.color)||Object.keys(o).length!==3)throw Error('Invalid order');
    if(item<2&&colors.has(o.color))throw Error('Ambiguous first arrivals');
    ids.add(o.id);
    colors.add(o.color);
    return {id:o.id,color:o.color,bin:o.bin,item};
  });
}

export function spokenRedirect(intent,pending,revision){
  const match=typeof intent==='string'&&/^order([1-9]\d*):([ABC])$/.exec(intent);
  if(!match||!pending.some(o=>o.id===Number(match[1])))throw Error('No authorized spoken redirect');
  return {id:Number(match[1]),bin:match[2],revision};
}

function selection(ready,done,misses){
  const tool={name:'choose_order',description:'Select one visible pending order by ID.',
    parameters:{type:'object',properties:{id:{type:'integer',enum:ready.map(o=>o.id)}},
      required:['id'],additionalProperties:false}};
  const instructions=misses.length&&ready.length===1?[
    'One pending order still has color evidence on the moving belt. Check the fresh image.',
    'If its parcel is visible on the belt, call choose_order with its ID. Ignore parcels in bins.',
    'Call stop_transfer if the parcel is missing or uncertain.'
  ]:misses.length?[
    'Choose the rightmost visible pending parcel on the belt. It will exit first.',
    'The belt moves right by about a quarter image width during one delivery.',
    'Pick localization failed before motion for these order IDs in sequence: '+misses.join(', ')+'.',
    'Use this new image. Retry the same order if it is still visible and furthest right. Otherwise choose another visible order.',
    'Ignore the bins at the bottom. Call choose_order once. If no pending parcel is clear, call stop_transfer instead.'
  ]:['Choose the next order to pick. The belt moves right. Prioritize the parcel furthest right on the belt.',
    'Ignore the bins at the bottom. Only choose a pending order. Call choose_order once.'];
  return {arm:'orders',tools:misses.length?[tool,stopTransfer]:[tool],taskPrompt:[
    ...instructions,
    'Pending orders: '+ready.map(o=>o.id+' = '+o.color).join(', ')+'.',
    'Already delivered: '+(done.map(o=>o.id).join(', ')||'none')+'.'
  ].join('\n')};
}

// Capture, render and check the *current* grip twice. A place proposal
// based on an old crop cannot confer freshness on the next motor command.
async function inspect({capture,clock,gripView,color,now},previous){
  const view=await clock.during(async()=>{
    const frame=capture();
    checkLiftedGrip(frame);
    if(previous&&(!(frame.frame>previous.frame&&frame.captured_ms>previous.captured_ms)||
        Math.abs(previous.opening_mm-frame.opening_mm)>4||
        previous.tip_mm.some((v,i)=>Math.abs(v-frame.tip_mm[i])>5)))throw Error('Grip changed during decision');
    const {jpeg,point}=await gripView(frame,color);
    checkGripPoint(point);
    return {jpeg,point,frame};
  });
  const age=now()-view.frame.captured_ms;
  if(!Number.isFinite(age)||age<0||age>maxFrameAgeMs)throw Error('Stale grip evidence');
  return view;
}

export async function runOrders({orders,driver,tick,clock,camera,center,gripView,propose,
  verify,onLift,signal,row,replan=false,visible,recoveryRounds=0,authorizeRecovery,readback,appendAfterFirst}){
  if(typeof verify!=='function')throw Error('Missing placement verifier');
  const pending=manifest(orders);
  if(appendAfterFirst&&pending.length!==2)throw Error('Append requires two initial orders');
  const initialOrders=structuredClone(orders);
  const task=new TaskState({plan:pending.map(()=>({kind:'fulfill_order'}))});
  const now=driver.now;
  const skills=createSkills({moving:true,now,tick});
  // A deferred order keeps its own observation budget across turns.
  const makePolicy=({color,bin})=>skillPlanner({skills,color,bin,moving:true,front:true,live:true});
  const policies=new Map(pending.map(o=>[o.id,makePolicy(o)]));
  const done=[],turns=row.turns=[];
  let revision=0,serial=0,active,pose;
  const guard=()=>{signal?.throwIfAborted()};
  const rounds=orderRounds({task,clock,guard,done,pending,row,recoveryRounds,authorizeRecovery,
    readback,onVerified:appendAfterFirst,replan,visible});
  const robot=createRobot({driver,guard});
  const cancel=()=>{task.cancel();driver.hold()};
  const id=()=>String(++serial);
  async function decide(request){
    guard();
    const result=await propose(request);
    guard();
    if(!request.tools.some(t=>t.name===result?.name))throw Error('Unexpected proposal');
    return result;
  }
  async function execute(_step,{capture:read,dispatch:submit}){
    const {round,previous}=rounds.begin();
    const dispatch=command=>{
      rounds.submitted();
      return submit(command);
    };
    const turn={revision,round,generation:task.generation,choices:[],tracks:[]};
    turns.push(turn);
    let latest=previous;
    function capture(){
      latest=read();
      return latest;
    }
    function decisionFrame(){
      const previous=latest;
      const frame=capture();
      if(frame.closed)throw Error('Unexpected gripper state');
      if(previous&&!(frame.frame>previous.frame&&frame.captured_ms>previous.captured_ms))
        throw Error('Missing fresh replanning frame');
      return frame;
    }
    async function checkBelt(jpeg,color,track){
      if(!visible)return true;
      guard();
      const present=await visible(jpeg,color);
      guard();
      if(typeof present!=='boolean')throw Error('Invalid belt visibility');
      if(!present&&track)track.insufficientColor=true;
      return present;
    }
    // The fixture withholds the third parcel until both initial ones clear.
    // Present by ID, independent of physical arrival order.
    const ready=pending.filter(o=>o.item<2||done.length>=2).sort((a,b)=>a.id-b.id);
    turn.eligible=ready.map(o=>o.id);
    const send=(x,y,z)=>dispatch({id:id(),name:'robot_move',args:{x,y,z},frame:capture().frame});
    if(done.length){
      // Before returning to the belt, confirm the other initial color is
      // still visible. Never use this distant view to authorize a pick.
      if(visible&&ready.length===1&&ready[0].item<2){
        const remaining=ready[0];
        const present=await clock.during(async()=>{
          const frame=decisionFrame();
          turn.recheck={orderId:remaining.id,frame:frame.frame,ms:frame.captured_ms};
          return checkBelt(await camera(),remaining.color,turn.recheck);
        });
        if(!present)rounds.waitForTarget('Remaining target not visible',latest,[remaining.id]);
      }
      const [x,y]=capture().tip_mm.map(Math.round);
      await send(x,y,240);
      await send(-150,20,300);
    }
    const misses=[];
    if(replan)turn.selections=[];
    async function choose(){
      const offered=[];
      const selected=await clock.during(async()=>{
        const frame=replan?decisionFrame():null;
        const jpeg=await camera();
        // A miss only reopens selection. Recheck every eligible color on
        // this image, including the one that was previously occluded.
        for(const order of ready){
          if((!misses.length&&!previous)||await checkBelt(jpeg,order.color))offered.push(order);
        }
        const entry={offered:offered.map(o=>o.id)};
        if(frame)turn.selections.push(Object.assign(entry,{frame:frame.frame,ms:frame.captured_ms}));
        if(!offered.length)rounds.waitForTarget('No visible pending target',frame,turn.eligible);
        const choice=await decide({...selection(offered,done,misses),jpeg});
        Object.assign(entry,{name:choice.name,id:choice.args?.id});
        return choice;
      });
      if(selected.name==='stop_transfer')throw Error('Replanning stopped');
      const next=offered.find(o=>o.id===selected.args?.id);
      if(!next||Object.keys(selected.args).length!==1)throw Error('Order unavailable');
      active=next;
      turn.id=active.id;
    }
    await choose();
    const common={capture,dispatch,model,deadline:guard};
    async function reconsider(orderId){
      if(!replan||ready.length<2)return;
      misses.push(orderId);
      await choose();
    }
    // The model chooses the pick. Only the tracker can issue a staging
    // move, and only after reacquiring the target on another RGB frame.
    for(;;){
      const {id:orderId,color}=active;
      const policy=policies.get(orderId);
      const track={orderId};
      turn.tracks.push(track);
      const initial=await clock.during(async()=>{
        const frame=replan||visible?decisionFrame():capture();
        track.frame=frame.frame;
        track.ms=frame.captured_ms;
        const jpeg=await camera();
        if(!await checkBelt(jpeg,color,track))return null;
        const choice=await decide({...policy.request(frame,turn.choices),arm:'planner',jpeg});
        turn.choices.push(choice);
        return {frame,jpeg,choice};
      });
      if(!initial){
        rounds.miss(orderId,'insufficient color',latest);
        policy.missingTarget();
        await reconsider(orderId);
        continue;
      }
      const {frame,jpeg,choice}=initial;
      const receipt=await policy.invoke({...common,step:{kind:'pick'},frame,jpeg,choice,id:id(),
        track:point=>visualAim({clock,color,row:track,camera,reacquire:true,gripLimitX:gripViewLimitX,
          initial:{frame,jpeg,prediction:{point,frames:choice.frames}},
          async predict({jpeg}){
            if(!await checkBelt(jpeg,color,track))throw new PickTargetError('Insufficient target color on belt');
            // visualAim has already captured the replacement arm frame.
            const fresh=await decide({...policy.request(latest,turn.choices),arm:'planner',jpeg});
            track.replacement=fresh.args;
            return {point:fresh.args,frames:fresh.frames};
          },
          async center(image,anchor){
            try{return await center(image,anchor,false,color)}
            catch(error){
              if(track.views.length||!(error instanceof PickTargetError))throw error;
              track.wide=true;
              return center(image,anchor,true,color);
            }
          }})});
      if(receipt!==null)break;
      rounds.miss(orderId,'localization rejected',latest);
      // Only a bounded, pre-dispatch rejection can return null. Never
      // catch errors from a move, a grip check or an unknown receipt here.
      await reconsider(orderId);
    }
    const {color}=active;
    const policy=policies.get(active.id);
    checkLiftedGrip(capture());
    // Trusted input at the post-lift boundary, before requesting a place.
    // Revision changes cannot retarget a previously confirmed order.
    if(onLift){
      const change=await clock.during(()=>onLift({id:active.id,revision,
        pending:pending.map(({id,color,bin})=>({id,color,bin}))}));
      guard();
      if(change!=null){
        const target=pending.find(o=>o.id===change.id);
        if(!target||change.revision!==revision||!validBin(change.bin))throw Error('Invalid order revision');
        target.bin=change.bin;
        turn.redirect={id:target.id,bin:target.bin,revision:++revision};
      }
    }
    const {bin}=active;
    const count=done.filter(o=>o.bin===bin).length;
    // The third 50 mm parcel must not land between two centers 70 mm apart.
    pose=[bins[bin]+[-35,35,0][count],count===2?-300:-360,80];
    turn.bin=bin;
    const sensor={capture,clock,gripView,color,now};
    const before=await inspect(sensor);
    const choice=await clock.during(()=>decide({...policy.request(before.frame,turn.choices,false,bin),
      arm:'planner',jpeg:before.jpeg}));
    turn.choices.push(choice);
    if(choice.name!=='place'||choice.args?.bin!==bin)throw Error('Placement withheld');
    const after=await inspect(sensor,before.frame);
    turn.grip=[before,after].map(v=>({frame:v.frame.frame,ms:v.frame.captured_ms,gap:v.frame.opening_mm,point:v.point}));
    await policy.invoke({...common,id:id(),choice,step:{kind:'deposit',bin},frame:after.frame,
      async deposit(_step,{move,send,frame}){
        const [x,y,z]=pose;
        await move(x,y,240,frame);
        await move(x,y,z);
        await send('robot_grip',{closed:false});
      }});
    const until=now()+500;
    while(now()<until){guard();await tick()}
    return {...active,revision};
  }
  try{
    guard();
    signal?.addEventListener('abort',cancel,{once:true});
    while(pending.length){
      active=pose=null;
      let result;
      try{
        result=await robot.run({task,generation:task.generation,index:done.length,model,execute,
          allowRelease:(_,live)=>!!pose&&plausibleGap(live)&&pose.every((v,i)=>Math.abs(v-live.tip_mm[i])<4),
          verify:(_,receipt)=>verify(structuredClone(receipt),structuredClone(done))});
      }catch(error){
        await rounds.resume(error,revision);
        continue;
      }
      done.push(result);
      pending.splice(pending.indexOf(active),1);
      rounds.confirmed();
      const extra=await rounds.append(revision,order=>manifest([...initialOrders,order]).at(-1));
      if(extra){
        pending.push(extra);
        policies.set(extra.id,makePolicy(extra));
        revision++;
      }
    }
    return done;
  }finally{
    signal?.removeEventListener('abort',cancel);
    Object.assign(row,{status:task.snapshot().status,verified:structuredClone(done),revision,
      pending:structuredClone(pending),failures:rounds.memory()});
  }
}
