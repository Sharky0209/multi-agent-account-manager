const keys=["needs_action","in_progress","waiting","watching","done"];
export type Ticket={title:string;detail:string;owner?:string};
export type Blocker=Ticket&{id:number;version:number;status:string;accountCode:string};
export type Board={
 updatedAt:string;basics:Record<string,string>;agenda:{time:string;label:string}[];
 groups:{key:string;title:string;items:Ticket[]}[];serverVersion:number;blockers:Blocker[]
};
export function fleetMerge(prev:Board|undefined, next:Board){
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
 return {...next,blockers:[...byId.values()].filter(b=>b.status==="open").sort((a,b)=>b.version-a.version)};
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
