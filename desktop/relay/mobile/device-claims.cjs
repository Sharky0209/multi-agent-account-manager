'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const ROOT=path.join(require('node:os').homedir(),'.devspace','var','sharkydesk-mobile');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
class ClaimError extends Error {
  constructor(status,code){super(code);this.status=status;this.code=code;}
}
function deviceId(value){
  if(typeof value!=='string' || !/^[A-Za-z0-9_-]{8,100}$/.test(value))throw new ClaimError(400,'INVALID_DEVICE_ID');
  return value;
}
function store(dir=ROOT){
  // The gateway creates this directory with user + SYSTEM ACL before use.
  const file=path.join(dir,'device-claims.json'),lock=path.join(dir,'device-claims.lock');
  const load=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{version:1,device:null,window:null};
  function change(fn){
    try{fs.mkdirSync(lock);}catch(e){if(e.code==='EEXIST')throw new ClaimError(409,'CLAIM_STORE_BUSY');throw e;}
    try{
      const state=load(),result=fn(state),tmp=file+'.tmp';
      fs.writeFileSync(tmp,JSON.stringify(state,null,2),{mode:0o600});
      fs.renameSync(tmp,file);
      return result;
    }finally{fs.rmdirSync(lock);}
  }
  function armWindow(binding,seconds){
      if(!Number.isInteger(seconds)||seconds<1||seconds>120)throw new ClaimError(400,'INVALID_WINDOW_SECONDS');
      return change(s=>{
        if(s.device)throw new ClaimError(409,'DEVICE_ALREADY_ENROLLED');
        if(s.window && Date.now()<s.window.expires_at)throw new ClaimError(409,'CLAIM_WINDOW_ALREADY_OPEN');
        s.window={...binding,expires_at:Date.now()+seconds*1000};
        return {ok:true,...binding,expires_at:new Date(s.window.expires_at).toISOString()};
      });
  }
  return {
    arm(id,seconds=60){return armWindow({device_id:deviceId(id)},seconds);},
    armAny(seconds=60){return armWindow({mode:'first_valid_claim'},seconds);},
    close(){return change(s=>{s.window=null;return {ok:true,window_open:false};});},
    revoke(id){deviceId(id);return change(s=>{
      if(!s.device || s.device.device_id!==id)throw new ClaimError(404,'DEVICE_NOT_FOUND');
      s.device=null;s.window=null;return {ok:true,revoked:true};
    });},
    status(){const s=load();return {ok:true,window_open:!!s.window&&Date.now()<s.window.expires_at,
      device:s.device?{device_id:s.device.device_id,credential_fingerprint:s.device.token_hash.slice(0,12),claimed_at:s.device.claimed_at}:null};},
    claim(id){deviceId(id);return change(s=>{
      if(s.device || !s.window || Date.now()>=s.window.expires_at)throw new ClaimError(403,'CLAIM_WINDOW_CLOSED');
      if(s.window.mode!=='first_valid_claim' && s.window.device_id!==id)throw new ClaimError(403,'CLAIM_DEVICE_DENIED');
      const token=crypto.randomBytes(32).toString('base64url'),claimed_at=new Date().toISOString();
      s.device={device_id:id,token_hash:digest(token),claimed_at};s.window=null;
      return {ok:true,device_id:id,access_token:token,token_type:'Bearer',
        credential_fingerprint:s.device.token_hash.slice(0,12),claimed_at,window_closed:true};
    });},
    authenticate(id,token){
      const s=load();
      return !!s.device && s.device.device_id===id &&
        crypto.timingSafeEqual(Buffer.from(digest(token),'hex'),Buffer.from(s.device.token_hash,'hex'));
    }
  };
}
if(require.main===module){
  try{
    const [command,id,seconds]=process.argv.slice(2),s=store();
    let result;
    if(command==='arm-any')result=s.armAny(id===undefined?60:Number(id));
    else if(command==='arm'&&id==='--any')result=s.armAny(seconds===undefined?60:Number(seconds));
    else if(command==='arm')result=s.arm(id,seconds===undefined?60:Number(seconds));
    else if(command==='close')result=s.close();
    else if(command==='status')result=s.status();
    else if(command==='revoke')result=s.revoke(id);
    else throw new ClaimError(400,'USAGE: arm-any [SECONDS] | arm --any [SECONDS] | arm DEVICE_ID [SECONDS] | close | status | revoke DEVICE_ID');
    console.log(JSON.stringify(result));
  }catch(e){console.error(e instanceof ClaimError?e.code:'CLAIM_LOCAL_OPERATION_FAILED');process.exitCode=1;}
}
module.exports={store,ClaimError};
