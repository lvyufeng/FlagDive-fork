import {createHash} from 'node:crypto';
import {project} from './camera.mjs';
import {runPick,prepare} from './transfer.mjs';

const speed=.03; // nominal mm/ms, fixed before the trial
const contactMs=1700;
const trackLifetimeMs=3000;
export function advance(point,age,rate=speed){
  if(!Number.isFinite(age)||age<0||age>trackLifetimeMs)throw Error('Track expired');
  const {x,y}=project(point);
  return {x:Math.round(x+rate*age),y};
}

export function checkTrack(expected,point){
  const observed=project(point);
  if(Math.hypot(observed.x-expected.x,observed.y-expected.y)>25)throw Error('Track discontinuity');
}

// Only the initial fix may be replaced. Both later RGB checks remain
// mandatory, and there is no recovery loop around motion or dispatch.
export function visualAim({clock,camera,predict,center,color,row,initial,rate=speed,reacquire=false,
  gripLimitX=Infinity}){
  return async({capture,move,now})=>{
    const origin=initial?.frame.captured_ms??now();
    async function observe(prior,replacing){
      return clock.during(async()=>{
        const supplied=prior||replacing?null:initial;
        const frame=supplied?.frame??capture();
        if(replacing&&!(frame.frame>replacing.frame&&frame.captured_ms>replacing.captured_ms))
          throw Error('Missing fresh target frame');
        const time=frame.captured_ms-origin;
        const jpeg=supplied?.jpeg??await camera();
        let point;
        if(!prior){
          row.image=createHash('sha256').update(jpeg,'base64').digest('hex');
          const prediction=supplied?.prediction??await predict({jpeg,color});
          row.raw=prediction.point;
          row.frames=prediction.frames;
          row.model_ms=now()-frame.captured_ms;
          if(reacquire&&row.model_ms>trackLifetimeMs)return {frame,time};
          point=await center(jpeg,row.raw);
        }else{
          const expected=advance(prior.point,time-prior.time,rate);
          const anchor={x:Math.round(500+expected.x/1.28),y:Math.round(500-(expected.y+50)/.64)};
          point=await center(jpeg,anchor);
          checkTrack(expected,point);
        }
        return {frame,point,time};
      });
    }
    function record(observation){
      const {frame,point,time}=observation;
      const age=now()-frame.captured_ms;
      if(!point)throw Error('Track expired');
      const current=advance(point,age,rate);
      row.views.push({time,age,point});
      return current;
    }
    row.views=[];
    let first=await observe();
    const age=now()-first.frame.captured_ms;
    const replacing=reacquire&&Number.isFinite(age)&&age>trackLifetimeMs;
    if(replacing){
      row.expired={age,time:first.time,frame:first.frame.frame,image:row.image,raw:row.raw,model_ms:row.model_ms};
      first=await observe(null,first.frame);
    }
    record(first);
    if(replacing)row.reacquired_frame=first.frame.frame;
    const second=await observe(first);
    const staged=record(second);
    if(Math.abs(staged.x)>500||Math.abs(staged.y+50)>55)throw Error('Point outside staging area');
    // The belt only moves right in E4. Even zero staging latency must
    // leave enough space for the approach and a complete front crop.
    const lead=Math.round(rate*contactMs);
    if(staged.x+lead>gripLimitX)throw Error('Intercept outside grip view');
    // Leave the parcel visible from above until the last RGB observation.
    await move(staged.x,20,240,second.frame);
    const final=await observe(second);
    const current=record(final);
    const x=current.x+lead;
    if(Math.abs(x)>gripLimitX)throw Error('Intercept outside grip view');
    return {frame:final.frame,x,y:current.y};
  };
}

// Counterfactuals only. Reconstruct the same staging motion and command
// times. An old image is never admitted to the live action path.
export async function compare(create,{seed,ticks,color,views,clearView},mode){
  const game=await create({level:1,seed});
  const result={};
  try{
    prepare(game,ticks,true,clearView);
    await runPick({game,color,row:result,aim:async({capture,move,now,waitUntil})=>{
      const [first,second,last]=views;
      const origin=now();
      await waitUntil(origin+second.time+second.age);
      await move(advance(second.point,second.age).x,20,240,capture());
      await waitUntil(origin+last.time+last.age);
      if(now()!==origin+last.time+last.age)throw Error('Replay clock mismatch');
      let target;
      if(mode==='direct')target=project(first.point);
      else if(mode==='predict')target=advance(first.point,now()-origin-first.time);
      else if(mode==='refresh')target=advance(last.point,last.age);
      else throw Error('Unknown replay mode');
      return {frame:capture(),x:target.x+Math.round(speed*contactMs),y:target.y};
    }});
    return 'delivered';
  }catch(e){
    if(e.message==='Effect not verified')return 'miss';
    if(e.message==='Robot action timed out')return 'timeout';
    if(e.message==='Track expired')return 'expired';
    throw e;
  }finally{game.dispose()}
}
