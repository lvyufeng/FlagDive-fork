import {createInterface} from 'node:readline';
import {spawn,execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const camera={width:1024,height:512,centerY:-50,spanY:640};
// Horizontal tip limit in mm for the centered 192 px crop in camera.py.
export const gripViewLimitX=(camera.width/2-96)*camera.spanY/camera.height;
function run(python,file,args,input){
  const script=fileURLToPath(new URL(file,import.meta.url));
  return new Promise((resolve,reject)=>{
    const child=execFile(python,[script,...args],{encoding:'buffer',timeout:20000},(error,output)=>{
      if(error)reject(error);
      else resolve(output);
    });
    child.stdin.on('error',reject);
    child.stdin.end(input);
  });
}

export async function render(python,scene){
  const jpeg=await run(python,'./camera.py',[],JSON.stringify({...scene,camera}));
  if(jpeg.length<2||jpeg.readUInt16BE(0)!==0xffd8)throw Error('Invalid camera output');
  return jpeg.toString('base64');
}

export async function beltView(python,jpeg){
  const output=await run(python,'./camera.py',['--belt'],Buffer.from(jpeg,'base64'));
  if(output.length<2||output.readUInt16BE(0)!==0xffd8)throw Error('Invalid belt image');
  return output.toString('base64');
}

// A new observation may help. Transport and malformed input errors stay fatal.
export class PickTargetError extends Error {}
export class ParcelColorError extends Error {
  constructor(){super('Parcel color mismatch')}
}

export async function beltVisible(python,jpeg,color){
  const result=JSON.parse(await run(python,'./center.py',['--visible',color],Buffer.from(jpeg,'base64')));
  if(typeof result!=='boolean')throw Error('Invalid belt visibility');
  return result;
}

export async function center(python,jpeg,{x,y},wide=false,color){
  const args=[String(x),String(y),wide?'160':'96'];
  if(color!==undefined)args.push(color);
  const output=await run(python,'./center.py',args,Buffer.from(jpeg,'base64'));
  const refined=JSON.parse(output);
  if(refined===null)throw new PickTargetError('No isolated parcel near point');
  if(refined.error==='color_mismatch')throw new ParcelColorError();
  return refined;
}

export function project({x,y}){
  if(![x,y].every(n=>Number.isInteger(n)&&n>=0&&n<=1000))throw Error('Invalid camera point');
  const {width,height,spanY,centerY}=camera;
  return {x:Math.round((x/1000-.5)*spanY*width/height),y:Math.round(centerY+(.5-y/1000)*spanY)};
}

// A single MJCF and OpenGL context per trial. Each request snapshots qpos
// synchronously, before the simulation advances during rendering.
export async function openCamera(python,scene){
  const script=fileURLToPath(new URL('./camera.py',import.meta.url));
  const child=spawn(python,[script,'--stream'],{stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:child.stdout});
  let pending,closed=false;
  function fail(error){
    closed=true;
    pending?.reject(error);
    child.kill();
  }
  child.once('error',fail);
  child.stdin.on('error',fail);
  child.once('exit',()=>fail(Error('Camera exited')));
  lines.on('line',jpeg=>{
    if(pending&&jpeg==='grip_out_of_frame')return pending.reject(Error('Grip crop outside camera frame'));
    if(!pending||!jpeg.startsWith('/9j/'))return fail(Error('Unexpected camera output'));
    pending.resolve(jpeg);
  });
  async function request(input){
    if(closed||pending)throw Error('Camera unavailable');
    pending=Promise.withResolvers();
    const timer=setTimeout(()=>fail(Error('Camera timeout')),5000);
    try{
      child.stdin.write(JSON.stringify(input)+'\n');
      return await pending.promise;
    }finally{clearTimeout(timer);pending=null}
  }
  // Exclude one-time process startup and scene compilation from trial time.
  await request({...scene,camera});
  return {
    capture:(qpos,{occluded=false}={})=>request({qpos:Array.from(qpos),occluded}),
    gripView:(qpos,tip_mm)=>request({qpos:Array.from(qpos),tip_mm}),
    close(){closed=true;child.stdin.end()}
  };
}
