'use strict';
const {watch}=require('node:fs');
const {randomUUID}=require('node:crypto');

// One source watcher shared between paired clients. Cursor contains no account data.
// A restart, disconnect or change while reading always invalidates the old cursor.
function sourceEvents(discover,watchDir=watch,folder){
  let cursor=randomUUID(),ready,handles=[],batch,idle,failed=false;
  const waiting=new Set();
  function stop(){
    clearTimeout(batch);clearTimeout(idle);batch=null;
    handles.splice(0).forEach(h=>h.close());ready=undefined;cursor=randomUUID();
  }
  function wake(){
    batch=null;cursor=randomUUID();
    for(const done of [...waiting])done();
  }
  function change(){
    if(!batch)batch=setTimeout(wake,120);
  }
  function start(){
    if(!ready)ready=Promise.resolve().then(discover).then(dirs=>{
      if(!Array.isArray(dirs)||dirs.length!==2||new Set(dirs).size!==2)throw Error("source unavailable");
      failed=false;
      for(const dir of folder?[...dirs,folder]:dirs){
        const handle=watchDir(dir,{persistent:false},dir===folder?
          (_,name)=>{if(name==='media-ready'||name==='suggestions-ready')change()}:change);
        handles.push(handle);
        handle.on('error',()=>{failed=true;stop();wake()});
      }
    }).catch(err=>{stop();throw err});
    return ready;
  }
  async function wait(previous,response){
    await start();
    clearTimeout(idle);
    idle=setTimeout(stop,90000);idle.unref();
    if(previous===cursor&&!response?.destroyed){
      await new Promise(resolve=>{
        const done=()=>{
          clearTimeout(timeout);waiting.delete(done);response?.off('close',done);resolve();
        };
        const timeout=setTimeout(done,20000);
        waiting.add(done);response?.once('close',done);
      });
    }
    if(failed)throw Error("source disconnected");
    return {cursor,changed:previous!==cursor};
  }
  return {wait,stop,change,get cursor(){return cursor}};
}
module.exports={sourceEvents};
