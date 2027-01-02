'use strict';
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');

// One short-lived guest process per live document grant. No queued writes,
// reconnect or replay. Lost acknowledgments have unknown side effects.
function openWriter(executable,signal){
  signal.throwIfAborted();
  const child=spawn(executable,['--document-input','isolated'],{stdio:['pipe','pipe','ignore']});
  let closed=false,ready=false,pending,serial=0;
  function stop(){
    if(closed)return;
    closed=true;
    signal.removeEventListener('abort',stop);
    child.kill();
    pending?.reject(Error('Unconfirmed document input'));
  }
  signal.addEventListener('abort',stop,{once:true});
  child.on('error',stop).on('close',stop);
  child.stdin.on('error',stop);
  createInterface({input:child.stdout}).on('line',line=>{
    if(!ready&&line==='ready'){ready=true;return}
    const match=/^([1-9]\d*) (sent|denied|obstructed)$/.exec(line);
    if(!pending||!match||Number(match[1])!==serial)return stop();
    const reply=pending;
    pending=undefined;
    if(match[2]==='sent')reply.resolve('');
    else reply.reject(Error(match[2]==='denied'?'Input denied before posting':'Obstructed input'));
  });
  return async command=>{
    signal.throwIfAborted();
    if(closed||!ready||pending||!['key','type'].includes(command.action))throw Error('Document writer unavailable');
    const message=JSON.stringify([++serial,command])+'\n';
    pending=Promise.withResolvers();
    const timer=setTimeout(stop,1300);
    try{
      child.stdin.write(message);
      return await pending.promise;
    }finally{clearTimeout(timer)}
  };
}
module.exports={openWriter};
