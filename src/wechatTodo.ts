import type { WechatRole, WechatTodoItem as Item, WechatTodoOption as Choice, WechatTodoSnapshot as Snapshot, TodoAction } from "./types";

export const roles:WechatRole[]=["primary","secondary"];
export const actions:Record<TodoAction,string>={send:"发送",ignore:"忽略",defer:"延后",resume:"恢复",regenerate:"重新生成",profile:"更新档案",pin:"置顶",continuous:"持续聊",proactive:"发送消息"};
export const presets=["更简短","更热情","更冷淡克制","更幽默","更正式","更亲昵","追问推进","答应下来","委婉拒绝","拖延一下","换个话题","带表情包感"];

export function imageData(v?:string) {
  return typeof v==="string" && v.length<=240000 && /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[a-z0-9+/]+=*$/i.test(v)?v:"";
}
export function validOptions(values:Choice[], assistant=false) {
  return Array.isArray(values) && values.length<4 && values.length>=(assistant?1:3) && values.every((c,i)=>c?.key==="ABC"[i] &&
    Array.isArray(c.bubbles) && c.bubbles.length>0 && c.bubbles.length<=5 &&
    c.bubbles.every((s:string)=>typeof s==="string" && s.trim() && [...s].length<=180) &&
    (!c.sticker || typeof c.sticker.id==="string" && !!c.sticker.id && !!imageData(c.sticker.preview)) &&
    (!c.stickerSuggestion || (!c.stickerSuggestion.id || /^[a-f0-9]{32}$/.test(c.stickerSuggestion.id)) && !!imageData(c.stickerSuggestion.preview)));
}
export function checkedSnapshot(raw:Snapshot):Snapshot {
  const invalid=()=>{throw Error("快照内容异常，请刷新")};
  if(!raw || !["wechat-todo/v3","wechat-todo-readonly/v2"].includes(raw.contract) ||
      !Number.isSafeInteger(raw.sourceAtMs) || raw.sourceAtMs<=0 || raw.sourceAtMs>Date.now()+60000 ||
      !["complete","partial","read_failed","stale"].includes(raw.completeness) ||
      !Array.isArray(raw.items) || raw.items.length>5000) invalid();
  const accounts=raw.accounts??[];
  if(!Array.isArray(accounts) || !accounts.every(a=>roles.includes(a?.accountRole) &&
      (a.displayName==null||typeof a.displayName==="string")) ||
      new Set(accounts.map(a=>a.accountRole)).size!==accounts.length) invalid();
  const keys=new Set<string>();
  for(const row of raw.items){
    if(!row || ![...roles,"unknown"].includes(row.accountRole) || typeof row.rowKey!=="string" ||
       !row.rowKey.startsWith(row.accountRole+":") || keys.has(row.rowKey) || !row.itemVersion ||
       typeof row.itemVersion!=="string" || !["open","deferred","continuous","live"].includes(row.state) ||
       row.contactKey!=null&&typeof row.contactKey!=="string" ||
       [row.continuousChat,row.pinned,row.liveOnly,row.continuityOnly].some(v=>v!=null&&typeof v!=="boolean") ||
       row.displayName!=null&&typeof row.displayName!=="string" ||
       row.topic!=null&&typeof row.topic!=="string" ||
       [row.messages,row.context].some(list=>list!=null && (!Array.isArray(list)||!list.every(m=>m &&
         typeof m.text==="string" && typeof m.kind==="string" && ["in","out"].includes(m.direction)))) ||
       row.promotion!=null && typeof row.promotion!=="boolean" ||
       row.profile!=null&&(!Array.isArray(row.profile.memory)||!Number.isInteger(row.profile.version) ||
         typeof row.profile.style!=="string" || typeof row.profile.intimacy!=="string" ||
         row.profile.evidence!=null&&!Array.isArray(row.profile.evidence))) invalid();
    keys.add(row.rowKey);
    if(row.options && !validOptions(row.options,row.suggestionSource==="assistant"))row.options=[];
    if(row.assistantOptions&&!validOptions(row.assistantOptions,true))row.assistantOptions=[];
  }
  return {...raw,accounts,enabledActions:Array.isArray(raw.enabledActions)?raw.enabledActions:[]};
}

export function accountName(s:Snapshot,role:WechatRole) {
  const account=s.accounts.find(a=>a.accountRole===role);
  return account?.nameComplete===true?account.displayName?.trim()||"":"";
}
export function expires(s:Snapshot) {
  return Math.min(s.expiresAtMs??Infinity,(s.scanAtMinMs??s.sourceAtMs)+4500000,s.sourceAtMs+4500000);
}
export function quality(s:Snapshot, now=Date.now()):Snapshot["completeness"] {
  if(s.completeness==="read_failed")return "read_failed";
  if(s.completeness==="stale" || !Number.isFinite(expires(s)) || now>=expires(s))return "stale";
  if(!s.isCurrent||s.completeness!=="complete" || !s.countsComplete || s.counts?.total!==s.items.length ||
     s.items.some(r=>r.accountRole==="unknown") || roles.some(role=>!accountName(s,role) ||
       s.counts?.by_role && (s.counts.by_role[role]??0)!==s.items.filter(i=>i.accountRole===role).length)) return "partial";
  return "complete";
}
export function keyOf(r:Item) {return JSON.stringify([r.accountRole,r.rowKey,r.itemVersion])}
export const awaitingReply=(r:Item)=>r.state==="open"||r.state==="live";
const tier=(r:Item)=>awaitingReply(r)?r.pinned?0:1:r.state==="continuous"?2:3;
const latestAt=(r:Item)=>r.messages?.at(-1)?.atMs??r.waitingSinceMs??0;
export function itemsFor(s:Snapshot,role:WechatRole) {
  return s.items.filter(r=>r.accountRole===role).sort((a,b)=>
    tier(a)-tier(b)||
    (tier(a)===0||tier(a)===2?(b.messages?.at(-1)?.atMs??0)-(a.messages?.at(-1)?.atMs??0):0)||
    Number(!!a.promotion)-Number(!!b.promotion)||
    Math.min(2,Number(a.priority?.code??5))-Math.min(2,Number(b.priority?.code??5))||latestAt(b)-latestAt(a));
}
export function ready(s:Snapshot,r:Item,action:TodoAction){
  const state=quality(s);
  const scoped=s.actionScope==="row-v1";
  const rowSafe=state==="complete" || state==="partial" && scoped && s.completeness==="partial";
  const held=r.state==="continuous"&&r.continuityOnly===true&&r.continuousChat===true;
  const inbox=r.state==="live"&&r.liveOnly===true;
  const contact=!!r.contactKey?.trim()&&scoped;
  if((r.state==="continuous"&&!held)||(r.state==="live"&&!inbox))return false;
  if((held||inbox||action==="pin"||action==="continuous")&&!contact)return false;
  if(action==="proactive"&&!(held||inbox))return false;
  if(["send","ignore","defer"].includes(action)&&r.state!=="open")return false;
  if(action==="resume"&&r.state!=="deferred"||action==="regenerate"&&r.state==="deferred")return false;
  return rowSafe && s.contract==="wechat-todo/v3" &&
    s.enabledActions?.includes(action)===true && roles.includes(r.accountRole) && r.bindingComplete===true && !!r.displayName?.trim() &&
    s.items.some(x=>keyOf(x)===keyOf(r)&&x.contactKey===r.contactKey) &&
    (!scoped || (Date.now()-s.sourceAtMs<60000 && Array.isArray(r.enabledActions) && r.enabledActions.includes(action))) &&
    (!["send","proactive","regenerate"].includes(action) || r.messagesComplete===true && !!r.messages?.length &&
      !r.messages.some(m=>m.truncated || m.masked) && (held||r.messages.at(-1)?.direction==="in"));
}
export interface Operation {
  operationId:string;action:TodoAction;accountRole:WechatRole;rowKey:string;itemVersion:string;
  contactKey?:string;
  partialDelivery?:boolean;
  stickerPending?:boolean;
  textSubmitted?:boolean;
  inFlight?:boolean;
  createdAtMs:number;status:"pending"|"verified"|"unknown"|"stale"|"unavailable"|"rejected";
}
export type Receipt = Operation & {reason?:string;phase?:string;text_submitted?:boolean;options?:Choice[];optionsVersion?:string;profile?:Item["profile"];suggestionSource?:Item["suggestionSource"]};
export function matches(op:Operation,receipt:Receipt) {
  return receipt?.operationId===op.operationId && receipt.action===op.action &&
    receipt.rowKey===op.rowKey && receipt.itemVersion===op.itemVersion && receipt.accountRole===op.accountRole &&
    ["verified","unknown","rejected","unavailable","stale"].includes(receipt.status);
}
