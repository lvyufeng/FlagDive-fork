// Opt-in real-time E4 runner. Only RGB images and measured arm state cross
// the proposal boundary. Simulator events belong to the independent judge.
import {parseArgs} from 'node:util';
import {readFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {wavPCM} from '../../FlagDive/solo/presentation.cjs';
import {listen} from './listen.mjs';
import {loadE4,e4Driver} from './e4.mjs';
import {openCamera,center,beltVisible,PickTargetError} from './camera.mjs';
import {visibilityTrial} from './visibility.mjs';
import {realClock} from './clock.mjs';
import {prepare} from './transfer.mjs';
import {localService,proposeAction} from './point.mjs';
import {manifest,runOrders,spokenRedirect} from './order-planner.mjs';
import {queueColors,scenes} from './redirects.mjs';

const {values}=parseArgs({options:{
  root:{type:'string',default:'experiments/runs/goal1/MiniSkydive'},
  python:{type:'string',default:'python3'},port:{type:'string',default:'51281'},
  seed:{type:'string',default:'17'},orders:{type:'string'},redirect:{type:'string'},
  'delay-ms':{type:'string',default:'0'},unconfirmed:{type:'boolean'},voice:{type:'string'},
  replan:{type:'boolean'},'miss-first':{type:'boolean'},
  'check-belt':{type:'boolean'},fault:{type:'string'},
  'recovery-rounds':{type:'string',default:'0'},'append-order':{type:'string'}
}});
const seed=Number(values.seed),delay=Number(values['delay-ms']);
const fault=values.fault;
if(fault!==undefined&&(!['occlusion','removal','blackout'].includes(fault)||values['miss-first']))
  throw Error('Choose occlusion, removal or blackout without --miss-first');
const recoveryRounds=Number(values['recovery-rounds']);
if(!/^[0-3]$/.test(values['recovery-rounds'])||
    (recoveryRounds&&(!values.replan||!values['check-belt'])))
  throw Error('Use 0–3 recovery rounds with --replan --check-belt');
const append=values['append-order']!==undefined;
if(append&&fault)throw Error('Two-order visibility trials cannot append orders');
const extra=append?JSON.parse(values['append-order']):null;
const scene=scenes.find(s=>s[0]===seed);
// Start shortly after the second arrival so deferral can be feasible.
const ticks=scene&&(fault?1650:scene[1]);
if(!ticks||!Number.isInteger(delay)||delay<0||delay>5000||
   !/^\d{1,5}$/.test(values.port)||+values.port<1||+values.port>65535)throw Error('Invalid E4 settings');
const colors=queueColors(seed);
const orders=values.orders===undefined?
  colors.slice(0,fault||append?2:colors.length).map((color,i)=>({id:i+1,color,bin:['A','A','C'][i]})):JSON.parse(values.orders);
if(manifest(orders).some(o=>colors[o.item]!==o.color))throw Error('Manifest does not match arrival colors');
if(fault&&orders.length!==2)throw Error('Visibility trials require two orders');
if(append&&(orders.length!==2||manifest([...orders,extra])[2].color!==colors[2]))
  throw Error('Expected a matching third arrival after two orders');
const redirect=values.redirect?.match(/^(\d+):([ABC])$/);
if(values.redirect!==undefined&&(!redirect||!orders.some(o=>o.id===+redirect[1])))
  throw Error('Invalid redirect');
if(values.voice!==undefined&&(!values.voice||redirect))throw Error('Choose a single correction source');
const pcm=values.voice?wavPCM(await readFile(values.voice)):null;
if(pcm&&(!pcm.length||pcm.length>32000*8))throw Error('Expected up to eight seconds of speech');
const transport=localService(+values.port);
const create=await loadE4(values.root);
const game=await create({level:1,seed});
const row={seed,ticks,orders,delay,unconfirmed:!!values.unconfirmed,calls:0,ok:false};
row.replan=!!values.replan;
row.missFirst=!!values['miss-first'];
row.checkBelt=!!values['check-belt'];
row.recoveryRounds=recoveryRounds;
row.expected=orders.length+Number(append);
let camera,clock;
try{
  prepare(game,ticks,true,true);
  game.cfg={...game.cfg,interval:60};
  const trial=fault?visibilityTrial(game,fault,row):null;
  camera=await openCamera(values.python,create.cameraInput(game));
  const overhead=()=>camera.capture(game.data.qpos,{occluded:trial?.occluded()});
  clock=realClock(game);
  const driver=e4Driver(game,undefined,clock);
  let delayed=false,redirected=false;
  function readback(all){
    const events=game.events.filter(e=>['lift','release'].includes(e.type)||e.type==='grip'&&!e.closed);
    return !game.report&&!game.closed&&game.held===null&&events.length===all.length*3&&
      all.every(({item,color,bin},i)=>{
        const [lift,open,release]=events.slice(i*3,i*3+3);
        return lift.type==='lift'&&lift.item===item&&open.type==='grip'&&
          release.type==='release'&&release.item===item&&game.items[item].color===color&&game.settled[item]===bin;
      });
  }
  await runOrders({orders,driver,clock,row,replan:row.replan,recoveryRounds,readback,
    // The CLI grants only the requested number of simulation-only rounds.
    async authorizeRecovery({taskId,kind,generation,revision,round}){
      await sleep(1100);
      return {taskId,kind,generation,revision,authorized:round<recoveryRounds};
    },
    appendAfterFirst:append?({taskId,kind,generation,revision})=>
      ({taskId,kind,generation,revision,authorized:true,order:extra}):undefined,
    async tick(){
      await clock.beforeTick();
      if(game.report)throw Error('Simulation ended');
      game.tick();
    },
    camera:overhead,
    visible:row.checkBelt?(jpeg,color)=>beltVisible(values.python,jpeg,color):undefined,
    async center(jpeg,anchor,wide,color){
      // Simulate a missing target on both crops of the first fix only.
      if(row.missFirst&&!row.injectedMiss){
        if(wide)row.injectedMiss=true;
        throw new PickTargetError('No isolated parcel near point');
      }
      return center(values.python,jpeg,anchor,wide,color);
    },
    async gripView(frame,color){
      const jpeg=await camera.gripView(game.data.qpos,frame.tip_mm);
      const point=await center(values.python,jpeg,{x:500,y:500},false,color);
      return {jpeg,point};
    },
    async propose(input){
      row.calls++;
      const result=await proposeAction(input,transport);
      if(result.name==='choose_order')trial?.afterSelection();
      if(delay&&!delayed&&result.name==='pick'){
        delayed=true;
        await sleep(delay);
      }
      return result;
    },
    async onLift({revision,pending}){
      if(pcm&&!redirected){
        redirected=true;
        row.calls++;
        row.voice=await listen({jpeg:await overhead(),pcm,
          orderNumbers:pending.map(o=>o.id)},transport);
        return spokenRedirect(row.voice.intent,pending,revision);
      }
      if(redirect&&!redirected){
        redirected=true;
        return {id:+redirect[1],bin:redirect[2],revision};
      }
    },
    verify(receipt,previous){
      if(values.unconfirmed||!readback([...previous,receipt]))return false;
      trial?.afterDelivery();
      return true;
    }
  });
  row.ok=row.status==='complete'&&row.verified.length===row.expected;
}catch(error){
  row.error=error.message.slice(0,160);
}finally{
  if(!row.ok)process.exitCode=1;
  row.elapsed_ms=clock?.elapsed();
  row.releases=game.events.filter(e=>e.type==='release').map(e=>e.item);
  camera?.close();
  game.dispose();
  console.log(JSON.stringify(row));
}
