// Host-only recovery for one running E4 world. A new round may reconsider
// visibility, never the effects of a command with a missing receipt.
export function orderRounds({task,clock,guard,done,pending,row,recoveryRounds,
  authorizeRecovery,readback,onVerified,replan,visible}){
  if(!Number.isInteger(recoveryRounds)||recoveryRounds<0||recoveryRounds>3)
    throw Error('Invalid recovery limit');
  if(recoveryRounds&&(!replan||typeof visible!=='function'||typeof authorizeRecovery!=='function'))
    throw Error('Recovery requires a visibility check, replanning and authorization');
  if((recoveryRounds||onVerified)&&typeof readback!=='function')throw Error('Missing order readback');
  let blocked,attempted,previous,round=0;
  const taskId=task.snapshot().task_id;
  const failures=new Map();
  const events=row.queueEvents=[];
  const memory=()=>Array.from(failures,([id,history])=>({id,history:structuredClone(history)}));
  function miss(id,reason,frame){
    if(!failures.has(id))failures.set(id,[]);
    failures.get(id).push({round,frame:frame.frame,ms:frame.captured_ms,reason});
  }
  function begin(){
    blocked=null;
    attempted=false;
    return {round,previous};
  }
  function waitForTarget(reason,frame,ids){
    if(!attempted){
      blocked=new Error(reason);
      previous={frame:frame.frame,captured_ms:frame.captured_ms};
      for(const id of ids)miss(id,'not visible',frame);
      throw blocked;
    }
    throw Error(reason);
  }
  async function reconcile(kind,revision,authorize){
    guard();
    const generation=task.generation;
    const request={taskId,kind,generation,revision,round,verified:structuredClone(done),
      pending:structuredClone(pending),failures:memory()};
    const grant=await clock.during(()=>authorize(request));
    guard();
    if(grant?.authorized!==true||grant.taskId!==taskId||grant.kind!==kind||
       grant.generation!==generation||grant.revision!==revision)
      throw Error('Missing or stale queue authorization');
    // True means the entire verified prefix still holds, the arm is empty,
    // and there have been no additional effects.
    if(await clock.during(()=>readback(structuredClone(done)))!==true)
      throw Error('Queue readback failed');
    guard();
    await task.control({kind,generation,authorized:true,
      steps:kind==='append'?[{kind:'fulfill_order'}]:undefined,
      readback:(_step,{state,index})=>{
        if(state==='confirmed'&&index<done.length)return 'confirmed';
        if(kind==='resume'&&index===done.length&&state==='unknown'&&blocked&&!attempted)return 'absent';
        return 'unknown';
      }});
    guard();
    events.push({kind,generation,revision,round,verified:done.map(o=>o.id)});
  }
  async function resume(error,revision){
    if(!blocked||error!==blocked||attempted||round>=recoveryRounds)throw error;
    await reconcile('resume',revision,authorizeRecovery);
    round++;
  }
  async function append(revision,validate){
    if(!onVerified||done.length!==1||pending.length!==1)return;
    task.pause();
    let extra;
    await reconcile('append',revision,async request=>{
      const grant=await onVerified(request);
      extra=validate(grant?.order);
      return grant;
    });
    events.at(-1).order=structuredClone(extra);
    return extra;
  }
  return {begin,miss,waitForTarget,resume,append,memory,
    submitted(){attempted=true},
    confirmed(){previous=undefined}};
}
