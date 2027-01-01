const keys=["needs_action","in_progress","waiting","watching","done"];
export type Ticket={title:string;detail:string;owner?:string};
export type Blocker=Ticket&{id:number;version:number;status:string;accountCode:string;resolvedAt?:string;owner?:string};
export type ResolvedBlocker={id:number;title:string;detail?:string;accountCode?:string;owner?:string;resolvedAt:string};
export type Board={
 updatedAt:string;basics:Record<string,string>;agenda:{time:string;label:string}[];
 groups:{key:string;title:string;items:Ticket[]}[];serverVersion:number;blockers:Blocker[];
 resolvedRecent?:ResolvedBlocker[]
};
const TOMBSTONE_WINDOW_MS=14*24*60*60*1000;
function normalizeTitle(value:string){
 return String(value||"").toLowerCase().replace(/[\s\p{P}\p{S}]/gu,"");
}
function parseCstDate(value:unknown){
 if(!value)return null;
 if(value instanceof Date)return Number.isNaN(value.getTime())?null:value.getTime();
 const raw=String(value).trim();
 if(!raw)return null;
 if(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(raw)){
  const d=new Date(raw.replace(" ","T")+(raw.includes(":")&&raw.split(":").length===2?":00":"")+"+08:00");
  return Number.isNaN(d.getTime())?null:d.getTime();
 }
 const d=new Date(raw);
 return Number.isNaN(d.getTime())?null:d.getTime();
}
function lastVerifiedAt(detail:string){
 const m=/last_verified_at\s*[:：]?\s*(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)/i.exec(String(detail||""));
 return parseCstDate(m?.[1]);
}
function sameOwner(item:Ticket,row:{owner?:string;accountCode?:string}){
 const a=String(item.owner||"").trim().toUpperCase();
 const b=String(row.owner||row.accountCode||"").trim().toUpperCase();
 return !!a&&a===b;
}
function normalizeResolvedRecent(value:unknown):ResolvedBlocker[]{
 if(!Array.isArray(value))return [];
 return value.filter((x):x is ResolvedBlocker=>{
  if(!x||typeof x!=="object")return false;
  const r=x as ResolvedBlocker;
  return Number.isSafeInteger(r.id)&&!!r.title&&!!parseCstDate(r.resolvedAt);
 });
}
function dashWasReverifiedAfterResolve(item:Ticket,dashUpdatedAt:number|null,resolvedAt:number){
 if(!dashUpdatedAt||dashUpdatedAt<=resolvedAt)return false;
 const verified=lastVerifiedAt(item.detail||"");
 // Sharky rule: a newer snapshot only counts as intentional relisting when the
 // item's own verification time is also after resolution. Missing timestamp does
 // not prove relisting, so the exact title/owner tombstone may still suppress it.
 return !!verified&&verified>resolvedAt;
}
function suppressResolvedDashItems(
 groups:Board["groups"],
 openBlockers:Blocker[],
 resolvedRecent:ResolvedBlocker[],
 dashUpdatedAt:string,
 now:number
){
 const dashTime=parseCstDate(dashUpdatedAt);
 const candidates=resolvedRecent.filter(r=>{
  const at=parseCstDate(r.resolvedAt);
  return at!==null&&now-at<=TOMBSTONE_WINDOW_MS;
 });
 const openKeys=new Set(openBlockers
  .filter(b=>b.status==="open")
  .map(b=>`${String(b.owner||b.accountCode||"").trim().toUpperCase()}|${normalizeTitle(b.title)}`));
 const itemCounts=new Map<string,number>();
 for(const g of groups)for(const item of g.items){
  const key=`${String(item.owner||"").trim().toUpperCase()}|${normalizeTitle(item.title)}`;
  itemCounts.set(key,(itemCounts.get(key)||0)+1);
 }
 const candidateCounts=new Map<string,number>();
 const candidateByKey=new Map<string,ResolvedBlocker>();
 for(const r of candidates){
  const key=`${String(r.owner||r.accountCode||"").trim().toUpperCase()}|${normalizeTitle(r.title)}`;
  candidateCounts.set(key,(candidateCounts.get(key)||0)+1);
  if(!candidateByKey.has(key))candidateByKey.set(key,r);
 }
 return groups.map(g=>({...g,items:g.items.filter(item=>{
  const key=`${String(item.owner||"").trim().toUpperCase()}|${normalizeTitle(item.title)}`;
  if((itemCounts.get(key)||0)!==1||(candidateCounts.get(key)||0)!==1)return true;
  if(openKeys.has(key))return true;
  const resolved=candidateByKey.get(key);
  const resolvedAt=resolved?parseCstDate(resolved.resolvedAt):null;
  if(!resolved||resolvedAt===null||!sameOwner(item,resolved))return true;
  if(dashWasReverifiedAfterResolve(item,dashTime,resolvedAt))return true;
  return false;
 })}));
}
export function fleetMerge(prev:Board|undefined, next:Board, now=Date.now()){
 const invalid=()=>{throw Error("舰队数据不完整，请重新同步")};
 if(!next || !Number.isSafeInteger(next.serverVersion) || next.serverVersion<0 ||
   prev && next.serverVersion<prev.serverVersion || !Array.isArray(next.groups)||next.groups.length!==5 ||
   !Array.isArray(next.agenda)||!Array.isArray(next.blockers)||!next.updatedAt||!next.basics ||
   next.groups.some((g,i)=>g.key!==keys[i]||!g.title||!Array.isArray(g.items)||g.items.some(t=>!t.title)) ||
   next.agenda.some(a=>!a.time||!a.label)) invalid();
 const byId=new Map((prev?.blockers||[]).map(b=>[b.id,b]));
 for(const row of next.blockers){
   if(!Number.isSafeInteger(row.id)||!Number.isSafeInteger(row.version)||row.version>next.serverVersion||
      !["open","resolved"].includes(row.status))invalid();
   if(prev&&row.version<=prev.serverVersion)continue;
   const old=byId.get(row.id);
   if(!old||old.version<row.version)byId.set(row.id,row);
 }
 const mergedBlockers=[...byId.values()];
 const resolvedRecent=normalizeResolvedRecent(next.resolvedRecent??prev?.resolvedRecent);
 const groups=suppressResolvedDashItems(next.groups,mergedBlockers,resolvedRecent,next.updatedAt,now);
 return {...next,groups,resolvedRecent,blockers:mergedBlockers.filter(b=>b.status==="open").sort((a,b)=>b.version-a.version)};
}
export function agendaDays(board:Board,now=Date.now()){
 return ["今日","明日"].map((title,i)=>{
   const date=new Date(now+28800000+i*86400000).toISOString().slice(0,10);
   return {title,items:board.agenda.filter(a=>{
    const m=/^(?:(\d{4})-)?(\d{2}-\d{2})(?:$|[ T])/.exec(a.time);
    return m&&m[2]===date.slice(5)&&(!m[1]||m[1]===date.slice(0,4));
   })};
 });
}
