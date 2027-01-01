'use strict';
// The gateway authorizes the one bound device before invoking this adapter.
// Never put a contact, received text, draft or a credential in argv or a URL.
const {execFile}=require('node:child_process');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const dir=path.resolve(__dirname,'../../../wechat-assistant');
const data=path.resolve('D:/SharkyLocalData-20261228');
const python=path.join(os.homedir(),'AppData/Local/Programs/Python/Python312/python.exe');
function failure(status=503) {
  return Object.assign(Error('待办服务暂不可用'),{status});
}
function run(script, payload, options={}) {
  return new Promise((resolve,reject)=>{
    const args=['-B','-X','utf8',path.join(dir,script)];
    if(payload)args.push('--stdio');
    if(script==='desktop_snapshot.py'&&options.v===36){
      args.push('--live');
      if(options.focus && /^[a-f0-9]{32}$/.test(options.focus))args.push('--focus',options.focus);
    }
    const child=execFile(python,args,{cwd:dir,windowsHide:true,encoding:'utf8',maxBuffer:2*1024*1024},
      (err,stdout)=>{
        if(err)return reject(failure());
        if(!payload)return resolve();
        try{resolve(JSON.parse(stdout))}catch{reject(failure())}
      });
    child.stdin.on('error',()=>reject(failure()));
    child.stdin.end(payload?JSON.stringify(payload)+'\n':'');
  });
}
function createAdapter({folder=data,execute=run,now=Date.now,directLedger=path.join(os.homedir(),'Documents/ChatGPT/New project/weixin413-direct-probe/work/output/sidecar/automation/direct-text-ipc/durable-ledger')}={}) {
  const pending=new Map(), inflight=new Map(), eventReceipts=[];
  const events=require('./source-events.cjs').sourceEvents(()=>execute('session_paths.py',{}),undefined,folder);
  let published,priorFocus;
  function progressReceipt(command){
    return {operationId:command.operationId,action:command.action,accountRole:command.accountRole,
      rowKey:command.rowKey,itemVersion:command.itemVersion,...(typeof command.contactKey==='string'?{contactKey:command.contactKey}:{}),
      status:'pending',phase:'text_submitted',text_submitted:true,sticker_verified:false};
  }
  async function hasDispatchIntent(command,acceptedAt){
    const count=Array.isArray(command.bubbles)&&command.bubbles.length?command.bubbles.length:1;
    const stem=`sharky-private-${String(command.operationId).replaceAll('-','')}`;
    for(let i=1;i<=count;i++){
      try{
        const stat=await fs.stat(path.join(directLedger,`${stem}-${i}.intent.json`));
        if(stat.isFile() && stat.mtimeMs>=acceptedAt-2000)return true;
      }catch{}
    }
    return false;
  }
  function watchDispatchIntent(entry,command,deviceId){
    const acceptedAt=Date.now();
    const timer=setInterval(async()=>{
      if(entry.result||entry.progressPublished){clearInterval(timer);return}
      if(await hasDispatchIntent(command,acceptedAt)){
        entry.progressPublished=true;
        eventReceipts.push({deviceId,receipt:progressReceipt(command)});
        events.change();
        clearInterval(timer);
      }
    },100);
    timer.unref?.();
    const expiry=setTimeout(()=>clearInterval(timer),10000);
    expiry.unref?.();
  }
  async function read(file) {
    const raw=await fs.readFile(file,'utf8');
    if(Buffer.byteLength(raw)>1450000)throw failure(413);
    const s=JSON.parse(raw);
    if(s.contract!=='wechat-todo/v3'||!Number.isSafeInteger(s.sourceAtMs)||s.sourceAtMs<=0||
        s.sourceAtMs>now()+60000||!Array.isArray(s.items)||!Array.isArray(s.accounts)||
        !['complete','partial','read_failed','stale'].includes(s.completeness))throw failure();
    return s;
  }
  async function snapshot(deviceId,options={}) {
    const threads=options.v===36;
    const file=path.join(folder,threads?'sharky-wechat-live-snapshot.json':'sharky-wechat-todo-snapshot.json');
    let s;
    try{s=await read(file)}catch(e){if(e.code!=='ENOENT')throw e}
    const age=threads && options.live ? 3500 : 30000;
    const version=events.cursor;
    if(!s||now()-s.sourceAtMs>=age||threads&&options.live&&(published!==version||options.focus&&options.focus!==priorFocus)){
      if(!pending.has(file))pending.set(file,execute('desktop_snapshot.py',undefined,options).then(()=>{
        if(threads){published=version;priorFocus=options.focus}
      }).finally(()=>pending.delete(file)));
      await pending.get(file);
      s=await read(file);
    }
    const expired = now()-s.sourceAtMs>=60000 || !Number.isSafeInteger(s.expiresAtMs)||now()>=s.expiresAtMs;
    const scoped=s.completeness==='partial'&&s.actionScope==='row-v1';
    if(expired || (!scoped && (s.completeness!=='complete'||!s.isCurrent||!s.countsComplete))){
      s.enabledActions=[];
      if(s.completeness==='complete'){s.completeness='stale';s.isCurrent=false}
    }
    return s;
  }
  async function request(cmd){
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(cmd.operationId)||typeof cmd.operationId!=='string')throw failure(400);
    const result=await execute('phone_command.py',cmd);
    if(cmd.action!=='receipt'&&result?.status==='verified')events.change();
    if(!result||result.operationId!==cmd.operationId||
       !['verified','rejected','unavailable','stale','unknown'].includes(result.status))throw failure();
    if(cmd.action!=='receipt' && ['rowKey','accountRole','itemVersion','action'].some(k=>cmd[k]!==result[k]))throw failure();
    return result;
  }
  function eventReceipt(command,result){
    const status=result?.status;
    const send=command.action==='send'||command.action==='proactive';
    const sticker=typeof command.stickerId==='string' && command.stickerId.length>0;
    const out={operationId:command.operationId,action:command.action,
      accountRole:command.accountRole,rowKey:command.rowKey,itemVersion:command.itemVersion,
      status,text_verified:typeof result?.text_verified==='boolean'?result.text_verified:(send&&status==='verified'),
      sticker_verified:typeof result?.sticker_verified==='boolean'?result.sticker_verified:(sticker&&status==='verified')};
    if(typeof command.contactKey==='string')out.contactKey=command.contactKey;
    if(status!=='verified' && result?.reason)out.reason=result.reason;
    return out;
  }
  function publishReceipt(command,result,deviceId){
    const receipt=eventReceipt(command,result);
    eventReceipts.push({deviceId,receipt});
    events.change();
    return receipt;
  }
  function intentOf(command){
    const clean={};
    for(const key of Object.keys(command).filter(key=>key!=='asyncReceipt'&&key!=='_confirmedDevice').sort())
      clean[key]=command[key];
    const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?
      Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
    return JSON.stringify(stable(clean));
  }
  function accepted(command,deviceId){
    const prior=inflight.get(command.operationId);
    if(prior){
      if(prior.intent!==intentOf(command))throw failure(409);
      return prior.accepted;
    }
    const acceptedResult={status:'accepted',operationId:command.operationId,action:command.action,
      accountRole:command.accountRole,rowKey:command.rowKey,itemVersion:command.itemVersion,
      receiptStatus:'pending'};
    if(typeof command.contactKey==='string')acceptedResult.contactKey=command.contactKey;
    const entry={intent:intentOf(command),accepted:acceptedResult,deviceId,command};
    inflight.set(command.operationId,entry);
    watchDispatchIntent(entry,command,deviceId);
    Promise.resolve().then(()=>execute('phone_command.py',command)).then(result=>{
      if(!result || result.operationId!==command.operationId ||
          !['verified','rejected','unavailable','stale','unknown'].includes(result.status))
        result={operationId:command.operationId,status:'unknown',reason:'local_readback_required'};
      if(result.status==='verified')events.change();
      entry.result=result;
      if(!(result.reason==='text_pending' && (command.action==='send'||command.action==='proactive')))
        publishReceipt(command,result,deviceId);
    }).catch(()=>{
      entry.result={operationId:command.operationId,status:'unknown',reason:'local_readback_required'};
      publishReceipt(command,entry.result,deviceId);
    });
    return acceptedResult;
  }
  async function eventWait(cursor,response,deviceId){
    const event=await events.wait(cursor,response);
    const receipts=[];
    for(let i=eventReceipts.length-1;i>=0;i--){
      if(eventReceipts[i].deviceId===deviceId){receipts.unshift(eventReceipts[i].receipt);eventReceipts.splice(i,1);}
    }
    return {...event,receipts};
  }
  return {
    snapshot,
    events:eventWait,
    async contact(body){
      const result=await execute('contact_reply.py',body);
      if(result?.ok!==true)throw failure(result?.error==='conflict'?409:400);
      return result;
    },
    async settings(update){
      const result=await execute('reply_settings.py',update===undefined?{action:'read'}:{...update,action:'set'});
      if(result?.ok!==true)throw failure(result?.error==='conflict'?409:result?.error==='invalid'?400:503);
      const {enabled,listener,overrideCount,epoch,operationId}=result;
      if(typeof enabled!=='boolean'||typeof listener!=='boolean'||!Number.isSafeInteger(epoch)||
         !Number.isSafeInteger(overrideCount)||update && (operationId!==update.operationId||enabled!==update.enabled))
        throw failure();
      return {ok:true,enabled,listener,overrideCount,epoch,operationId};
    },
    receipt:async operationId=>{
      const entry=inflight.get(operationId);
      if(entry?.result?.reason==='text_pending'){
        const latest=await request({action:'receipt',operationId});
        if(latest.status!=='unknown'||latest.reason!=='text_pending'){
          entry.result=latest;
          publishReceipt(entry.command,latest,entry.deviceId);
        }
        return latest;
      }
      if(entry?.result)return entry.result;
      if(entry)return {...entry.accepted,status:'pending',reason:'processing'};
      return request({action:'receipt',operationId});
    },
    async command(cmd,deviceId) {
      if(!cmd||Array.isArray(cmd)||!['regenerate','profile','send','ignore','defer','resume','pin','continuous','proactive'].includes(cmd.action))throw failure(400);
      if(typeof cmd.operationId!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(cmd.operationId))throw failure(400);
      if(!Number.isSafeInteger(cmd.createdAtMs)||Math.abs(cmd.createdAtMs-now())>120000)throw failure(409);
      if(inflight.has(cmd.operationId))return accepted({...cmd,_confirmedDevice:deviceId},deviceId);
      const bound=typeof cmd.contactKey==='string'&&/^[a-f0-9]{32}$/.test(cmd.contactKey);
      if(['pin','continuous','proactive'].includes(cmd.action)&&!bound)throw failure(400);
      // asyncReceipt is a transport hint for the confirmed single-contact send.
      // The Python gate remains the source of truth and performs all binding and
      // readback checks in the detached invocation.
      if(cmd.asyncReceipt===true && (cmd.action==='send'||cmd.action==='proactive')){
        if(!bound)throw failure(400);
        if(typeof deviceId!=='string'||!/^[A-Za-z0-9_-]{8,100}$/.test(deviceId)||
            cmd.confirmed!==true || !cmd.accountRole || !cmd.rowKey || !cmd.itemVersion ||
            !cmd.confirmedAccount || !cmd.confirmedRecipient || !Array.isArray(cmd.bubbles))
          throw failure(403);
        if(cmd.action==='proactive'&&cmd.proactiveConfirmed!==true)throw failure(403);
        return accepted({...cmd,_confirmedDevice:deviceId},deviceId);
      }
      const s=await snapshot(deviceId,bound?{v:36,focus:cmd.contactKey}:{});
      if(!Array.isArray(s.enabledActions)||!s.enabledActions.includes(cmd.action))throw failure(403);
      const rows=s.items.filter(x=>x.rowKey===cmd.rowKey);
      if(rows.length!==1||!cmd.itemVersion||rows[0].itemVersion!==cmd.itemVersion||
         !['primary','secondary'].includes(cmd.accountRole)||rows[0].accountRole!==cmd.accountRole)throw failure(409);
      if(s.actionScope==='row-v1' && !rows[0].enabledActions?.includes(cmd.action))throw failure(403);
      if(bound&&rows[0].contactKey!==cmd.contactKey)throw failure(409);
      if(cmd.action==='pin'||cmd.action==='continuous'){
        if(typeof cmd.enabled!=='boolean'||cmd.confirmed!==true||s.actionScope!=='row-v1')throw failure(400);
      }
      if(cmd.action==='send'||cmd.action==='proactive'){
        const row=rows[0];
        if(cmd.action==='proactive'){
          if(cmd.proactiveConfirmed!==true||row.currentHead!==true||
            !(row.state==='continuous'&&row.continuityOnly===true&&row.continuousChat===true||
              row.state==='live'&&row.liveOnly===true))throw failure(403);
        }else if(row.state==='continuous'||row.state==='live'||row.liveOnly||row.continuityOnly)throw failure(403);
        if(typeof deviceId!=='string'||!/^[A-Za-z0-9_-]{8,100}$/.test(deviceId)||
          cmd.confirmed!==true||s.actionScope!=='row-v1')throw failure(403);
        const account=s.accounts.find(a=>a.accountRole===cmd.accountRole);
        if(!account?.online||!account.nameComplete||!rows[0].displayName||
          account.displayName!==cmd.confirmedAccount||rows[0].displayName!==cmd.confirmedRecipient)throw failure(409);
        if(cmd.stickerId!=null && (cmd.stickerConfirmed!==true||typeof cmd.stickerId!=="string"||
          !/^[a-f0-9]{32}$/.test(cmd.stickerId)||account.stickerStatus!=="ready"||
          !account.stickerChoices?.some(x=>x.id===cmd.stickerId&&x.preview)||
          rows[0].profile?.stickerFrequency==="off"))throw failure(409);
        // The identity is supplied by the authenticated gateway, never the JSON form.
        return request({...cmd,_confirmedDevice:deviceId});
      }
      return request(cmd);
    }
  };
}
module.exports={...createAdapter(),createAdapter};
