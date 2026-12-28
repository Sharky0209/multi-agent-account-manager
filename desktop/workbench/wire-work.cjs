'use strict';
// Source-only integration for the known Windows Workbench and its authenticated
// loopback relay. The caller supplies source text. No installed files are modified.
const {Script}=require('node:vm');
const SLOT='sharkydesk.work.v1';
function insertOnce(source,anchor,fragment){
  if(source.split(anchor).length!==2)throw Error('工作台入口已变化，请先核对当前版本');
  return source.replace(anchor,()=>fragment+'\n'+anchor);
}
function replaceOnce(source,anchor,replacement){
  if(source.split(anchor).length!==2)throw Error('工作台入口已变化，请先核对当前版本');
  return source.replace(anchor,()=>replacement);
}

function wireWorkbench(source){
  if(source.includes(SLOT))throw Error('工作台已接入');
  const snippet=[
    " const mobileWork=require('./mobile-work.cjs').bindWorkbench({",
    "   dir,base:base50,locked:()=>blocked41()||!desk()?.execution41?.(),",
    "   readBoard:()=>runs41(null,'mobileSnapshot'),",
    "   options:()=>public43().handoffTargetOptions,account:account50,cli:cli50",
    " })",
    " app[Symbol.for('"+SLOT+"')]=mobileWork.request",
  ].join('\n');
  const next=insertOnce(source,' function destination50(key)',snippet);
  const mobileTasks = [
    "  function mobileTasks(){",
    "    try{",
    "      const raw=JSON.parse(require('node:fs').readFileSync(require('node:path').join(dir,'workbench.json'),'utf8'));",
    "      if(raw.version!==1||!Array.isArray(raw.tasks))return [];",
    "      return raw.tasks.slice(0,200).map(t=>({id:t.id,title:String(t.title||'').slice(0,200),done:t.done===true,completedAt:t.completedAt||null,createdAt:t.createdAt||null}));",
    "    }catch{return []}",
    "  }",
  ].join('\n');
  const nextWithMobileTasks=insertOnce(next,' async function runs41(key,act,linked){',mobileTasks);
  const nextWithCacheOnlyHistory=replaceOnce(nextWithMobileTasks,' function history42(agent,scope){',
    " function history42(agent,scope,cacheOnly=false){");
  const cacheOnlyGuard=replaceOnce(nextWithCacheOnlyHistory,'  const stored=runCache42.get(scope),now=Date.now()',[
    '  const stored=runCache42.get(scope),now=Date.now()',
    "  if(cacheOnly)return stored||{rows:[]};",
  ].join('\n'));
  const historyRowsCacheOnly=replaceOnce(cacheOnlyGuard,' function historyRows42(muse,add,warnings){',
    " function historyRows42(muse,add,warnings,cacheOnly=false){");
  const historyCallCacheOnly=replaceOnce(historyRowsCacheOnly,'    historyRows42(muse,add,warnings)',
    "    historyRows42(muse,add,warnings,act==='mobileSnapshot')");
  const readOnlyTasks=replaceOnce(historyCallCacheOnly,'for(const t of read().tasks',
    "for(const t of act==='mobileSnapshot'?mobileTasks():read().tasks");
  const before="  const groups=board43(rows,act==='board'?linked:null)";
  const wired=insertOnce(readOnlyTasks,before,[
    "  if(act==='mobileSnapshot')return {groups:[],warnings,activeMuse:rows.find(r=>r.current45)?.owner,rows:rows.sort((a,b)=>b.at-a.at).map(r=>({key:r.key,scheduled49:r.scheduled49,owner:r.owner,source:r.source,title:r.title,state:r.state,at:r.at,route:r.route}))};",
    "  if(act!=='mobileSnapshot'){",
    "   for(const op of mobileWork.desktopRows()){",
    "    const item=op.source==='desktop'&&rows.find(t=>t.key===op.key&&t.at===op.revision)",
    "    if(item) Object.assign(item,{state:op.state,detail:op.detail,owner:op.owner})",
    "    else add('手机 WORK','work',op.id,op)",
    "   }",
    "  }",
  ].join('\n'));
  new Script(wired);
  return wired;
}

function wireRelay(source){
  if(source.includes(SLOT))throw Error('中继已接入');
  const auth='      if (!this._requireAuth(req, res)) return;';
  if(source.split(auth).length!==2)throw Error('未匹配回环认证入口');
  const wired=source.replace(auth,()=>auth+'\n'+[
    "      if(pathname.startsWith('/work/mobile/')){",
    "        const action=pathname.slice('/work/mobile/'.length);",
    "        const request=require('electron').app[Symbol.for('"+SLOT+"')];",
    "        if(!request)return sendJson(res,503,{ok:false,error_code:'WORK_UNAVAILABLE'});",
    "        if(!(method==='GET'&&action==='status'||method==='POST'&&['snapshot','handoff','receipt'].includes(action)))",
    "          return sendJson(res,404,{ok:false,error_code:'NOT_FOUND'});",
    "        try{",
    "          const result=await request(action,method==='POST'?await readJsonBody(req):undefined);",
    "          return sendJson(res,200,result);",
    "        }catch(error){",
    "          const code=/^WORK_[A-Z_]+$/.test(error.code)?error.code:'WORK_UNAVAILABLE';",
    "          return sendJson(res,[400,403,404,409,423].includes(error.status)?error.status:503,{ok:false,error_code:code});",
    "        }",
    "      }",
  ].join('\n'));
  new Script(wired);
  return wired;
}
module.exports={wireWorkbench,wireRelay};

if(require.main===module) {
  const fs=require('node:fs');
  const path=require('node:path');
  const [source,relay,destination]=process.argv.slice(2);
  if(!source||!relay||!destination)throw Error('请提供工作台源码、回环中继源码和新的隔离输出目录');
  // Inputs are extracted source files, never the user data directory or a
  // process handle. Refuse to overwrite any directory, including a live one.
  const files={
    'workbench/main.cjs':wireWorkbench(fs.readFileSync(source,'utf8')),
    'workbench/mobile-work.cjs':fs.readFileSync(path.join(__dirname,'mobile-work.cjs'),'utf8'),
    'muse-r3/dist-electron/relay/relayServer.cjs':wireRelay(fs.readFileSync(relay,'utf8')),
  };
  fs.mkdirSync(destination);
  for(const [name,content] of Object.entries(files)){
    const target=path.join(destination,name);
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,content,{flag:'wx',encoding:'utf8'});
    if(fs.readFileSync(target,'utf8')!==content)throw Error('隔离输出读回不一致');
  }
  console.log('已生成并读回工作台与中继候选文件，未修改安装目录');
}
