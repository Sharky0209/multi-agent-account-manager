import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import type {ManagerSnapshot} from "./types";
import type {DeskTask} from "./deskContract";

const prefix="sharky.wechat.";
const on=()=>localStorage.getItem(prefix+"island")!=="off";
const source=()=>localStorage.getItem(prefix+"focus")||"auto";
const jobs=new Map<string,{token:string;thread:string;stage:string;at:number}>();
const previous=new Map<string,string>();
let initialized=false,selected="",last:ManagerSnapshot|undefined,deskAt=0,workAt=0,workCount=0;
const quotaAt=new Map<string,number>();
let timer=0;
function refreshQuota(uuid:string,force=false){
 if(!force&&Date.now()-(quotaAt.get(uuid)||0)<60000)return;
 quotaAt.set(uuid,Date.now());
 const stamp=`sharky:quota:started:muse:${uuid}`;
 localStorage.setItem(stamp,String(Date.now()));
 void invoke<{accounts?:Array<{providerId:string;uuid:string;quotaDetail?:unknown}>}>("trigger_quota_sync",{account:{providerId:"muse",uuid},automatic:true})
  .then(s=>{if(s.accounts?.some(a=>a.providerId==="muse"&&a.uuid===uuid&&a.quotaDetail))localStorage.setItem(`sharky:quota:success:muse:${uuid}`,String(Date.now()));})
  .catch(()=>quotaAt.delete(uuid));
}
export function islandFocus(){
 const now=Date.now(),mode=source();
 const ordered=[...jobs].sort(([a,x],[b,y])=>Number(b===selected)-Number(a===selected)||y.at-x.at);
 if(mode==="auto"||mode==="muse"){
   for(const [,job] of ordered){
     if(job.stage==="done"&&now-job.at<30000)return "muse-done";
     if(job.stage==="running"||job.stage==="approval")return "muse-"+job.stage;
   }
 }
 if((mode==="auto"||mode==="codex")&&now-deskAt<30000)return "codex-done";
 if(mode==="work"&&now-workAt<60000)return "work";
 return "";
}
export const fleetPending=()=>workCount;
function changed(){
 document.dispatchEvent(new Event("sharky-activity"));
 clearTimeout(timer);timer=window.setTimeout(()=>document.dispatchEvent(new Event("sharky-activity")),30500);
}
export function workActivity(n:number){
 workAt=n<0?0:Date.now();workCount=Math.max(0,n);
 if(source()==="work")changed();
}
export function codexActivity(rows:DeskTask[]){
 for(const r of rows){
   if(!/codex/i.test(r.source))continue;
   const old=previous.get(r.id);
   previous.set(r.id,r.status);
   if(old&&old!=="done"&&r.status==="done"&&Math.abs(Date.now()-r.updatedAtMs)<120000){
     deskAt=Date.now();changed();
   }
 }
}
async function watch(uuid:string,thread:string){
 const job={thread,token:crypto.randomUUID(),at:0,stage:""};
 jobs.set(uuid,job);
 let delay=1500;
 while(jobs.get(uuid)===job&&!document.hidden){
   try{
    await invoke("muse_fleet",{action:"observe",uuid,payload:{token:job.token,thread}});
    break;
   }catch{
    if(jobs.get(uuid)!==job)break;
    if(job.stage){job.stage="";changed()}
    await new Promise(done=>window.setTimeout(done,delay));delay=Math.min(delay*2,30000);
   }
 }
}
function reconcile(){
 if(!last)return;
 const rows=last.accounts.filter(a=>a.providerId==="muse"&&a.authState==="authenticated");
 const active=last.activeAccount;
 const next=active?.providerId==="muse"?active.uuid:"";
 if(next!==selected){selected=next;if(next)refreshQuota(next)}
 const allowed=on()&&["auto","muse"].includes(source())&&!document.hidden;
 const wanted=new Map(rows.map(a=>[a.uuid,last!.cueDirectChats?.find(d=>d.providerId==="muse"&&d.accountUuid===a.uuid)?.threadUrl||""]));
 for(const [uuid,j] of jobs)if(!allowed||wanted.get(uuid)!==j.thread){
   jobs.delete(uuid);
   void invoke("muse_fleet",{uuid,action:"stop",payload:{token:j.token}}).catch(()=>{});
 }
 if(document.hidden)return;
 for(const [uuid,thread] of wanted){
   if(!quotaAt.has(uuid))refreshQuota(uuid);
   if(allowed&&!jobs.has(uuid))void watch(uuid,thread);
 }
 for(const uuid of quotaAt.keys())if(!wanted.has(uuid))quotaAt.delete(uuid);
}
export function bindActivity(state:ManagerSnapshot){
 if(document.documentElement.dataset.platform!=="ios")return;
 last=state;
 if(!initialized){
  initialized=true;
  void listen<{uuid:string;token:string;stage:string}>("muse-observed",({payload:p})=>{
    const job=jobs.get(p.uuid);if(!job||job.token!==p.token)return;
    if(p.stage===job.stage&&Date.now()-job.at<60000)return;
    job.stage=p.stage;job.at=Date.now();changed();
    if(p.stage==="done")refreshQuota(p.uuid,true);
  }).catch(()=>console.warn("Muse 状态不可用"));
  document.addEventListener("sharky-reply-changed",()=>{reconcile();changed()});
  window.setInterval(()=>{
    if(!document.hidden&&selected)refreshQuota(selected);
  },120000);
  document.addEventListener("visibilitychange",()=>{
    reconcile();if(!document.hidden){for(const uuid of quotaAt.keys())refreshQuota(uuid);changed()}
  });
 }
 reconcile();
}
