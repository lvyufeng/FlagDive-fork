// Two-order simulation fixture. The intervention is fixed to arrival zero,
// regardless of which ID the model selected. No fixture data goes to Pi.
export function visibilityTrial(game,kind,row){
  if(!['occlusion','removal','blackout'].includes(kind)||game.spawned!==2)
    throw Error('Expected a two-parcel visibility trial');
  // Do not let a third same-color arrival stand in for a missing order.
  game.cfg={...game.cfg,n:2};
  const ms=()=>Math.round(game.t*1000);
  const fault=row.fault={kind,maskedFrames:0};
  return {
    afterSelection(){
      if(kind==='blackout'||fault.startMs!==undefined)return;
      if(game.closed||game.held!=null||game.classify(0)!=='belt')throw Error('Invalid intervention state');
      fault.startMs=ms();
      if(kind==='removal'){
        // Move only this free body off the work surface in the simulated world.
        const {q,v}=game.parts[0];
        game.data.qpos.set([1.5,0,-.70],q);
        game.data.qvel.fill(0,v,v+6);
      }
    },
    afterDelivery(){
      if(kind==='blackout'&&fault.startMs===undefined)fault.startMs=ms();
    },
    occluded(){
      const blackout=kind==='blackout';
      if(kind==='removal'||fault.startMs===undefined||ms()-fault.startMs>=(blackout?2000:5000))return false;
      fault.maskedFrames++;
      return blackout?'full':true;
    }
  };
}
