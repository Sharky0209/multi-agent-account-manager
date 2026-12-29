import {glint,confirmation} from "./motion";
import {invoke} from '@tauri-apps/api/core';
import {getDeskAvailability, normalizeBoard, type DeskStatus} from "../deskContract";

let status:DeskStatus|undefined,last:DeskStatus["summary"],busy=false,started=false,error='',device='',registered=false;
let changed:()=>void=()=>{};
let timer=0, nextTry=0;
const pendingKey='sharky.pending-hop';
export const linkPanel=`
<button type="button" class="hud-glass tide-device" aria-haspopup="dialog" aria-controls="link-sheet">
<span>SharkyDesk · DevSpace<small></small></span><strong>连接中</strong></button>
<dialog id="link-sheet" aria-labelledby="link-title">
<div class="link-grip"><form method="dialog"><b id="link-title"><img src="/logos/sharky.png" alt="">SharkyLink<i aria-hidden="true"></i><span>自动直连</span></b><button aria-label="关闭">×</button></form></div>
<output role="status"><span></span></output><p></p><details class="link-diag"><summary>连接诊断</summary><samp></samp></details>
<small class="claim-hint">首次连接时请保持应用在前台，电脑端开窗后将自动连接。</small>
<button type="button" class="hud-primary" id="recheck">立即重试</button>
<details id="desk-tasks"><summary>电脑任务与剧场接力</summary>
<label>已完成的来源任务<select id="source-job"></select></label>
<label>目标账号<select id="target-account"></select></label>
<button type="button" id="desk-hop">发送一次接力</button><small role="status"></small></details></dialog>`;

function paint(){
 const card=document.querySelector<HTMLButtonElement>('.tide-device');
 const sheet=document.querySelector<HTMLDialogElement>('#link-sheet');
 if(!card||!sheet)return;
 const live=status?.online===true;
 const availability=getDeskAvailability(status,error);
 const state=live?(availability.ready?'已连 · ':'已连接 · ')+status!.ms+'ms':!registered&&device?'待认领':busy?'连接中':'未连接';
 const time=last?new Date(last.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'暂无';
 card.classList.toggle('linked',live);
 card.querySelector('strong')!.textContent=state+' ›';
 card.querySelector('small')!.textContent='最近同步 · '+time;
 const http=error.match(/HTTP \d{3}/)?.[0]||'';
 sheet.querySelector('output span')!.textContent=availability.reason||error.replace(http,'').replace(/ · $/,'')||state;
 sheet.querySelector('samp')!.textContent=[http,registered?'已绑定本机':'等待绑定',
    '中继'+(live?'在线':'离线'),status?.protocol?'协议 '+status.protocol:'协议未确认',
    availability.missing.length?'未开放 '+availability.missing.join('、'):'',
    '模型登录状态请到对应账号核对'].filter(Boolean).join(' · ');
 const board=deskBoard();
 const count=board?'WORK '+board.tasks.length+(board.partial?'+':''):'WORK 未同步';
 sheet.querySelector('p')!.textContent=last?last.count+' 个账号 · '+count+' · 接力 '+last.jobs.length+' · '+time:'尚未同步电脑快照';
 sheet.querySelector<HTMLElement>('.claim-hint')!.hidden=registered;
 const retry=sheet.querySelector<HTMLButtonElement>('#recheck')!;
 retry.disabled=busy||Date.now()<nextTry;retry.textContent=busy?'正在连接…':'立即重试';
 const select=(id:string,items:[string,string][])=>{
   const el=sheet.querySelector<HTMLSelectElement>(id)!;
   const old=el.value;
   el.replaceChildren(new Option('请选择',''),...items.map(([value,label])=>new Option(label,value)));
   el.value=old;
 };
 select('#source-job',(last?.jobs||[]).filter(j=>j.status==='completed').map(j=>[j.id,j.id]));
 select('#target-account',(last?.targets||[]).map(t=>[t.id,(t.name||'Muse')+' · '+t.id.slice(-6)]));
 const hop=sheet.querySelector<HTMLButtonElement>('#desk-hop')!;
 hop.textContent=localStorage.getItem(pendingKey)?'查询原任务':'发送一次接力';
 hop.disabled=!live;
}
async function refresh(){
 clearTimeout(timer);
 if(busy||document.hidden)return;
 if(Date.now()<nextTry){timer=window.setTimeout(refresh,nextTry-Date.now());return}
 busy=true;paint();
 let delay=6000;
 try{
   if(!device){
     const id=await invoke<{device:string;registered:boolean}>('desk_request',{action:'identity'});
     if(!id?.device)throw Error();
     device=id.device;registered=id.registered;paint();
   }
   const next=await invoke<DeskStatus>('desk_request',{action:'sync'});
   if(!next||next.device!==device)throw Error();
   if(next.summary?.board){
     next.summary.board=normalizeBoard(next.summary.board);
     if(!next.summary.board && !next.workError)next.workError="INVALID_SNAPSHOT";
   }
   if(next.summary?.board && (Date.now()-next.summary.board.observedAt>120000||next.summary.board.observedAt-Date.now()>60000)){
     next.summary.board=null;
     next.workError="STALE";
   }
   const joined=next.online&&!status?.online;
   status=next;
   const work=deskBoard();if(work)codexActivity(work.tasks);
   if(next.pending){
     delay=next.http===429?60000:next.http===400?120000:6000;
     const label=next.http===403?'等待电脑端确认':next.http===429?'请求较频繁':next.http===400?'设备信息异常':'等待电脑端响应';
     error=label+' · '+'自动连接中 '+delay/1000+'s · HTTP '+next.http;
   }else{
     registered=true;delay=document.querySelector("[data-fleet-board]")?15000:60000;
     if(joined && document.querySelector("#link-sheet[open]"))confirmation("已连接 SharkyDesk");
     if(joined)glint(document.querySelector("#link-sheet[open] output")||document.querySelector(".tide-device strong"));
     if(next.summary)last=next.summary;
     if(next.online && next.capabilities?.includes("wechat_todo"))window.dispatchEvent(new Event("sharky-desk-ready"));
     error=!next.online?'电脑服务离线':next.summary?'':'已连 · 快照未更新';
   }
 }catch(e){status=undefined;error=typeof e==='string'?e:'未连接，稍后自动重试';if(registered)delay=30000}
 finally{
   busy=false;
   nextTry=Date.now()+(registered?0:delay);
   paint();
   if(!document.hidden)timer=window.setTimeout(refresh,delay);
   changed();
 }
}
export function bindLink(onChange:()=>void){
 changed=onChange;
 if(!started){
   started=true;void refresh();
   document.addEventListener('visibilitychange',()=>void refresh());
 }
 const sheet=document.querySelector<HTMLDialogElement>('#link-sheet');
 const card=document.querySelector<HTMLButtonElement>('.tide-device');
 if(!sheet||!card)return;
 paint();
 card.onclick=()=>sheet.showModal();
 sheet.onclick=e=>{if(e.target===sheet&&e.clientY<sheet.getBoundingClientRect().top)sheet.close()};
 sheet.querySelector<HTMLButtonElement>('#recheck')!.onclick=()=>void refresh();
 const grip=sheet.querySelector<HTMLElement>('.link-grip')!;
 let start:number|undefined;
 grip.onpointerdown=e=>{
   if(!e.isPrimary||(e.target as Element).closest('button'))return;
   grip.setPointerCapture(e.pointerId);start=e.clientY;sheet.style.transition='none';
 };
 grip.onpointermove=e=>{
   if(start!==undefined&&e.isPrimary)sheet.style.transform='translateY('+Math.max(0,e.clientY-start)+'px)';
 };
 grip.onpointerup=e=>{
   if(start!==undefined&&e.isPrimary&&e.clientY-start>Math.min(96,sheet.clientHeight*.23))sheet.close();
 };
 grip.onlostpointercapture=()=>{
   start=undefined;sheet.style.transition='';sheet.style.transform='';
 };
 const hop=sheet.querySelector<HTMLButtonElement>('#desk-hop')!;
 hop.onclick=async()=>{
   const note=sheet.querySelector<HTMLElement>('#desk-tasks small')!;
   const prior=localStorage.getItem(pendingKey);
   const source=sheet.querySelector<HTMLSelectElement>('#source-job')!.value;
   const target=sheet.querySelector<HTMLSelectElement>('#target-account')!.value;
   if(!prior&&(!source||!target)){note.textContent='请选择已完成任务和目标账号';return}
   if(!prior&&last?.jobs.find(j=>j.id===source)?.account===target){note.textContent='请选择另一账号';return}
   const id=prior||crypto.randomUUID();
   localStorage.setItem(pendingKey,id);
   hop.disabled=true;
   try{
     const res=await invoke<{status:string}>('desk_request',{action:prior?'task':'relay',payload:{operation_id:id,account_id:target,source_task_id:source}});
     note.textContent=id+' · '+(res.status||'已登记，等待确认');
     if(['completed','failed','cancelled'].includes(res.status))localStorage.removeItem(pendingKey);
   }catch(e){note.textContent=id+' · '+String(e)+'，请查询原任务'}
   finally{paint()}
 };
}

export function deskOnline(){return status?.online===true}

export function deskWorkReady(){
 return getDeskAvailability(status,error).ready;
}

import {codexActivity} from "../sharkyActivity";
export function deskWorkReason(){
 return getDeskAvailability(status,error).reason;
}

export function deskBoard(){

 const board=status?.summary?.board;
 return status?.online && !status.workError && status.protocol===1 &&
   status.capabilities?.includes("work_snapshot") && board ? board : null;
}

export function deskDevice(){return device}
export function refreshDesk(){return refresh()}

let workActive=false;
export function workVisibility(active:boolean){
 const entered=active&&!workActive;
 workActive=active;
 if(entered&&!busy)void refresh();
}
