import {invoke} from '@tauri-apps/api/core';

type Summary={count:number;at:number};
type Status={online:boolean;ms:number;device:string;summary:Summary|null};
let status:Status|undefined, last:Summary|undefined, busy=false, started=false, error='';
export const linkPanel=`
<button type="button" class="hud-glass tide-device" aria-haspopup="dialog" aria-controls="link-sheet">
<span>SharkyDesk · DevSpace<small></small></span><strong>连接中</strong></button>
<dialog id="link-sheet" aria-labelledby="link-title">
<form method="dialog"><b id="link-title">SharkyLink · 自动直连</b><button aria-label="关闭">×</button></form>
<output role="status"></output>
<p></p><button type="button" class="hud-primary" id="recheck">重新连接</button>
<details><summary>连接详情</summary><small>固定 HTTPS 中继 · 设备授权</small><small id="link-detail"></small></details></dialog>`;

function paint(){
 const card=document.querySelector<HTMLButtonElement>('.tide-device');
 const sheet=document.querySelector<HTMLDialogElement>('#link-sheet');
 if(!card||!sheet)return;
 const live=status?.online===true;
 const state=live?'已连 · '+status!.ms+'ms':busy?'连接中':error.includes('认领')?'待认领':'未连接';
 const time=last?new Date(last.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'暂无';
 card.classList.toggle('linked',live);
 card.querySelector('strong')!.textContent=state+' ›';
 card.querySelector('small')!.textContent='最近同步 · '+time;
 sheet.querySelector('output')!.textContent=error||state;
 sheet.querySelector('p')!.textContent=last?'电脑账号摘要 · '+last.count+' 个账号 · '+time:'尚未同步电脑账号摘要';
 sheet.querySelector('#link-detail')!.textContent=status?'设备 '+status.device.slice(0,8)+' · '+status.ms+' ms':'由电脑预置授权或批准首次连接';
 const retry=sheet.querySelector<HTMLButtonElement>('#recheck')!;
 retry.disabled=busy;retry.textContent=busy?'正在连接…':'重新连接';
}
async function refresh(){
 if(busy||document.hidden)return;
 busy=true;error='';paint();
 try{
   const next=await invoke<Status>('desk_request');
   if(!next||typeof next.online!=='boolean')throw Error();
   status=next;
   if(next.summary)last=next.summary;
   else error=next.online?'已连 · 账号摘要未更新':'电脑服务离线';
 }catch(e){status=undefined;error=typeof e==='string'?e:'未连接，稍后自动重试'}
 finally{busy=false;paint()}
}
export function bindLink(){
 if(!started){
   started=true;
   void refresh();
   window.setInterval(()=>void refresh(),60000);
   document.addEventListener('visibilitychange',()=>void refresh());
 }
 const sheet=document.querySelector<HTMLDialogElement>('#link-sheet');
 const card=document.querySelector<HTMLButtonElement>('.tide-device');
 if(!sheet||!card)return;
 paint();
 card.onclick=()=>sheet.showModal();
 sheet.onclick=e=>{if(e.target===sheet&&e.clientY<sheet.getBoundingClientRect().top)sheet.close()};
 sheet.querySelector<HTMLButtonElement>('#recheck')!.onclick=()=>void refresh();
}
