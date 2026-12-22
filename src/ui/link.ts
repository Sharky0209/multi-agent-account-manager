import {invoke} from '@tauri-apps/api/core';

type Job={id:string;status:string;account:string};
type Summary={count:number;at:number;targets:{id:string;name:string}[];jobs:Job[]};
type Status={online:boolean;ms:number;device:string;summary?:Summary;pending?:boolean;http?:number};
let status:Status|undefined,last:Summary|undefined,busy=false,started=false,error='',device='',registered=false;
let timer=0, nextTry=0;
const pendingKey='sharky.pending-hop';
export const linkPanel=`
<button type="button" class="hud-glass tide-device" aria-haspopup="dialog" aria-controls="link-sheet">
<span>SharkyDesk · DevSpace<small></small></span><strong>连接中</strong></button>
<dialog id="link-sheet" aria-labelledby="link-title">
<form method="dialog"><b id="link-title">SharkyLink · 自动直连</b><button aria-label="关闭">×</button></form>
<output role="status"></output><p></p>
<details id="identity"><summary>本机设备 ID</summary><code></code><button type="button" id="copy-device">复制设备 ID</button>
<small>仅交给可信的本机操作人。开窗后保持手机在前台，系统会自动认领。</small></details>
<button type="button" class="hud-primary" id="recheck">重新连接</button>
<details id="desk-tasks"><summary>电脑任务与剧场接力</summary>
<label>已完成的来源任务<select id="source-job"></select></label>
<label>目标账号<select id="target-account"></select></label>
<button type="button" id="desk-hop">发送一次接力</button><small role="status"></small></details></dialog>`;

function paint(){
 const card=document.querySelector<HTMLButtonElement>('.tide-device');
 const sheet=document.querySelector<HTMLDialogElement>('#link-sheet');
 if(!card||!sheet)return;
 const live=status?.online===true;
 const state=live?'已连 · '+status!.ms+'ms':!registered&&device?'待认领':busy?'连接中':'未连接';
 const time=last?new Date(last.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'暂无';
 card.classList.toggle('linked',live);
 card.querySelector('strong')!.textContent=state+' ›';
 card.querySelector('small')!.textContent='最近同步 · '+time;
 sheet.querySelector('output')!.textContent=error||state;
 sheet.querySelector('p')!.textContent=last?last.count+' 个账号 · '+last.jobs.length+' 条任务 · '+time:'尚未同步电脑快照';
 sheet.querySelector('code')!.textContent=device||'正在获取设备 ID';
 const retry=sheet.querySelector<HTMLButtonElement>('#recheck')!;
 retry.disabled=busy;retry.textContent=busy?'正在连接…':'重新连接';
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
   const next=await invoke<Status>('desk_request',{action:'sync'});
   if(!next||next.device!==device)throw Error();
   status=next;
   if(next.pending){
     delay=next.http===429?60000:next.http===400?120000:6000;
     error='等待本机开窗 · HTTP '+next.http+' · '+delay/1000+' 秒后重试';
   }else{
     registered=true;delay=60000;
     if(next.summary)last=next.summary;
     error=!next.online?'电脑服务离线':next.summary?'':'已连 · 快照未更新';
   }
 }catch(e){status=undefined;error=typeof e==='string'?e:'未连接，稍后自动重试';if(registered)delay=30000}
 finally{
   busy=false;paint();
   nextTry=Date.now()+(registered?0:delay);
   if(!document.hidden)timer=window.setTimeout(refresh,delay);
 }
}
export function bindLink(){
 if(!started){
   started=true;void refresh();
   document.addEventListener('visibilitychange',()=>void refresh());
 }
 const sheet=document.querySelector<HTMLDialogElement>('#link-sheet');
 const card=document.querySelector<HTMLButtonElement>('.tide-device');
 if(!sheet||!card)return;
 paint();
 card.onclick=()=>{sheet.querySelector<HTMLDetailsElement>('#identity')!.open=!registered;sheet.showModal()};
 sheet.onclick=e=>{if(e.target===sheet&&e.clientY<sheet.getBoundingClientRect().top)sheet.close()};
 sheet.querySelector<HTMLButtonElement>('#recheck')!.onclick=()=>void refresh();
 const copy=sheet.querySelector<HTMLButtonElement>('#copy-device')!;
 copy.onclick=async()=>{
   if(!device)return;
   try{await navigator.clipboard.writeText(device);copy.textContent='已复制设备 ID'}
   catch{copy.textContent='请长按上方 ID 复制'}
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
