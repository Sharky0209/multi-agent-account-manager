'use strict';
// Source-only integration for the known Windows Workbench and its authenticated
// loopback relay. The caller supplies source text. No installed files are modified.
const {Script}=require('node:vm');
const SLOT='sharkydesk.work.v1';
function insertOnce(source,anchor,fragment){
  if(source.split(anchor).length!==2)throw Error('工作台入口已变化，请先核对当前版本');
  return source.replace(anchor,()=>fragment+'\n'+anchor);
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
  const before="  const groups=board43(rows,act==='board'?linked:null)";
  const wired=insertOnce(next,before,[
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
