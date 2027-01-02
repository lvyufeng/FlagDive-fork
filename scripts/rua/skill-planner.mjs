// One-step replanning for E4. The model sees observations
// and proposal outcomes, never task internals or the evaluator's verdict.
import {isDeepStrictEqual} from 'node:util';
import {PickTargetError} from './camera.mjs';

const observe={name:'observe',description:'Request a fresh image without moving.',
  parameters:{type:'object',properties:{},required:[],additionalProperties:false}};
export const stopTransfer={name:'stop_transfer',description:'Abort if the requested parcel is missing or uncertain. No motion.',
  parameters:{type:'object',properties:{},required:[],additionalProperties:false}};
const refreshLimit=2;

// Conservative veto for the nominal 50 mm E4 parcel, not proof of retention.
export function plausibleGap(frame){
  return frame.closed&&Number.isFinite(frame.opening_mm)&&frame.opening_mm>=25&&frame.opening_mm<=75;
}

export function checkLiftedGrip(frame){
  if(!plausibleGap(frame)||!(frame.tip_mm[2]>=220&&frame.tip_mm[2]<=260))
    throw Error('Unconfirmed lifted grip');
}

export function checkGripPoint(point){
  if(!Number.isInteger(point?.x)||!Number.isInteger(point?.y)||
      Math.hypot(point.x-500,point.y-500)>65)
    throw Error('Parcel outside gripper center');
}

export function skillPlanner({skills,color,bin:destination,moving,front=false,live=false}){
  let refreshes=0,picked=false,rejected=false,gripRetried=false;
  function request(frame,steps,cropped=false,bin=destination){
    if(frame.closed!==picked)throw Error('Unexpected gripper state');
    const next=picked?'place':'pick';
    const tools=structuredClone(skills.declarations.filter(t=>t.name===next));
    if(!picked&&live)return {tools,taskPrompt:[
      'Pick the '+color+' parcel on the moving horizontal conveyor belt. Ignore parcels already in bins.',
      'Gripper open. Call pick once at the parcel center in the current image.',
      'Coordinates range from (0,0) top left to (1000,1000) bottom right. The belt runs near y=500. Do not narrate.'
    ].join(' ')};
    if(picked)tools[0].parameters.properties.bin.enum=[bin];
    if(picked&&front){
      checkLiftedGrip(frame);
      return {tools:[...tools,stopTransfer],taskPrompt:[
        'Your task is to deliver the '+color+' parcel to bin '+bin+'. The pick command ended.',
        'Front camera, close up. Look between the two vertical gray fingers. A local color check found a centered '+color+' patch.',
        'The gripper is at height '+Math.round(frame.tip_mm[2])+' mm, gap '+Math.round(frame.opening_mm)+' mm.',
        'Choose exactly ONE tool. Call place with bin '+bin+' if the image shows the requested parcel between the fingers.',
        'Call stop_transfer for an empty grasp, wrong color or uncertainty.'
      ].join('\n')};
    }
    const unchanged=steps.at(-1)?.name==='observe';
    if(refreshes<refreshLimit&&!unchanged)tools.push(observe);
    // Once a pick is acknowledged, rejected coordinates from earlier frames
    // no longer describe the pending decision. Keep the full trace in steps.
    const relevant=picked?steps.slice(steps.findLastIndex(s=>s.applied)):steps;
    const history=relevant.map(s=>s.name+' '+JSON.stringify(s.refined??s.beltPoint??s.args)+
      (s.beltPoint&&!s.refined?' (crop)':'')+' — '+s.outcome).join('\n');
    const taskPrompt=[
      'Pick up the '+color+' parcel, lift it clear and deposit it in bin '+bin+'. Choose exactly ONE next tool call.',
      cropped?'This is a fresh crop of the conveyor. Use coordinates 0..1000 relative to this cropped image. Ignore previous full-view coordinates.':
        'Top view spans X -640 to 640 mm left to right, Y 270 to -370 mm top to bottom. Image coordinates run from (0,0) to (1000,1000).',
      'Belt Y=-50, grasp height Z=122, travel height Z=240.',
      'The belt '+(moving?'moves right 30 mm/s':'is stopped')+'. Physics pauses during inference.',
      'Current tip XYZ mm '+JSON.stringify(frame.tip_mm.map(Math.round))+'. Gripper '+(frame.closed?'CLOSED':'OPEN')+', gap '+Math.round(frame.opening_mm)+' mm.',
      picked?'Check the lifted parcel in the image. If held, call place with bin '+bin+'. Closure alone does not prove a grasp.':
        'Call pick at the center of the requested parcel. Avoid rejected points.',
      unchanged?'The simulation is paused. If still uncertain, do not move.':
        'Use observe only for visual ambiguity. An unchanged scene gives the same image. Remaining extra observations: '+(refreshLimit-refreshes)+'.',
      history||'No previous actions.'
    ].join('\n');
    return {tools,taskPrompt};
  }
  function reserveRefresh(){
    if(refreshes>=refreshLimit)throw Error('Observation budget exhausted');
    refreshes++;
  }
  function retryGripView(error){
    if(!front||!picked||gripRetried||!(error instanceof PickTargetError))throw error;
    reserveRefresh();
    gripRetried=true;
  }
  function refresh(choice,reason){
    choice.outcome=reason;
    reserveRefresh();
    return null;
  }
  async function invoke(input){
    const {choice}=input;
    if(picked&&front&&choice.name==='stop_transfer')throw Error('Placement withheld');
    if(picked&&front&&choice.name!=='place')throw Error('Expected place or stop_transfer');
    if(choice.name==='observe'){
      if(!isDeepStrictEqual(choice.args,{}))throw Error('Invalid observation request');
      return refresh(choice,'observed without motion');
    }
    if(choice.name!==(picked?'place':'pick'))throw Error('Skill unavailable in current state');
    try{
      const receipt=await skills.invoke(input);
      if(receipt?.observation?.closed!==(choice.name==='pick'))throw Error('Unconfirmed skill receipt');
      choice.outcome='command acknowledged';
      if(choice.name==='pick')picked=true;
      return receipt;
    }catch(error){
      // send() records the attempt BEFORE dispatch. Even a missing receipt
      // must terminate the trial once any command could have been sent.
      if(choice.name!=='pick'||choice.motion?.length!==0||!(error instanceof PickTargetError))throw error;
      rejected=true;
      return refresh(choice,'rejected before motion: '+error.message);
    }
  }
  function missingTarget(){
    if(!live||picked)throw Error('Unexpected target check');
    reserveRefresh();
  }
  return {request,invoke,retryGripView,missingTarget,get needsBelt(){return rejected&&!picked}};
}
