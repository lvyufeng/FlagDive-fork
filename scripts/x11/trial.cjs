#!/usr/bin/env node
'use strict';
// No fixture paths or expected answers are available to the model loop.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {runPixels}=require('../../FlagDive/plugins/computer/pixels.cjs');
const {model}=require('../../FlagDive/solo/realtime.cjs');

async function main(){
  const [launcher,audio,directory,...extra]=process.argv.slice(2);
  if(!directory||extra.length||!path.isAbsolute(launcher))throw Error('Use trial.cjs ABSOLUTE_LAUNCHER WAV FRESH_OUTPUT');
  const profile=process.env.FLAGDIVE_X11_PROFILE??'legacy';
  if(!['legacy','omni','native76'].includes(profile))throw Error('Unknown X11 profile');
  const keyboard=process.env.FLAGDIVE_X11_KEYBOARD==='1';
  const quiet=process.env.FLAGDIVE_X11_ACTION_ONLY==='1';
  const grounding=process.env.FLAGDIVE_X11_GROUNDING==='1';
  if(grounding&&profile!=='omni')throw Error('Click review requires omni');
  const unitMs=Number(process.env.FLAGDIVE_X11_UNIT_MS??1000);
  if(![1000,500,200,100].includes(unitMs)||(unitMs!==1000&&!grounding))throw Error('Invalid unit profile');
  const owl=process.env.FLAGDIVE_X11_OWL;
  if(owl&&!grounding)throw Error('OWL requires click review');
  const size=owl==='4b-sglang'?'4b':owl;
  const engine=owl&&(owl==='4b-sglang'?'sglang':'transformers');
  const clock=process.env.FLAGDIVE_X11_CLOCK??(profile!=='legacy'?'aligned':'original');
  if(clock!=='original'&&!(profile!=='legacy'&&clock==='aligned'))throw Error('Unknown X11 clock');
  const wav=fs.readFileSync(audio);
  const out=path.resolve(directory);
  fs.mkdirSync(out,{mode:0o700});
  const log=fs.openSync(path.join(out,'events.jsonl'),'wx',0o600);
  const control=new AbortController();
  const cancel=()=>control.abort();
  process.once('SIGINT',cancel);
  process.once('SIGTERM',cancel);
  const watcher=setInterval(()=>{if(fs.existsSync(path.join(out,'stop')))cancel()},50);
  const start=performance.now();
  function note(type,data){
    fs.writeSync(log,JSON.stringify({...data,type,ms:Math.round(performance.now()-start)})+'\n');
  }
  const locator=owl?require('./owl/locate.cjs').createLocator(owl,launcher,note):undefined;
  note('trial',{model,unitMs,locator:size,engine,backend:profile,grounding,quiet,profile:keyboard?'linux-document':'linux-vision',hz:10,wav_sha256:createHash('sha256').update(wav).digest('hex')});
  try{
    const outcome=await runPixels({manifest:'isolated',wav,note,signal:control.signal,x11:{executable:launcher,unitMs,locator,profile,grounding,keyboard,quiet,originalClock:clock==='original'}});
    // A terminal action and an accepted stream are never a task grade.
    console.log(JSON.stringify(outcome));
  }finally{clearInterval(watcher);fs.closeSync(log)}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
