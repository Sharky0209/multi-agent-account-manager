import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {escapeHtml} from "./i18n";
import {haptic} from "./ui/motion";
import {deskOnline} from "./ui/link";
import {installWechatBackSwipe} from "./wechatBackSwipe";
import {draftLabel,openReplySettings,closeReplySettings,replyRoute,autoDraft,islandEnabled,updateIsland,draftTarget,confirmSharedDraft,showDraftActivity} from "./wechatReplySettings";
import type {WechatRole as Role, WechatTodoSnapshot as Snapshot, WechatTodoItem as Item, WechatTodoOption as Option, TodoAction as Action} from "./types";
import {accountName, actions, awaitingReply, checkedSnapshot, expires, imageData, itemsFor, keyOf, matches, presets, quality, ready, roles, validOptions, type Operation, type Receipt} from "./wechatTodo";

type Draft={text:string;instruction:string;edited?:string};
type Follow={key:string;name:string;text:string;due:number};
type ContinuousPolicy={draftOnly:boolean;maxRounds:number;start:string;end:string;stickers:boolean;useMemory:boolean};
type Local={drafts:Record<string,Draft>;log:Operation[];follow:Follow[];autoNext:boolean;directions:Record<string,number>;promotionOverrides?:Record<string,boolean>;
  bubbleCounts:Record<string,number>;continuous?:Record<string,ContinuousPolicy>;onDevice?:Record<string,Choice>};
type Cache={source:"none"|"sync"|"desk";snapshot?:Snapshot;local?:Partial<Local>};
type Pane="list"|"detail"|"profile"|"again"|"confirm"|"defer"|"log"|"follow"|"zoom"|"continuous-settings";
type Choice={options:Option[];version:string;source?:Item["suggestionSource"];phone?:boolean;label?:string};
let draftingOnPhone=false,pairedCache=false;
const blank=():Local=>({drafts:{},log:[],follow:[],autoNext:true,directions:{},bubbleCounts:{},promotionOverrides:{},continuous:{}});
let user=blank(), snapshot:Snapshot|undefined, live=false, loaded=false, busy=false, reading=false;
let screen:HTMLDialogElement|undefined, pane:Pane="list", role:Role="primary", key="", filter="", text="", selected="", message="", issue="", storageIssue="";
let stamp=0, refreshTimer=0, saveTimer=0, draftQueue=Promise.resolve(true), first=true;
let pending: {action:Action;body:Record<string,unknown>; key:string;name:string;recipient:string;version?:string}|undefined;
let history:Choice[]=[], round=0, directions:string[]=[], zoom="", pinned=false, useMemory=true;
let regenerationSource:"brain"|"assistant"="assistant";
let priorPane:Pane="list", listTop=0, recording:{abort:()=>void}|undefined;
let logOrigin:Pane|undefined, threadTop:number|undefined;
const polling=new Set<string>();
let quickOperation="", readId=0;
let chatIntent:"start"|"followup"="followup";
const sending=(action:Action)=>action==="send"||action==="proactive";
const deliveryAction=(r:Item)=>r.state==="continuous"||r.state==="live"?"proactive":"send";
const flagAction=(action:Action)=>action==="pin"||action==="continuous";
const contactScope=(r:Item)=>JSON.stringify([r.accountRole,r.contactKey||r.rowKey]);
const continuousKey=(r:Item)=>contactScope(r);
const policyFor=(r:Item):ContinuousPolicy=>user.continuous?.[continuousKey(r)]||{draftOnly:false,maxRounds:0,start:"00:00",end:"23:59",stickers:true,useMemory:true};
function policyAllows(r:Item){
  if(!isContinuous(r))return true;
  const p=policyFor(r),now=new Date(),mins=now.getHours()*60+now.getMinutes(),parse=(v:string)=>{const [h,m]=v.split(":").map(Number);return h*60+m};
  const start=parse(p.start),end=parse(p.end),within=start<=end?mins>=start&&mins<=end:mins>=start||mins<=end;
  return within&&!p.draftOnly&&(p.maxRounds<=0||user.log.filter(o=>o.contactKey===r.contactKey&&sending(o.action)&&o.status==="verified"&&Date.now()-o.createdAtMs<86400000).length<p.maxRounds);
}
const draftKey=(r:Item)=>r.contactKey?"thread:"+contactScope(r):keyOf(r);
const isPinned=(r:Item)=>r.pinned===true;
const isContinuous=(r:Item)=>r.continuousChat===true;
const isPromotion=(r:Item)=>r.promotion===true||user.promotionOverrides?.[keyOf(r)]===true;
function bubbleCount(r:Item){
  const count=user.bubbleCounts[contactScope(r)];
  return Number.isInteger(count)&&count>=1&&count<=5?count:0;
}
function setReceiptState(op:Operation,result:Receipt){
  op.status=result.status;
  op.stickerPending=result.reason==="sticker_pending";
  op.partialDelivery=op.stickerPending||result.reason==="partial_delivery"||result.reason==="sticker_failed";
}
const time=(v?:number|null)=>v?new Date(v).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false}):"时间待核对";
const esc=(v:unknown)=>escapeHtml(String(v??""));
const label=(r:Role)=>snapshot&&accountName(snapshot,r)|| (r==="unknown"?"归属待核对":"微信名未读到");
const button=(id:string, value:string, extra="")=>`<button type="button" data-todo="${id}" ${extra}>${value}</button>`;
const input=(id:string,value:string,hint:string,max=600)=>`<textarea rows="2" data-field="${id}" aria-label="${hint}" placeholder="${hint}" maxlength="${max}">${esc(value)}</textarea>`;
const local=<T>(action:string,payload?:unknown)=>invoke<T>("wechat_todo_local",{action,payload});
const remote=<T>(action:string,payload?:unknown)=>invoke<T>("desk_request",{action:"wechat-"+action,payload});
const row=()=>snapshot?.items.find(i=>keyOf(i)===key);
const unresolved=(op:Operation)=>op.status==="pending"||op.status==="unknown";
function pendingText(r:Item){
  const op=user.log.find(o=>o.accountRole===r.accountRole&&o.rowKey===r.rowKey&&o.itemVersion===r.itemVersion&&unresolved(o));
  if(op?.textSubmitted)return "电脑已接收 · 回读中";
  return op?.action==="send"||op?.action==="proactive"?"发送核对中":op?.action==="ignore"?"忽略同步中":op?.action==="regenerate"?"建议生成中":op?.action==="profile"?"档案保存中":op?"操作核对中":"待核实";
}
const blocked=(r:Item,action?:Action)=>user.log.some(op=>op.accountRole===r.accountRole&&
  (op.rowKey===r.rowKey||!!r.contactKey&&op.contactKey===r.contactKey&&sending(op.action))&&
  (!sending(op.action)||op.itemVersion===r.itemVersion&&(!action||sending(action)))&&
  (op.action!=="ignore"||op.itemVersion===r.itemVersion)&&
  (!flagAction(op.action)||op.action===action&&op.itemVersion===r.itemVersion)&&
  (op.action!=="regenerate"||action==="regenerate"&&op.itemVersion===r.itemVersion&&Date.now()-op.createdAtMs<120000)&&
  (unresolved(op)||op.status==="verified" && op.itemVersion===r.itemVersion && ["send","proactive","ignore","defer","resume"].includes(op.action)));
const can=(r:Item,action:Action)=>!!snapshot&&live&&!busy&&!blocked(r,action)&&ready(snapshot,r,action);
const stage=()=>!snapshot?"":quality(snapshot);
const rows=()=>snapshot?itemsFor(snapshot,role).filter(r=>!ignored(r)):[];
const fallback="暂时无法同步微信待办";
const phoneKey=(r:Item)=>JSON.stringify([r.accountRole,r.contactKey,r.itemVersion]);
const phoneChoice=(r:Item)=>user.onDevice?.[phoneKey(r)];
const canDraftHere=(r:Item)=>!!(pairedCache&&snapshot&&r.contactKey&&r.bindingComplete&&r.messages?.length&&
  r.state!=="deferred"&&r.accountRole!=="unknown"&&!r.messages.some(m=>m.masked||m.truncated)&&
  r.messages.some(m=>m.text.trim()||m.preview)&&snapshot.items.some(i=>keyOf(i)===keyOf(r)&&i.contactKey===r.contactKey));
const canGenerate=(r:Item,route=replyRoute())=>route==="brain"?!busy&&canDraftHere(r):can(r,"regenerate");
function draftBody(c:Option,entry:Choice){
  return entry.phone?{choice:"D",draftOrigin:"brain",bubbles:c.bubbles}:
    {choice:c.key,optionsVersion:entry.version,bubbles:c.bubbles,stickerId:c.sticker?.id};
}
function syncIssue(e:unknown){
  const err=String(e);
  if(/401|403|认领|绑定/.test(err))return "请核对本机与电脑的设备绑定";
  if(/429/.test(err))return "待办刷新频繁，稍后自动更新";
  if(/503|读取失败/.test(err))return "电脑待办读取失败，已保留上次内容";
  if(/缓存|快照|写入/.test(err))return "待办数据未更新，已保留上次内容";
  if(/超时|未响应/.test(err))return "微信待办刷新超时，稍后自动更新";
  return deskOnline()?"电脑已连接，微信待办暂未更新":fallback;
}
function face(name:string,src?:string){
  const data=imageData(src);
  return `<i class="wx-face" aria-hidden="true">${esc([...name][0]||"？")}${data?`<img src="${data}" alt="">`:""}</i>`;
}
function avatar(s:Snapshot,r:Role){
  return face(label(r),s.accounts.find(a=>a.accountRole===r)?.avatar);
}
function contact(r:Item){
  return face(r.displayName||"",r.bindingComplete?r.avatar:undefined);
}
function hideBrokenAvatar(e:Event){
  if(e.target instanceof HTMLImageElement && e.target.closest("i"))e.target.remove();
}
function status(){
  if(!snapshot)return reading?"正在读取待办":issue||fallback;
  if(stage()==="read_failed")return "读取失败 · 数量未知";
  if(stage()==="stale")return "已过期 · "+time(snapshot.sourceAtMs);
  if(!live)return (deskOnline()?"电脑已连接 · 上次同步 ":"离线缓存 · ")+time(snapshot.sourceAtMs);
  if(stage()==="partial"){
    const offline=snapshot.accounts.filter(a=>a.online===false).map(a=>label(a.accountRole));
    return (offline.length?offline.join("、")+" 离线 · 显示已同步消息":"部分待办未核齐")+" · "+time(snapshot.sourceAtMs);
  }
  return "已同步 · "+time(snapshot.sourceAtMs);
}
function accounts(){
  const s=snapshot;
  if(!s||stage()==="read_failed")return "";
  const list=roles.concat(s.items.some(r=>r.accountRole==="unknown")?["unknown"]:[]);
  return list.map(r=>{
    const items=itemsFor(s,r).filter(i=>!ignored(i)), count=items.filter(awaitingReply).length;
    const urgent=items.filter(i=>!i.promotion&&awaitingReply(i)&&Number(i.priority?.code)===0).length;
    const promos=items.filter(i=>isPromotion(i)&&awaitingReply(i)).length;
    const delayed=items.filter(i=>i.state==="deferred").length, kept=items.filter(isContinuous).length;
    const detail=[s.accounts.find(a=>a.accountRole===r)?.online===false?"微信离线":"",urgent?urgent+" 紧急":"",delayed?delayed+" 延后":"",kept?kept+" 持续聊":"",promos?promos+" 推广":"",!accountName(s,r)?"信息不完整":""].filter(Boolean).join(" · ");
    return button("account",`${avatar(s,r)}<span>${esc(label(r))}${detail?`<small>${detail}</small>`:""}</span><strong>${count||(stage()==="complete"&&live?"0":"—")}</strong><b>›</b>`,`class="wx-account" data-role="${r}"`);
  }).join("");
}
function summary(){
  const n=user.follow.filter(f=>f.due<=Date.now()).length, un=user.log.filter(o=>unresolved(o)&&o.action!=="ignore").length;
  const missing=snapshot?.items.filter(i=>i.bindingComplete!==true).length??0;
  return `<div class="wx-top"><h3>微信待办</h3>${button("settings","回复设置")}${button("refresh",reading?"读取中…":"刷新",reading?"disabled":"")}</div>
    <div class="wx-sub" role="status">${esc(status())}</div>
    ${missing?`<small class="wx-warn">${missing} 条待核对归属，暂不可操作</small>`:""}
    ${issue&&snapshot?`<p class="wx-warn">${esc(issue)}</p>`:""}
    ${accounts()||button("connect","查看连接 ›")}
    ${(un||user.follow.length||user.log.length)?button("log",[n?n+" 项到期":"",un?un+" 项待核实":"","跟进与操作记录 ›"].filter(Boolean).join(" · ")):""}`;
}
export function renderWechatTodoWorkSection(){
  return `<section class="tide-section hud-glass wechat-todo-section" aria-label="微信待办">${summary()}</section>`;
}
function save(){
  clearTimeout(saveTimer);saveTimer=0;
  const data=structuredClone(user);
  draftQueue=draftQueue.then(async()=>{
    try{
      if(await local("save",data)!==true)throw Error("未确认写入");
      storageIssue="";return true;
    }catch{storageIssue="本机保存失败，草稿仅本次有效";return false}
  });
  return draftQueue;
}
function repaint(skipDialog=false){
  const root=document.querySelector<HTMLElement>(".wechat-todo-section");
  if(root)root.innerHTML=summary();
  if(screen?.open&&!skipDialog){
    if(screen.querySelector("textarea:focus,input:focus,select:focus") && row() && !busy && !message){
      const info=screen.querySelector(".wx-hint");if(info)info.textContent=issue||storageIssue||status();
      return;
    }
    paint(true);
  }
}
function typing(){
  return !!recording||!!screen?.querySelector("textarea:focus,input:focus,select:focus");
}
function livePane(){
  return screen?.open&&(pane==="detail"||pane==="list");
}
function schedule(){
  clearTimeout(refreshTimer);
  if(document.hidden||!document.querySelector(".wechat-todo-section"))return;
  const left=snapshot?expires(snapshot)-Date.now():0;
  if(listening&&cursor)return;
  const delay=30000;
  refreshTimer=window.setTimeout(()=>{
    if(left>0&&snapshot&&Date.now()>=expires(snapshot))repaint();
    if(screen?.open&&(!livePane()||typing())){schedule();return}
    void refresh();
  },left>0?Math.min(left+50,delay):delay);
}
function followContact(previous:Item|undefined){
  if(!previous?.contactKey)return;
  const matching=snapshot?.items.filter(i=>i.accountRole===previous.accountRole&&i.contactKey===previous.contactKey);
  if(matching?.length===1)return matching[0];
}
function reconcileCurrent(previous:Item|undefined){
  if(!key||!snapshot||stage()==="read_failed")return;
  const current=row();
  if(!current||previous?.contactKey&&current.contactKey!==previous.contactKey){
    pending=undefined;history=[];selected="";zoom="";
    const replacement=followContact(previous);
    if(replacement){
      resetThread(replacement);
      if(pane!=="log")pane="detail";
      message="会话已更新，请核对最新消息";
    }else{
      key="";
      if(pane!=="log")pane="list";
      message="这条待办已更新";
    }
  }else if((current.optionsVersion??"")!==(previous?.optionsVersion??"")||
           previous?.profile?.version!==current.profile?.version||
           pending&&(pending.recipient!==current.displayName||pending.name!==label(role))){
    history=originalChoices(current);round=Math.max(0,history.length-1);
    if(selected!=="D")selected="";
    pending=undefined;
    if(pane==="confirm")pane="detail";
    message="内容已更新，请重新选择";
  }
}
let listening=false, cursor="",wakePending=false,wakeTimer=0;
function drainWake(){
  if(!wakePending||document.hidden)return;
  if(busy||reading||typing()||(screen?.open&&!livePane())){
    clearTimeout(wakeTimer);wakeTimer=window.setTimeout(drainWake,300);return;
  }
  wakePending=false;
  void refresh(false,true,true);
}
async function subscribe(){
  if(listening||document.hidden)return;
  listening=true;
  let backoff=1000;
  try{
    while(!document.hidden){
      try{
        const event=await remote<{cursor:string;changed:boolean;receipts?:Receipt[]}>("events",{cursor});
        if(!event||typeof event.changed!=="boolean"||!/^[a-f0-9-]{36}$/.test(event.cursor))throw Error("事件响应无效");
        if(document.hidden)break;
        for(const receipt of event.receipts||[]){
          const op=user.log.find(item=>item.operationId===receipt.operationId);
          if(op&&unresolved(op)){
            if(receipt.phase==="text_submitted"&&receipt.text_submitted===true){
              op.status="unknown";op.inFlight=true;op.textSubmitted=true;
              message="电脑已接收，正在核验微信回执";
              await save();repaint();continue;
            }
            await finish(op,receipt);
            if(op.status==="verified"&&sending(op.action)&&sameCard(op)){
              key="";pane="list";message="发送结果已确认";
            }
            repaint();
          }
        }
        if(event.changed||!snapshot||!live||Date.now()-snapshot.sourceAtMs>=35000){
          wakePending=true;drainWake();
        }
        cursor=event.cursor;backoff=1000;
      }catch(err){
        cursor="";
        if(/401|403|认领|404/.test(String(err)))break;
        if(live){issue="实时通道中断，正在重连";repaint()}
        await new Promise(done=>setTimeout(done,backoff));backoff=Math.min(15000,backoff*2);
      }
    }
  }finally{listening=false}
}
async function refresh(force=false,fromDesk=false,woken=false){
  if((reading&&!force)||busy||document.hidden||(!fromDesk&&!document.querySelector(".wechat-todo-section")))return;
  const id=++readId;
  const streamed=!!livePane(), focus=row()?.contactKey??"";
  const stale=()=>readId!==id||busy||document.hidden||streamed&&!force&&(!livePane()||typing());
  reading=true;
  let skipDialog=false;
  try{
    if(!loaded||force){
      const data=await local<Cache>("read");
      if(stale())return;
      if(!loaded){
        user={...blank(),...data.local};
        for(const op of user.log)watchReceipt(op);
      }
      loaded=true;
      if(!snapshot&&data.snapshot){
        snapshot=checkedSnapshot(data.snapshot);
        pairedCache=data.source==="desk";
      }
      if(!live)repaint();
    }
    const incoming=checkedSnapshot(await remote<Snapshot>("snapshot",streamed||woken?{live:true,focus}:undefined));
    if(stale())return;
    if(incoming.completeness==="read_failed")throw Error("电脑读取失败");
    if(snapshot && incoming.sourceAtMs<snapshot.sourceAtMs)return;
    const current=pairedCache&&snapshot&&snapshot.sourceAtMs===incoming.sourceAtMs&&JSON.stringify(snapshot)===JSON.stringify(incoming)
      ?snapshot:checkedSnapshot(await local<Snapshot>("cache",incoming));
    if(stale())return;
    if(current.sourceAtMs<incoming.sourceAtMs)throw Error("快照版本落后");
    const previous=row();
    const same=live&&stage()===quality(current)&&!issue&&snapshot&&
      JSON.stringify(snapshot.accounts)===JSON.stringify(current.accounts)&&
      JSON.stringify(pane==="list"?snapshot.items:previous)===JSON.stringify(pane==="list"?current.items:current.items.find(i=>keyOf(i)===key));
    snapshot=current;live=true;pairedCache=true;issue="";
    reconcileIgnores();
    void subscribe();
    if(document.documentElement.dataset.platform==="ios"){
      void updateIsland(islandEnabled()&&stage()==="complete")
        .catch(()=>console.warn("微信实时活动暂不可用"));
    }
    const previousKey=key;
    reconcileCurrent(previous);
    skipDialog=!!(streamed&&!force&&same&&previousKey===key&&!message&&!user.log.some(o=>o.action==="ignore"));
  }catch(e){
    if(stale())return;
    const auth=/401|403|绑定|认领/.test(String(e));
    if(auth)pairedCache=false;
    live=!!(!auth&&deskOnline()&&!/offline|不可达|读取失败|503/.test(String(e))&&live&&snapshot&&Date.now()-snapshot.sourceAtMs<60000&&stage()!=="stale");
    issue=syncIssue(e);
  }finally{
    if(readId===id){
      reading=false;stamp=Date.now();repaint(skipDialog||!!(streamed&&!force&&(!livePane()||typing())));schedule();
    }
  }
}
const handle=(e:Event)=>{const target=e.target instanceof Element?e.target.closest<HTMLButtonElement>("[data-todo]"):null;if(target&&!target.disabled)void click(target)};
// Share SharkyLink's existing foreground refresh, including outside the WORK tab.
window.addEventListener("sharky-desk-ready",()=>{
  if((!live||issue||!document.querySelector(".wechat-todo-section"))&&Date.now()-stamp>=5000&&!typing())void refresh(false,true);
});
export async function openWechatTodoContact(contactKey:string){
  show("list");
  await refresh(true);
  const found=snapshot?.items.find(i=>i.contactKey===contactKey&&!ignored(i));
  if(found){resetThread(found);show("detail");}
  else {message="这条新消息已经更新，请从列表选择";show("list");}
}
export function bindWechatTodo(){
  const root=document.querySelector<HTMLElement>(".wechat-todo-section");
  if(first){
    first=false;
    document.addEventListener("sharky-reply-changed",()=>repaint());
    document.addEventListener("visibilitychange",()=>{
      if(document.hidden){cursor="";recording?.abort();live=false;clearTimeout(refreshTimer);if(saveTimer)void save()}
      else void refresh(true);
    });
    void listen("wechat-todo-changed",()=>void refresh(true)).catch(()=>{issue="同步通知不可用，请手动刷新"});
    void listen("wechat-todo-error",()=>{live=false;issue="快照校验失败";repaint()}).catch(()=>{issue="同步通知不可用，请手动刷新"});
  }
  if(!root){clearTimeout(refreshTimer);return;}
  root.onclick=handle;
  root.addEventListener("error",hideBrokenAvatar,true);
  if(Date.now()-stamp>15000)void refresh();else schedule();
}
function visibleItems(){
  const today=new Date();today.setHours(0,0,0,0);
  return rows().filter(r=>{
    const at=r.messages?.at(-1)?.atMs??r.waitingSinceMs??0;
    const matchesFilter=!filter||filter==="open"&&awaitingReply(r)||filter==="continuous"&&isContinuous(r)||filter==="important"&&!isPromotion(r)&&Number(r.priority?.code??5)<=1||filter==="suggested"&&(!!r.options?.length||!!r.assistantOptions?.length)||filter==="confirm"&&user.log.some(o=>o.rowKey===r.rowKey&&o.accountRole===r.accountRole&&o.itemVersion===r.itemVersion&&unresolved(o))||filter==="today"&&at>=today.getTime()||filter==="promotion"&&isPromotion(r)||r.state===filter;
    return matchesFilter&&[r.displayName,r.topic,...(r.messages??[]).map(m=>m.text)].join(" ").toLowerCase().includes(text.trim().toLowerCase());
  });
}
function listBody(){
  const items=visibleItems();
  if(!items.length)return `<div class="wx-empty">${text||filter?"没有匹配项":stage()==="complete"&&live?"当前已全部处理完毕":"没有可显示的记录，数量待核对"}</div>`;
  return items.map((i,n)=>{
    const state=i.state==="continuous"?"已回复":i.state==="live"?"新消息":i.state==="deferred"?"延后至 "+time(i.wakeAtMs):isPromotion(i)?"疑似推广":i.priority?.label||"优先级待核对";
    const attrs=`data-index="${n}" data-card="${esc(keyOf(i))}"`;
    const extra=blocked(i)?pendingText(i):user.drafts[draftKey(i)]?.text?"草稿":i.state==="continuous"?"已回复":isContinuous(i)?"持续聊":"";
    return `<article class="wx-row${isPinned(i)&&awaitingReply(i)?" wx-priority":""}">${button("item",`${contact(i)}<span><b>${esc(i.displayName||"联系人待核对")}</b><em>${esc(extra||state)}</em></span>
      <small>${esc(isPromotion(i)?"推广消息 · 低优先级":i.topic||"待复核")}</small>
      <span class="wx-meta">${isPinned(i)&&awaitingReply(i)?"置顶 · ":""}${esc(time(i.messages?.at(-1)?.atMs??i.waitingSinceMs))} · ${i.messages?.length||"—"} 条消息${i.messagesComplete===false?" · 内容不全":""}</span>`,`${attrs} class="wx-open"`)}
      <span class="wx-row-actions">
        ${i.state==="continuous"?button("continue-chat","继续聊",attrs):i.state==="deferred"?button("row-resume","恢复提醒",`${attrs} ${can(i,"resume")?"":"disabled"}`):
          (i.state==="live"?"":button("row-ignore","忽略",`${attrs} aria-label="忽略此条待办" ${can(i,"ignore")?"":"disabled"}`))+
          button("quick","快速回复",`${attrs} aria-label="快速回复，默认选择第一条建议"`)}
      </span></article>`;
  }).join("");
}
function list(){
  const s=snapshot!;
  const tabs=roles.concat(s.items.some(i=>i.accountRole==="unknown")?["unknown"]:[]);
  return `<div class="wx-tools"><div class="wx-pills">${tabs.map(r=>button("account",avatar(s,r)+"<span>"+esc(label(r))+"</span> · "+(itemsFor(s,r).filter(i=>awaitingReply(i)&&!ignored(i)).length||(stage()==="complete"&&live?"0":"—")),`data-role="${r}" aria-pressed="${role===r}"`)).join("")}</div>
    <input aria-label="搜索联系人或消息" data-field="search" type="search" value="${esc(text)}" placeholder="搜索联系人、话题或消息">
    <div class="wx-line wx-filters">${[["","全部"],["open","待回复"],["important","重要"],["suggested","有建议"],["confirm","待确认"],["today","今天"],["continuous","持续聊"],["promotion","推广"]].map(([f,labelText])=>button("filter",labelText,`data-value="${f}" aria-pressed="${filter===f}"`)).join("")}${button("log","跟进记录")}</div></div>
    <div class="wx-scroll wx-items">${listBody()}</div>`;
}
function media(src?:string){
  const data=imageData(src);
  return data?button("zoom",`<img src="${data}" alt="查看图片" loading="lazy">`,'class="wx-photo"'):"";
}
function bubbles(messages:Item["messages"]){
  return (messages??[]).map(m=>{
      const kind=({voice:m.text&&!m.text.includes("未转写")?"语音 · 转写":"语音 · 未转写",image:m.preview?"图片":"图片 · 原图不可见",video:"视频",sticker:"表情",file:"附件",text:""})[m.kind];
      return `${m.gapBefore?'<div class="wx-gap">前后间隔超过一小时</div>':""}<div class="wx-msg ${m.direction==="out"?"wx-out":""}">
        <time>${m.direction==="out"?"我 · ":""}${esc(time(m.atMs))}</time>
        <div>${kind?`<small>${esc(kind)}</small>`:""}${media(m.preview)}${m.preview&&/^\[(图片|表情包|动画表情)\]$/.test(m.text)?"":esc(m.text)}${m.truncated?"…（内容有截断）":""}</div></div>`;
    }).join("");
}
function body(r:Item){
  const prior=r.bindingComplete?r.context:undefined;
  const info=prior?.length?`前文 ${prior.length} 条${r.contextComplete===false?" · 部分缺失":""}`:r.contextComplete?"没有更早的记录":"暂无可核实的前文";
  const lastInbound=[...(r.messages??[])].reverse().find(m=>m.direction==="in");
  const brief=lastInbound?.text&&lastInbound.text.length>90?lastInbound.text.slice(0,90)+"…":lastInbound?.text||"暂无可读的新消息";
  const source=r.suggestionSource&&r.suggestionSource!=="none"?({assistant:"电脑助手",brain:"内置大脑",rules:"本地规则"} as Record<string,string>)[r.suggestionSource]||r.suggestionSource:"暂无建议";
  return `<div class="wx-scroll wx-messages" tabindex="0">
    <section class="wx-context-summary" aria-label="会话摘要"><div><b>当前要回应</b><span>对方说 ${esc(brief)}</span></div><div><b>上下文</b><span>${esc(info)} · ${r.messages?.at(-1)?.direction==="out"?"上一轮已回复":"等待回复"}</span></div><div><b>联系人风格</b><span>${esc(r.profile?.style||"尚未形成")}${r.profile?.memory?.length?` · ${r.profile.memory.length} 条记忆`:""}</span></div><small>建议来源 · ${esc(source)}</small></section>
    ${bubbles(prior)}
    <div class="wx-round"><small>${info}</small><b>${r.state==="continuous"?"已回复 · 持续聊":r.state==="live"?"实时新消息":"本轮待回复"}</b></div>
    ${isPromotion(r)?'<small class="wx-promo">疑似活动推广 · 低优先级</small>':""}
    ${!r.messagesComplete?'<p class="wx-warn">本轮消息不完整，请在电脑查看</p>':""}
    ${bubbles(r.messages)||"<p>当前没有可读的原文</p>"}
  </div>`;
}
function originalChoices(r:Item){
  const choices:Choice[]=[];
  if(r.assistantOptionsVersion && r.assistantOptionsVersion!==r.optionsVersion && validOptions(r.assistantOptions??[],true))
    choices.push({options:r.assistantOptions!,version:r.assistantOptionsVersion,source:"assistant"});
  if(validOptions(r.options??[],r.suggestionSource==="assistant"))
    choices.push({options:r.options!,version:r.optionsVersion??"",source:r.suggestionSource});
  const device=phoneChoice(r);
  if(device?.phone&&validOptions(device.options))choices.push(device);
  return choices;
}
function draft(){const r=row();return (r&&user.drafts[draftKey(r)])??user.drafts[key]??{text:"",instruction:""}}
function choice(){return history[round]?.options.find(o=>o.key===selected)}
function compose(r:Item){
  const old=round!==history.length-1 && history[round]?.version!==r.assistantOptionsVersion;
  const c=choice(), owner=can(r,deliveryAction(r));
  const current=history[round],source=current?.source;
  const model=current?.phone?current.label||"内置大脑":source==="assistant"?"电脑助手":source==="dot"?"Dot":source==="api"?"API":source==="brain"?"内置大脑":source==="local"?"电脑模型":source==="rules"?"本地规则":"";
  const generate=canGenerate(r);
  const canChoose=generate||canDraftHere(r)||can(r,"regenerate");
  const brain=replyRoute()==="brain"?draftLabel():"";
  const offline=snapshot?.accounts.find(a=>a.accountRole===role)?.online===false;
  const withImages=brain==="Muse"&&r.messages?.some(m=>m.kind==="image"&&m.preview);
  const waiting=!brain&&user.log.find(op=>Date.now()-op.createdAtMs<120000&&op.action==="regenerate"&&op.rowKey===r.rowKey&&op.itemVersion===r.itemVersion&&unresolved(op));
  const selectedOk=(selected==="D"?draft().text.trim():c&&!old&&history[round]?.version);
  const disabled=!owner||!selectedOk||!policyAllows(r);
  const inFlight=user.log.some(op=>sending(op.action)&&op.accountRole===r.accountRole&&op.rowKey===r.rowKey&&op.itemVersion===r.itemVersion&&(op.status==="pending"||op.inFlight===true));
  if(inFlight) return `<section class="wx-send-progress" role="status"><b>发送处理中</b><span>消息已提交，结果会自动更新。你可以返回列表，期间不要重复发送。</span>${button("log","查看操作记录")}</section>`;
  return `<div class="wx-replies">
    <div class="wx-line">${button("fold",pinned?"展开建议":"回复建议 ⌄")}
      ${button("settings",model?model+" ›":brain?esc(brain)+" ›":"回复设置 ›",'aria-label="回复设置'+(model?"，来源 "+model:"")+'"')}
      ${button("again",r.state==="continuous"?"起草选项":bubbleCount(r)?bubbleCount(r)+" 气泡 ↻":"换一组 ↻",canChoose?"":"disabled")}</div>
    ${!pinned&&(history.length>1||source==="rules"||brain&&current)?`<div class="wx-line wx-versions">
      ${history.length>1?button("previous","‹",`aria-label="上一组" ${!round?"disabled":""}`)+`<small>${round+1}/${history.length}</small>`+button("next","›",`aria-label="下一组" ${round<history.length-1?"":"disabled"}`):""}
      ${source==="rules"||brain?button("model",brain?esc(brain)+" 生成建议":"用模型生成",generate?"":"disabled"):""}
    </div>`:""}
    ${pinned?"":`<div class="wx-choices">${current?current.options.map(o=>{
      return button("choose",`<b>${o.key}</b><span>${o.bubbles.map(b=>`<span>${esc(b)}</span>`).join("")}</span>
        ${o.sticker?`<img src="${imageData(o.sticker.preview)}" alt="附带表情包">`:imageData(o.stickerSuggestion?.preview)?`<span class="wx-suggested-sticker"><img src="${imageData(o.stickerSuggestion?.preview)}" alt="建议表情包"><small>建议搭配</small></span>`:""}`,`class="wx-choice" data-choice="${o.key}" aria-pressed="${selected===o.key}"`);
    }).join(""):`<div class="wx-generate"><small>${waiting?polling.has(waiting.operationId)?"正在等待电脑返回建议":"请在记录中核对生成结果":brain&&generate?(!live?"本机起草 · 根据上次同步的聊天":withImages?"旁聊将附本轮图片，最多 3 张":"使用手机已登录账号起草"):!live?"可切换至内置大脑起草":!r.messagesComplete?"本轮消息不完整":!generate?"暂不可生成，请刷新核对":r.promotion?"推广消息，可按需生成":r.state==="continuous"?"选择本次起草方式":withImages?"旁聊将附本轮图片，最多 3 张":"结合聊天记录起草回复"}</small>${r.state==="continuous"?intentButtons(generate):button("model",brain?esc(brain)+" 生成建议":"生成建议",generate?"":"disabled")}</div>`}
    ${button("custom",`<b>D</b><span>${draft().text&&selected!=="D"?esc(draft().text):"自己回复"}</span>`,`class="wx-choice" aria-pressed="${selected==="D"}"`)}
    </div>` }
    ${selected==="D"?`<div class="wx-field">${input("reply",draft().text,"输入回复，换行分气泡")}${button("voice","语音",'aria-label="语音输入回复"')}</div>`:
       c?button("edit",old?"引用旧稿为自定义回复":"编辑为自定义回复"):""}
    ${!owner?`<small>${blocked(r)?"请先核对原操作":!live?"可起草和复制，发送需同步最新消息":!r.messagesComplete?"原文未核齐，无法发送":offline?"这个微信号离线，可先起草，登录后再发":"请刷新核对最新消息后发送"}</small>`:""}
  </div>
  <footer>${r.state==="open"?button("ignore","忽略",can(r,"ignore")?"":"disabled")+button("defer","延后",can(r,"defer")?"":"disabled"):""}${button("send",r.state==="continuous"?"发送新消息":"发送",`class="wx-primary" ${disabled?"disabled":""}`)}${selectedOk?button("copy-reply","复制",'class="wx-secondary"'):""}</footer>`;
}
function intentButtons(enabled:boolean){
  return `<div class="wx-generator wx-intent" role="group" aria-label="起草方式">${["followup","start"].map((value,n)=>
    button("intent",n?"主动开聊":"补一句",`data-value="${value}" aria-pressed="${chatIntent===value}" ${enabled?"":"disabled"}`)).join("")}</div>`;
}
function stickerChoices(){
  const account=snapshot?.accounts.find(a=>a.accountRole===role);
  return account?.stickerStatus==="ready" && Array.isArray(account.stickerChoices)
    ?account.stickerChoices.filter(x=>/^[a-f0-9]{32}$/.test(x.id)&&imageData(x.preview)):[];
}
function stickerPicker(r:Item, id:unknown){
  const list=stickerChoices();
  const status=snapshot?.accounts.find(a=>a.accountRole===role)?.stickerStatus;
  if(r.profile?.stickerFrequency==="off")return "<small>联系人档案已关闭表情包</small>";
  if(!list.length)return status==="login"?"<small>这个微信号需要在电脑重新登录后才能发表情包，文字可单独发送。</small>":
    status?"<small>表情通道暂不可用，仍可发送文字。</small>":media(choice()?.sticker?.preview);
  const selected=list.find(x=>x.id===id);
  return `<section class="wx-stickers"><h3>搭配表情包</h3>
    ${button("sticker","只发文字",`aria-pressed="${!id}"`)}
    <div>${list.map(x=>button("sticker",`<img src="${imageData(x.preview)}" alt="${esc(x.label)}">`,`data-value="${x.id}" aria-pressed="${id===x.id}"`)).join("")}</div>
    ${selected?media(selected.preview):""}</section>`;
}
function details(r:Item){
  if(pane==="profile"){
    const p=r.profile;
    return `<div class="wx-scroll wx-form">
      ${button("contact-auto","此联系人自动回复　›",live&&r.contactKey?"":"disabled")}${isContinuous(r)?button("continuous-settings","持续聊设置　›"):""}
      <h3 data-profile-version="${p?.version??0}">联系人档案</h3><small>档案版本 ${p?.version??0} · 本人样本 ${Number(p?.sampleCount??0)} 条</small>
      <label>说话习惯${input("style",p?.style??"","称呼、语气或禁忌",500)}</label>
      <label>关系与分寸<input data-field="intimacy" maxlength="32" value="${esc(p?.intimacy==="unknown"?"":p?.intimacy)}" placeholder="手动设置优先"></label>
      <small>${esc(p?.evidence?.join(" · ")||"暂时没有足够的依据")}</small>
      <label>表情包频率<select data-field="frequency">${["less","more","off"].map((v,i)=>`<option value="${v}" ${p?.stickerFrequency===v?"selected":""}>${["少","多","关"][i]}</option>`).join("")}</select></label>
      <p>同一联系人至少间隔 5 分钟，保留电脑端更严格的限制。</p>
      <h3>近期记忆</h3><div class="wx-memory-actions">${button("memory-pause",p?.memoryPaused?"恢复学习":"暂停学习",`aria-pressed="${p?.memoryPaused===true}"`)}${button("memory-clear","清空记忆")}${button("style-reset","重置风格")}</div><small>${p?.memoryPaused?"已暂停自动学习":p?.memoryCleared?"记忆已清空，后续可重新积累":"仅在已核实发送或明确保存后学习"}</small>${p?.memory?.map(m=>`<p>${esc(m)}</p>`).join("")||"<p>暂无记录</p>"}
      ${p&&p.version>1&&can(r,"profile")?`<details><summary>回滚档案</summary><p>恢复到版本 ${p.version-1}，另存为一个新版本。</p>${button("rollback","确认恢复上一版")}</details>`:""}
    </div><footer>${button("save-profile",can(r,"profile")?"保存档案":"档案只读",`class="wx-primary" ${can(r,"profile")?"":"disabled"}`)}</footer>`;
  }
  if(pane==="continuous-settings"){
    const p=policyFor(r);
    return `<div class="wx-scroll wx-form"><h3>持续聊设置</h3><small>这些设置只作用于这个联系人，不会自动发送未经你确认的消息。</small><label>只生成不发送<input type="checkbox" data-field="continuous-draft" ${p.draftOnly?"checked":""}></label><label>每日最多主动消息<input data-field="continuous-max" type="number" min="0" max="30" value="${p.maxRounds}" placeholder="0 表示不限"></label><label>开始时间<input data-field="continuous-start" type="time" value="${p.start}"></label><label>结束时间<input data-field="continuous-end" type="time" value="${p.end}"></label><label>允许表情包<input type="checkbox" data-field="continuous-stickers" ${p.stickers?"checked":""}></label><label>使用联系人记忆<input type="checkbox" data-field="continuous-memory" ${p.useMemory?"checked":""}></label></div><footer>${button("continuous-save","保存设置",'class="wx-primary"')}</footer>`;
  }
  if(pane==="follow"){
    return `<div class="wx-scroll wx-form"><h3>添加跟进</h3>
      <small>仅保存在本机工作台，到期提醒自己，不会向联系人发送消息。</small>
      ${input("follow",r.topic??"","例如，明早确认资料是否收到",160)}
      <select data-field="due" aria-label="跟进时间"><option value="60">1 小时后</option><option value="1440" selected>明天此时</option><option value="4320">3 天后</option></select>
      </div><footer>${button("follow-save","加入跟进",'class="wx-primary"')}</footer>`;
  }
  if(pane==="again"){
    const buttons=Array.from(new Set([...(Array.isArray(r.directions)?r.directions:[]),...presets])).filter(v=>presets.includes(v));
    return `<section class="wx-scroll wx-form"><h3>本次用谁起草？</h3>
      <div class="wx-generator" role="group" aria-label="本次重新生成来源">
        ${button("source","电脑助手",`data-value="assistant" aria-pressed="${regenerationSource==="assistant"}"`)}
        ${button("source","内置大脑",`data-value="brain" aria-pressed="${regenerationSource==="brain"}"`)}
      </div>
      <div class="wx-generator-note"><small>仅本次生效 · ${useMemory?"使用当前联系人的记忆":"不使用联系人记忆"}</small>${button("memory-toggle",useMemory?"关闭记忆":"使用记忆",`aria-pressed="${useMemory}"`)}${button("settings","回复设置 ›")}</div>
      ${r.state==="continuous"?intentButtons(true):""}
      <h3>每组气泡数量</h3>
      <div class="wx-count" role="group" aria-label="每组气泡数量">${[0,1,2,3,4,5].map(n=>button("bubble-count",n?String(n):"自动",
        `data-value="${n}" aria-label="${n?n+" 个气泡":"自动选择气泡数量"}" aria-pressed="${bubbleCount(r)===n}"`)).join("")}</div>
      <small>仅为这位联系人记住数量，三组建议分别生效。</small>
      <h3>想往哪个方向改？</h3>
      <div class="wx-pills">${buttons.map((p,i)=>button("direction",esc(p),`data-value="${esc(p)}" data-index="${i}" aria-pressed="${directions.includes(p)}"`)).join("")}</div>
      <div class="wx-field">${input("instruction",draft().instruction,"也可以直接说你的要求",240)}${button("voice","语音")}</div>
      <p>可组合多个方向。生成后由你确认发送。</p></section>
      <footer>${button("generate",r.state==="continuous"?(chatIntent==="start"?"起草开场白":"起草补充消息"):"重新生成",`class="wx-primary" ${canGenerate(r,regenerationSource)?"":"disabled"}`)}</footer>`;
  }
  if(pane==="defer")return `<div class="wx-scroll wx-form"><h3>这条待办什么时候提醒？</h3>${[30,120,0,1440].map((v,i)=>button("delay",["30 分钟后","2 小时后","今晚 20 点","明天此时"][i],`data-value="${v}"`)).join("")}
    <label>自定分钟数<input type="number" data-field="minutes" min="1" max="10080" inputmode="numeric"></label>${button("delay","使用自定时间")}</div>`;
  if(pane==="confirm"&&pending){
    const {action,body:data}=pending;
    return `<div class="wx-scroll wx-form"><h3>确认${actions[action]}</h3>
      <div class="wx-confirm-person">${contact(r)}<span><b>${esc(r.displayName)}</b><small>使用微信 · ${esc(label(role))}</small></span></div>
      ${sending(action)?`<small>${r.state==="continuous"?"对方还没有新消息，本次由你主动发送。":""}将发送 ${(data.bubbles as string[]).length} 条文字${data.stickerId?"，并在文字确认后发送所选表情包":""}</small>`:""}
      ${sending(action)?(data.bubbles as string[]).map(b=>`<div class="wx-preview">${esc(b)}</div>`).join("")+stickerPicker(r,data.stickerId):
        action==="defer"?`<p>${Number(data.minutes)} 分钟后提醒</p>`:"<p>恢复这条延后的提醒</p>"}
    </div><footer>${button("cancel","取消")}${button("confirm","确认"+actions[action],`class="wx-primary" ${can(r,action)?"":"disabled"}`)}</footer>`;
  }
  const sendBusy=busy&&user.log[0]?.accountRole===r.accountRole&&user.log[0]?.rowKey===r.rowKey&&sending(user.log[0].action);
  return `<div class="wx-line wx-meta" role="group" aria-label="会话设置">
    ${button("pin","置顶",`aria-pressed="${isPinned(r)}" ${can(r,"pin")?"":"disabled"}`)}
    ${button("promotion",isPromotion(r)?"取消推广":"标记推广",`aria-pressed="${isPromotion(r)}"`)}
    ${button("continuous","持续聊",`aria-pressed="${isContinuous(r)}" ${can(r,"continuous")?"":"disabled"}`)}
    ${button("profile","档案",'aria-label="联系人档案"')}${button("follow","跟进",'aria-label="添加跟进"')}${button("log","记录")}</div>
    ${body(r)}${r.state==="deferred"?`<footer><small>延后至 ${esc(time(r.wakeAtMs))}</small>${button("resume","恢复",can(r,"resume")?"":"disabled")}</footer>`:sendBusy?`<section class="wx-send-progress" role="status"><b>发送处理中</b><span>消息已提交，结果会自动更新。你可以返回列表，期间不要重复发送。</span>${button("log","查看操作记录")}</section>`:compose(r)}`;
}
function logBody(){
  return `<div class="wx-scroll wx-form"><label class="wx-line">处理成功后进入下一条<input data-field="auto" type="checkbox" ${user.autoNext?"checked":""}></label>
    <h3>我的跟进</h3>
    ${user.follow.map((f,i)=>`<article><b>${esc(f.name)}</b><p>${esc(f.text)}</p>
       <small>${f.due<=Date.now()?"已到期 · ":""}${esc(time(f.due))}</small>${button("finish","标记完成",`data-index="${i}"`)}</article>`).join("")||"<p>暂无跟进</p>"}
    <h3>操作记录</h3>${user.log.map((op,i)=>`<article><b>${actions[op.action]} · ${({pending:"等待回执",unknown:op.stickerPending?"文字已发，表情核对中":op.partialDelivery?"部分已发，勿重发":"结果待核对",stale:"旧卡已失效",verified:"电脑已核验",unavailable:"暂不可用",rejected:"操作被拒绝"})[op.status]}</b>
    <small>${esc(time(op.createdAtMs))} · ${esc(op.operationId)}</small>${unresolved(op)?button("lookup","查询原操作",`data-index="${i}"`):""}</article>`).join("")||"<p>暂无操作</p>"}</div>`;
}
function paint(keep=false){
  if(!screen?.open)return;
  const r=row(), oldScroll=keep&&screen.dataset.pane===pane?screen.querySelector(".wx-scroll")?.scrollTop:undefined;
  screen.dataset.pane=pane;
  const choiceScroll=keep?screen.querySelector(".wx-choices")?.scrollTop:undefined;
  const stale=!r&&pane!=="log"&&pane!=="list";
  const title=pane==="log"?"跟进与记录":pane==="list"?"微信待办":r?.displayName||"待办已更新";
  const detail=r&&pane!=="log"&&pane!=="list";
  screen.innerHTML=`<header>${button("back","‹",'aria-label="返回"')}<div class="wx-title">${detail?contact(r):""}<span><strong>${esc(title)}</strong>
    <small>${esc(detail?label(role)+" · "+(rows().findIndex(i=>keyOf(i)===key)+1)+" / "+rows().length:status())}</small></span></div>${button("close","×",'aria-label="关闭"')}</header>
    <div class="wx-hint" role="status" aria-live="polite">${esc(draftingOnPhone?"正在用手机账号起草…":busy?(user.log[0]?.action==="regenerate"?"正在生成回复建议…":"正在核对操作…"):message||storageIssue||issue||(detail&&!live?status():""))}</div>
    ${pane==="log"?logBody():pane==="zoom"&&zoom&&!stale?`<div class="wx-scroll wx-large">${button("cancel",`<img src="${zoom}" alt="放大预览">`)}</div>`:
      stale||stage()==="read_failed"||!snapshot?`<div class="wx-scroll wx-empty">当前记录无法核实，请刷新后重新选择。${button("refresh","刷新")}</div>`:
      pane==="list"?list():details(r!)}`;
  const scroll=screen.querySelector<HTMLElement>(".wx-scroll");
  if(scroll)scroll.scrollTop=oldScroll??(pane==="list"?listTop:pane==="detail"?threadTop??scroll.scrollHeight:0);
  const choices=screen.querySelector<HTMLElement>(".wx-choices");
  if(choices&&choiceScroll!=null)choices.scrollTop=choiceScroll;
  if(busy)screen.querySelectorAll<HTMLButtonElement>('button[data-todo="generate"],button[data-todo="model"],button[data-todo="send"],button[data-todo="confirm"]').forEach(b=>b.disabled=true);
}
function show(next:Pane){
  if(!screen?.open){
    screen=document.createElement("dialog");
    screen.className="wx-todo";
    screen.setAttribute("aria-label","微信待办工作台");
    document.body.append(screen);
    screen.addEventListener("error",hideBrokenAvatar,true);
    installWechatBackSwipe(screen,()=>!busy&&!!screen?.open&&!recording,()=>{
      if(wechatBack())haptic("selection");
    });
    screen.oncancel=e=>{e.preventDefault();wechatBack()};
    screen.onclick=handle;
    screen.oninput=e=>{
      const el=e.target as HTMLInputElement;
      if(el.dataset.field==="auto"){user.autoNext=el.checked;void save();return}
      if(el.dataset.field==="search"){
        text=el.value;
        const list=screen?.querySelector(".wx-items");if(list)list.innerHTML=listBody();
        return;
      }
      if(el.dataset.field==="reply"||el.dataset.field==="instruction"){
        const d=draft();if(el.dataset.field==="reply")d.text=el.value;else d.instruction=el.value;
        if(row())user.drafts[draftKey(row()!)]=d;
        clearTimeout(saveTimer);saveTimer=window.setTimeout(()=>void save(),300);
        const send=screen?.querySelector<HTMLButtonElement>('[data-todo="send"]');
        const current=row();
        if(send)send.disabled=!current||!can(current,deliveryAction(current))||!d.text.trim();
      }
    };
    screen.onclose=e=>{
      const closed=e.currentTarget as HTMLDialogElement;
      closed.remove();
      if(screen!==closed)return;
      recording?.abort();screen=undefined;void flushDraft();pending=undefined;zoom="";schedule();
    };
    screen.showModal();
  }
  recording?.abort();recording=undefined;
  if(pane==="detail"&&next!=="detail")threadTop=screen.querySelector(".wx-messages")?.scrollTop;
  if(pane==="list"&&next!=="list")listTop=screen.querySelector(".wx-items")?.scrollTop??0;
  pane=next;paint();schedule();
}
async function flushDraft(){if(saveTimer){saveTimer=0;await save()}}
function resetThread(r:Item){
  chatIntent="followup";
  threadTop=undefined;quickOperation="";
  key=keyOf(r);role=r.accountRole;history=originalChoices(r);round=Math.max(0,history.length-1);
  selected=draft().text?"D":"";directions=[];pending=undefined;pinned=false;
  if(r.contactKey&&user.drafts[key]&&!user.drafts[draftKey(r)]){
    user.drafts[draftKey(r)]=user.drafts[key];delete user.drafts[key];void save();
  }
}
function pick(r:Item,manualOnly=false){
  resetThread(r);
  show("detail");
    if(live && r.state!=="continuous" && !manualOnly && autoDraft() && replyRoute()!=="brain" && !isPromotion(r) && !r.messages?.some(m=>m.kind==="image") && (!history.length||replyRoute()==="brain"&&!phoneChoice(r)&&!history.some(h=>h.source==="assistant")) && !selected && can(r,"regenerate") &&
     (replyRoute()==="brain"||!user.log.some(op=>op.itemVersion===r.itemVersion&&op.rowKey===r.rowKey&&op.action==="regenerate"))){
    void submit(r,"regenerate",{directions:[],instruction:"",automatic:true});
  }
}
export function wechatBack(){
  if(closeReplySettings())return true;
  if(!screen?.open)return false;
  if(busy){screen.close();return true}
  message="";
  if(pane==="log"&&logOrigin==="list")show("list");
  else if(pane==="list"||pane==="log"&&!key)screen.close();
  else if(pane==="zoom"){zoom="";show(priorPane)}
  else if(pane==="detail"||!row()){pending=undefined;key="";show("list")}
  else {pending=undefined;show("detail")}
  return true;
}
function voice(){
  const el=screen?.querySelector<HTMLTextAreaElement>('textarea');
  if(!el)return;
  const SR=(window as any).SpeechRecognition??(window as any).webkitSpeechRecognition;
  const hint=screen?.querySelector(".wx-hint");
  const say=(s:string)=>{if(hint)hint.textContent=s};
  el.focus();
  if(recording){recording.abort();recording=undefined;say("已停止听写");return}
  if(!SR){say("请使用系统键盘的麦克风听写，文字可编辑");return}
  const rec=new SR();
  if(!("processLocally" in rec)){say("请用系统键盘上的麦克风听写");return}
  rec.processLocally=true;rec.lang="zh-CN";
  rec.onresult=(ev:{results:{[key:number]:{[key:number]:{transcript:string}}}})=>{
    if(!el.isConnected||recording!==rec)return;
    el.setRangeText(ev.results[0][0].transcript,el.selectionStart,el.selectionEnd,"end");
    el.dispatchEvent(new Event("input",{bubbles:true}));say("已转写，请核对文字");
  };
  rec.onerror=()=>say("本机听写不可用，请用系统键盘听写或输入");
  rec.onend=()=>{if(recording===rec)recording=undefined};
  try{rec.start();recording=rec;say("正在听写，再点一次停止")}catch{rec.onerror()}
}

const field=(name:string)=>screen?.querySelector<HTMLInputElement>('[data-field="'+name+'"]')?.value.trim()??"";
function notify(note:string){
  message=note;
  const hint=screen?.querySelector(".wx-hint");if(hint)hint.textContent=note;
}
function check(r:Item,action:Action,data:Record<string,unknown>={}){
  if(!can(r,action))return notify("当前不可操作，请刷新后核对账号和消息");
  if(sending(action) && !data.stickerId && r.profile?.stickerFrequency!=="off"){
    const suggested=choice()?.stickerSuggestion?.id;
    if(suggested && stickerChoices().some(x=>x.id===suggested))data.stickerId=suggested;
  }
  pending={action,body:structuredClone(data),key,name:label(role),recipient:r.displayName!,version:r.optionsVersion};
  show("confirm");
}
// Query the original receipt only. A timeout never resubmits the operation.
function watchReceipt(op:Operation){
  if((op.partialDelivery&&!op.stickerPending)||!unresolved(op)||polling.has(op.operationId))return;
  const expiresAt=op.createdAtMs+(sending(op.action)?180000:120000);
  if(!(expiresAt>Date.now()))return;
  polling.add(op.operationId);
  async function checkReceipt(){
    if(op.partialDelivery&&!op.stickerPending){polling.delete(op.operationId);return}
    if(!unresolved(op)||!user.log.includes(op)||Date.now()>expiresAt){
      polling.delete(op.operationId);
      if(unresolved(op)&&sameCard(op)){
        message=op.stickerPending?"文字已发，请在记录中核对表情，勿重发":op.action==="regenerate"?"建议还没返回，可重新生成或自己回复":"未收到结果，请在记录中查询原操作";
        repaint();
      }
      return;
    }
    if(!busy&&!document.hidden){
      let response:Receipt|undefined;
      try{response=await remote<Receipt>("receipt",{operationId:op.operationId})}
      catch{/* Keep the original operation pending until the readback deadline. */}
      if(!busy&&unresolved(op)&&response&&matches(op,response)&&response.reason==="sticker_pending"){
        if(!op.stickerPending){
          setReceiptState(op,response);
          if(sameCard(op))message="文字已发，表情核对中，请勿重发";
          await save();repaint();
        }
      }else if(!busy&&unresolved(op)&&response&&matches(op,response)&&(response.status!=="unknown"||["partial_delivery","sticker_failed"].includes(response.reason||""))){
        polling.delete(op.operationId);
        if(sameCard(op)&&screen?.open&&pane==="detail"&&!screen.querySelector("textarea:focus")){
          await finish(op,response);
          if(op.status==="verified"&&op.action!=="regenerate")await refresh(true);
          repaint();
        }else{
          setReceiptState(op,response);
          await save();
          await refresh();
        }
        return;
      }
    }
    const elapsed=Date.now()-op.createdAtMs;
    window.setTimeout(checkReceipt,op.textSubmitted?(elapsed<15000?5000:10000):(elapsed<12000?1000:3000));
  }
  window.setTimeout(checkReceipt,op.action==="ignore"?400:(sending(op.action)?1200:700));
}
function sameCard(op:Operation){
  const r=row();
  return r&&r.itemVersion===op.itemVersion&&r.rowKey===op.rowKey&&r.accountRole===op.accountRole;
}
async function finish(op:Operation,res:Receipt|undefined){
  const result=matches(op,res!)?res:undefined;
  op.inFlight=result?.reason==="in_flight";
  if(result)setReceiptState(op,result);else op.status="unknown";
  const target=row();
  message=({verified:"电脑已核验",unknown:"结果未知，请查原操作，不要重发",rejected:"电脑拒绝本次操作，请核对内容",stale:"消息有变化，请刷新后重新选择",unavailable:"电脑当前无法处理，请稍后再试",pending:"等待电脑确认"})[op.status];
  if(sending(op.action) && result?.reason){
    const reasons:Record<string,string>={
      account_offline:"该微信号未在线，请登录原账号后刷新",
      confirmation_changed:"账号或联系人已变化，请刷新后重新确认",
      current_head_mismatch:"聊天已有新消息或已回复，请刷新核对",
      dispatch_unavailable:"电脑发送服务暂不可用，已保留草稿",
      partial_delivery:"部分气泡已发，后续已停止，请先核对微信记录，切勿重发",
      sticker_unavailable:"表情包暂不可用，文字未发。可重新选择只发文字。",
      sticker_cooldown:"表情包仍在冷却，文字未发。可改为只发文字。",
      sticker_pending:"文字已发，表情包待核实，请勿重发",
      sticker_failed:"文字已发，表情包未发，请勿重复发送文字",
      delivery_verified:"微信发送已核实",
    };
    message=reasons[result.reason]||message;
  }
  if(op.status==="unavailable"&&op.action==="regenerate"){
    message=result?.reason==="bubble_count_mismatch"?"本次气泡数量不符，已保留原稿。可选择自动或换个方向":result?.reason==="no_new_safe_options"?"没有更合适的新建议，已保留原稿":"未获得合格建议，请换个方向或检查回复设置";
  }
  if(op.status==="unknown"){
    watchReceipt(op);
    if(op.stickerPending)message="文字已发，正在核实表情包，请勿重复发送";
    else if(polling.has(op.operationId)&&!op.partialDelivery)message=op.action==="regenerate"?"正在等待生成结果，会自动查询原操作":"结果未知，正在核对原操作，请勿重复提交";
  }
  if(result?.reason==="in_flight")message="正在发送 · 可返回列表，结果会自动更新";
  if(op.status==="verified" && target && sameCard(op) && result){
    if(op.action==="regenerate"){
      if(!result.optionsVersion||!validOptions(result.options??[],result.suggestionSource==="assistant")){
        message="未收到完整的新建议，保留原稿";
      }else{
        if(target.suggestionSource==="assistant"&&target.optionsVersion){
          target.assistantOptions=target.options;target.assistantOptionsVersion=target.optionsVersion;
        }
        if(user.onDevice)delete user.onDevice[phoneKey(target)];
        target.options=result.options;target.optionsVersion=result.optionsVersion;
        target.suggestionSource=result.suggestionSource;
        if(history.at(-1)?.version!==result.optionsVersion)
          history.push({options:result.options!,version:result.optionsVersion,source:result.suggestionSource});
        history=history.slice(-6);round=history.length-1;
        const keepDraft=!busy && selected==="D" && !!draft().text;
        selected=keepDraft?"D":quickOperation===op.operationId && !selected?"A":"";
        pinned=keepDraft;
        // The desktop records direction preferences under this account and contact only.
        message=history.length>1?"已更新建议，可切回上一组":"回复建议已生成";
      }
    }else if(op.action==="profile"){
      if(result.profile)target.profile=result.profile;
      message="档案已保存";
    }else if(flagAction(op.action)){
      message="设置已保存，正在同步";
    }else{
      if(user.onDevice)delete user.onDevice[phoneKey(target)];
      delete user.drafts[draftKey(target)];
      message=actions[op.action]+"结果已核实，正在更新列表";
    }
  }
  haptic(op.status==="verified"?"success":"warning");
  await save();
}
const checkingIgnores=new Set<string>();
function ignored(r:Item){
  return user.log.some(op=>op.action==="ignore"&&op.rowKey===r.rowKey&&op.accountRole===r.accountRole&&
    op.itemVersion===r.itemVersion&&(!op.contactKey||op.contactKey===r.contactKey)&&
    (op.status==="verified"||unresolved(op)&&Date.now()-op.createdAtMs<15000));
}
function reconcileIgnores(){
  const outstanding=user.log.filter(op=>op.action==="ignore"&&unresolved(op)&&!checkingIgnores.has(op.operationId)&&!polling.has(op.operationId));
  for(const op of outstanding.slice(0,4)){
    checkingIgnores.add(op.operationId);
    void remote<Receipt>("receipt",{operationId:op.operationId}).then(async result=>{
      if(!unresolved(op)||result?.operationId!==op.operationId)return;
      if(result.reason==="not_found"&&Date.now()-op.createdAtMs>300000){
        op.status="unavailable";
      }else if(matches(op,result)&&result.status!=="unknown")setReceiptState(op,result);
      else return;
      await save();repaint(typing());
    }).catch(()=>{ /* Lookup is read-only. Keep the original ID for later. */ })
      .finally(()=>checkingIgnores.delete(op.operationId));
  }
}
async function ignoreOnce(r:Item){
  if(!can(r,"ignore")||ignored(r))return;
  const op:Operation={operationId:crypto.randomUUID(),createdAtMs:Date.now(),action:"ignore",accountRole:r.accountRole,
    rowKey:r.rowKey,itemVersion:r.itemVersion,status:"pending",...(r.contactKey?{contactKey:r.contactKey}:{})};
  checkingIgnores.add(op.operationId);
  user.log=[op,...user.log.filter((o,i)=>i<99||unresolved(o))];
  if(pane==="detail"){key="";pane="list";pending=undefined;selected="";history=[]}
  message="已从列表移开，正在同步";haptic("selection");repaint();schedule();
  try{
    if(!await save()){
      op.status="unavailable";
      if(pane==="list")message="未能保存本次操作，已恢复提醒";
      return;
    }
    if(document.hidden||!live||!snapshot||!ready(snapshot,r,"ignore")){
      op.status="stale";
    }else{
      let result:Receipt|undefined;
      try{result=await remote<Receipt>("command",{...op,confirmed:true})}
      catch(e){
        const code=String(e).match(/HTTP (400|401|403|409|413|429)$/)?.[1];
        if(code)result={...op,status:code==="409"?"stale":"rejected"};
      }
      if(result&&matches(op,result))setReceiptState(op,result);else op.status="unknown";
    }
    if(op.status==="unknown"){
      watchReceipt(op);
      window.setTimeout(()=>{if(unresolved(op))repaint(typing())},15050);
    }
    if(pane==="list")message=op.status==="verified"?"已忽略本轮，新来信仍会提醒":
      op.status==="unknown"?"电脑尚未回传，正在查询原操作":"本轮未忽略，正在更新列表";
    await save();
  }finally{
    checkingIgnores.delete(op.operationId);
    repaint(typing());
    if(!document.hidden&&pane==="list"&&!typing()&&op.status!=="pending")void refresh(true);
  }
}
async function contactControl(r:Item){
  if(!r.contactKey||!r.bindingComplete||!live)return notify("请连接电脑核对联系人");
  type Mode="on"|"off"|"inherit";
  type State={mode:Mode;enabled:boolean;globalEnabled:boolean;epoch:number;operationId?:string};
  const scope={contactKey:r.contactKey,accountRole:r.accountRole,rowKey:r.rowKey,itemVersion:r.itemVersion};
  const dialog=document.createElement("dialog");dialog.className="wx-reply-settings";
  const modes:Mode[]=["inherit","on","off"];
  dialog.innerHTML=`<div class="wx-settings-form"><header>自动回复 · ${esc(label(r.accountRole))}</header>
  <b>${esc(r.displayName)}</b><small>正在读取电脑设置…</small>
  <select aria-label="此联系人自动回复" disabled><option value="inherit">跟随全局</option><option value="on">单独开启</option><option value="off">单独关闭</option></select>
  <p>单独开启后，电脑助手可向此人自动发送回复，即使全局已关闭。</p>
  <footer><button data-close>关闭</button><button data-apply class="wx-primary" disabled>确认应用</button></footer></div>`;
  document.body.append(dialog);dialog.onclose=()=>dialog.remove();dialog.showModal();
  const s=dialog.querySelector("select")!,tip=dialog.querySelector("small")!,apply=dialog.querySelector<HTMLButtonElement>("[data-apply]")!;
  dialog.querySelector<HTMLButtonElement>("[data-close]")!.onclick=()=>dialog.close();
  async function read(note=""){
    const status=await remote<State>("contact",{...scope,action:"read"});
    if(!modes.includes(status.mode)||!Number.isSafeInteger(status.epoch))throw Error();
    tip.textContent=note+"全局"+(status.globalEnabled?"开":"关")+" · 当前联系人"+(status.enabled?"已开启":"已关闭");
    s.value=status.mode;s.disabled=false;
    s.onchange=()=>{apply.disabled=s.value===status.mode};
    apply.onclick=async()=>{
      const operationId=crypto.randomUUID(),mode=s.value;
      if(row()?.itemVersion!==r.itemVersion||row()?.contactKey!==r.contactKey){dialog.close();return notify("会话已更新，请重新核对")}
      s.disabled=apply.disabled=true;tip.textContent="正在保存…";
      try{
        const result=await remote<State>("contact",{...scope,action:"set",mode,operationId,expectedEpoch:status.epoch,confirmed:true,createdAtMs:Date.now()});
        if(result.operationId!==operationId||result.mode!==mode)throw Error();
        await read("已保存 · ");
      }catch{tip.textContent="未确认设置，请重新打开查看实际状态。"}
    };
  }
  try{await read()}catch{tip.textContent="无法核对联系人，请检查电脑连接或新消息。"}
}
async function phoneDraft(r:Item,data:Record<string,unknown>){
  if(!canGenerate(r,"brain"))return notify("请先同步该联系人的可读消息");
  const original=keyOf(r), id=crypto.randomUUID(),manual=data.automatic!==true;
  const scope=phoneKey(r);
  if(!manual&&!can(r,"regenerate"))return;
  if(reading){readId++;reading=false}
  busy=true;
  try{
    let target:Awaited<ReturnType<typeof draftTarget>>;
    try{target=await draftTarget()}
    catch{notify("已选大脑不可用，请在回复设置中重新选择");return}
    if(!screen?.open||original!==key||document.hidden)return;
    if(!await confirmSharedDraft(target)||!screen?.open||original!==key||document.hidden)return;
    draftingOnPhone=true;paint(true);showDraftActivity(target);
    const count=bubbleCount(r);
    const payload={
      action:"regenerate",route:"brain",manualDraft:manual,operationId:id,createdAtMs:Date.now(),
      accountRole:r.accountRole,contactKey:r.contactKey,rowKey:r.rowKey,itemVersion:r.itemVersion,
      instruction:data.instruction??"",directions:data.directions??[],
      ...(count?{bubbleCount:count}:{}),...(r.state==="continuous"?{chatIntent}:{}),
      brainId:target.id,brainProvider:target.provider,dotConfirmed:target.provider==="dot",useMemory,
      includeImages:target.provider==="muse"&&manual
    };
    const result=await local<{options:Option[];provider:string;brainId:string}>("brain",payload);
    if(result.provider!==target.provider||result.brainId!==target.id||!Array.isArray(result.options))throw Error();
    const options=result.options.map((o,i)=>({key:"ABC"[i] as Option["key"],action:o.action,bubbles:o.bubbles}));
    if(!validOptions(options)||options.some(o=>count&&o.bubbles.length!==count||[...o.bubbles.join("")].length>600))throw Error();
    const entry:Choice={phone:true,version:id,source:"brain",options,label:target.provider==="muse"?"Muse · 本机":"内置大脑 · 本机"};
    user.onDevice=Object.fromEntries([...Object.entries(user.onDevice??{}).filter(([k])=>k!==scope).slice(-11),[scope,entry]]);
    if(key===original&&row()&&phoneKey(row()!)===scope){
      history=[...history,entry].slice(-6);round=history.length-1;
      const keep=!!draft().text&&selected==="D"&&data.automatic===true;
      selected=keep?"D":data.quick?"A":"";pinned=keep;
      pane="detail";
      message=live?"已在手机生成建议":"已根据上次同步的聊天起草，可复制或编辑";
    }
    await save();
  }catch(e){
    message=typeof e==="string"&&!/https?:|bearer|token|sk-/i.test(e)?e.slice(0,100):"未取得内置大脑建议，请检查账号、模型或刷新待办";
  }finally{
    if(draftingOnPhone)showDraftActivity();
    draftingOnPhone=false;busy=false;repaint();schedule();
  }
}
async function submit(r:Item,action:Action,data:Record<string,unknown>,route=replyRoute()){
  if(action==="regenerate"&&route==="brain")return phoneDraft(r,data);
  if(!can(r,action))return notify("当前状态已变化，请核对原操作");
  // Invalidate a passive refresh that started before this user action.
  if(reading){readId++;reading=false;schedule()}
  const op:Operation={operationId:crypto.randomUUID(),createdAtMs:Date.now(),action,accountRole:r.accountRole,
    rowKey:r.rowKey,itemVersion:r.itemVersion,status:"pending",...(r.contactKey?{contactKey:r.contactKey}:{})};
  quickOperation=data.quick===true?op.operationId:"";
  const command:Record<string,unknown>={...data,...op,confirmed:action!=="regenerate"};
  delete command.quick;
  delete command.automatic;
  if(action==="regenerate"){
    command.route=route;
    command.useMemory=useMemory;
    const count=bubbleCount(r);
    if(count)command.bubbleCount=count;
    if(r.state==="continuous")command.chatIntent=chatIntent;
  }
  if(sending(action))command.asyncReceipt=true;
  const before=visibleItems(),index=before.findIndex(i=>keyOf(i)===key);
  const next=before.slice(index+1).concat(before.slice(0,index)).find(i=>awaitingReply(i)&&!blocked(i));
  busy=true;pending=undefined;
  user.log=[op,...user.log.filter((o,i)=>i<99||unresolved(o))];
  paint(true);
  if(!await save()){
    user.log.shift();busy=false;message="不能安全记录操作，未提交";repaint();return;
  }
  let result:Receipt|undefined;
  try{
    if(!live||document.hidden||!snapshot||!ready(snapshot,r,action)){
      op.status="stale";message="未提交，请重新核对当前消息";await save();
    }else{
      try{
        const request=remote<Receipt>("command",command);
        if(sending(action)){
          result=await Promise.race([request,new Promise<Receipt>(done=>window.setTimeout(()=>done({...op,status:"unknown",reason:"in_flight"}),1400))]);
        }else result=await request;
      }
      catch(e){
        const code=String(e).match(/HTTP (400|403|409|413|429)$/)?.[1];
        result=code?{...op,status:code==="409"?"stale":"rejected"}:undefined;
      }
      if((result as unknown as {status?:string}|undefined)?.status==="accepted"){
        op.status="unknown";op.inFlight=true;message="正在发送，结果会自动更新";await save();watchReceipt(op);repaint();
      }else await finish(op,result);
    }
  }finally{
    busy=false;repaint();
    if(Date.now()-stamp>=30000 && action==="regenerate")void refresh(false,true);else schedule();
  }
  pane="detail";
  const changed=op.status==="verified"&&(sending(action)||["ignore","defer","resume"].includes(action));
  const flag=op.status==="verified"&&flagAction(action);
  const keep=changed&&sending(action)&&isContinuous(r);
  if(changed&&!keep){key="";pane="list"}
  if(keep){history=[];selected="";pinned=false;threadTop=undefined}
  repaint();schedule();
  if(changed||flag||op.status==="stale"){
    if(flag){
      await refresh(true);
      const after=followContact(r);
      if(live&&stage()==="complete"&&action==="continuous"&&!data.enabled&&r.state==="continuous"&&!after){
        key="";pane="list";message="已结束持续聊";
      }else if(live&&after&&(action==="pin"?isPinned(after):isContinuous(after))===data.enabled){
        message=action==="pin"?data.enabled?"有新消息时优先显示":"已取消置顶":
          data.enabled?"回复后仍会保留这段会话":"已结束持续聊";
      }else message="电脑已接收，暂未读到最新设置";
      repaint();
    }else{
      void refresh(true).catch(()=>{});
    }
    if(changed&&!keep&&user.autoNext&&next&&live&&stage()==="complete"&&screen?.open&&pane==="list"){
      const latest=rows().find(i=>keyOf(i)===keyOf(next));
      if(latest){message="上一条已处理";pick(latest)}
    }
  }
}
async function click(b:HTMLButtonElement){
  const id=b.dataset.todo,i=Number(b.dataset.index),value=b.dataset.value??"";
  if(id==="close"){screen?.close();return}
  if(id==="back"){wechatBack();return}
  if(busy){notify("正在处理上一条操作，结果会保存到记录");return}
  message="";
  switch(id){
    case "refresh":await refresh(true);return;
    case "settings":{
      const card=key, current=pane;
      const restore=screen?.open?()=>{
        if(screen?.open||card!==key||!document.querySelector(".wechat-todo-section"))return;
        if(card&&!row()){key="";message="待办已变化，请重新选择";show("list")}
        else show(current);
      }:undefined;
      void openReplySettings(false,restore);
      return;
    }
    case "connect":document.querySelector<HTMLButtonElement>('[data-mobile-tab="me"]')?.click();return;
    case "back":case "cancel":wechatBack();return;
    case "account":{
      if(!snapshot)return;
      role=b.dataset.role as Role;key=text=filter="";listTop=0;haptic("selection");show("list");return;
    }
    case "filter":filter=value;listTop=0;show("list");return;
    case "item":case "continue-chat":case "quick":case "row-ignore":case "row-resume":{
      const item=visibleItems()[i];
      if(!item||b.dataset.card!==keyOf(item))return notify("待办有变化，请刷新");
      if(id==="row-ignore"){await ignoreOnce(item);return}
      pick(item,id!=="item");
      if(id==="item"||id==="continue-chat")return;
      if(id==="row-resume"){check(item,"resume");return}
      const original=key;
      if((!history.length || (item.suggestionSource==="rules" && !phoneChoice(item) && replyRoute()==="brain")) && canGenerate(item)){
        const previous=history.at(-1)?.version;
        await submit(item,"regenerate",{directions:[],instruction:"",quick:true});
        if(!screen?.open||original!==key||previous===history.at(-1)?.version)return;
      }
      const first=history.at(-1)?.options.find(o=>o.key==="A");
      const latest=row();
      if(first&&latest){
        round=history.length-1;selected="A";pinned=false;
        if(can(latest,deliveryAction(latest)))check(latest,deliveryAction(latest),draftBody(first,history[round]));
        else {message="已选建议 A，可以编辑或复制";paint()}
      }else if(!history.length&&!message){selected="D";paint()}
      return;
    }
    case "log":logOrigin=screen?.open?pane:undefined;if(!logOrigin)key="";show("log");return;
    case "finish":user.follow.splice(i,1);await save();repaint();return;
    case "lookup":{
      const op=user.log[i];if(!op||!unresolved(op))return;
      busy=true;paint(true);
      try{
        const result=await remote<Receipt>("receipt",{operationId:op.operationId});
        await finish(op,result);
      }catch{message="暂时查不到原回执，已保留原编号"}
      finally{busy=false;repaint()}
      if(op.status==="verified")await refresh(true);return;
    }
    case "voice":voice();return;
    case "zoom":{
      const data=imageData(b.querySelector("img")?.src);
      if(data){priorPane=pane;zoom=data;show("zoom")}
      return;
    }
  }
  const r=row();
  if(!r){notify("待办已更新，请返回列表");return}
  switch(id){
    case "choose":selected=b.dataset.choice!;haptic("selection");paint(true);return;
    case "custom":case "edit":{
      const c=choice();
      if(id==="edit"&&c){
        user.drafts[draftKey(r)]={...draft(),text:c.bubbles.join("\n"),edited:c.key};void save();
      }
      selected="D";pinned=true;paint(true);screen?.querySelector("textarea")?.focus();return;
    }
    case "fold":pinned=!pinned;paint(true);return;
    case "previous":case "next":round+=id==="previous"?-1:1;selected="";paint(true);return;
    case "again":
      directions=[];regenerationSource=replyRoute()==="brain"||!can(r,"regenerate")&&canDraftHere(r)?"brain":"assistant";show("again");return;
    case "source":
      regenerationSource=value==="brain"?"brain":"assistant";
      const generate=screen?.querySelector<HTMLButtonElement>('[data-todo="generate"]');
      if(generate)generate.disabled=!canGenerate(r,regenerationSource);
      screen?.querySelectorAll<HTMLButtonElement>('[data-todo="source"]').forEach(el=>
        el.setAttribute("aria-pressed",String(el.dataset.value===regenerationSource)));
      return;
    case "model":directions=[];await submit(r,"regenerate",{directions:[],instruction:""});return;
    case "intent":{
      if(r.state!=="continuous")return;
      chatIntent=value==="start"?"start":"followup";
      if(pane==="detail"){directions=[];regenerationSource=replyRoute()==="brain"?"brain":"assistant";show("again")}
      else paint(true);
      return;
    }
    case "bubble-count":{
      const n=Number(value);
      if(!Number.isInteger(n)||n<0||n>5)return;
      if(n)user.bubbleCounts[contactScope(r)]=n;else delete user.bubbleCounts[contactScope(r)];
      screen?.querySelectorAll<HTMLButtonElement>('[data-todo="bubble-count"]').forEach(el=>
        el.setAttribute("aria-pressed",String(el.dataset.value===value)));
      haptic("selection");await save();show("detail");return;
    }
    case "direction":{
      if(directions.includes(value))directions=directions.filter(d=>d!==value);else directions.push(value);
      b.setAttribute("aria-pressed",String(directions.includes(value)));haptic("selection");return;
    }
    case "generate":{
      const instruction=field("instruction");
      await submit(r,"regenerate",{directions,instruction},regenerationSource);return;
    }
    case "promotion":{
      if(r.promotion)return notify("系统识别的推广消息不能在手机端取消");
      user.promotionOverrides??={};
      const scope=keyOf(r);
      if(user.promotionOverrides[scope])delete user.promotionOverrides[scope];else user.promotionOverrides[scope]=true;
      await save();message=user.promotionOverrides[scope]?"已标记推广，降低优先级并停止自动起草":"已恢复普通优先级";repaint(true);return;
    }
    case "pin":{
      await submit(r,"pin",{enabled:!isPinned(r)});return;
    }
    case "continuous":{
      await submit(r,"continuous",{enabled:!isContinuous(r)});return;
    }
    case "contact-auto":await contactControl(r);return;
    case "continuous-settings":show("continuous-settings");return;
    case "continuous-save":{
      user.continuous??={};
      user.continuous[continuousKey(r)]={draftOnly:!!screen?.querySelector<HTMLInputElement>('[data-field="continuous-draft"]')?.checked,maxRounds:Math.max(0,Number(screen?.querySelector<HTMLInputElement>('[data-field="continuous-max"]')?.value)||0),start:field("continuous-start")||"00:00",end:field("continuous-end")||"23:59",stickers:!!screen?.querySelector<HTMLInputElement>('[data-field="continuous-stickers"]')?.checked,useMemory:!!screen?.querySelector<HTMLInputElement>('[data-field="continuous-memory"]')?.checked};
      await save();message="持续聊设置已保存";show("detail");return;
    }
    case "memory-toggle":useMemory=!useMemory;haptic("selection");show("again");return;
    case "memory-pause":{
      const version=Number(screen?.querySelector("[data-profile-version]")?.getAttribute("data-profile-version"));
      if(version!==(r.profile?.version??0))return notify("档案已更新，请重新打开");
      await submit(r,"profile",{memoryPaused:r.profile?.memoryPaused!==true,memoryCleared:r.profile?.memoryCleared===true,profileVersion:version});return;
    }
    case "memory-clear":{
      const version=Number(screen?.querySelector("[data-profile-version]")?.getAttribute("data-profile-version"));
      if(version!==(r.profile?.version??0))return notify("档案已更新，请重新打开");
      if(!window.confirm("清空这个联系人的记忆？后续仍可重新学习。"))return;
      await submit(r,"profile",{memoryPaused:r.profile?.memoryPaused===true,memoryCleared:true,profileVersion:version});return;
    }
    case "style-reset":{
      const version=Number(screen?.querySelector("[data-profile-version]")?.getAttribute("data-profile-version"));
      if(version!==(r.profile?.version??0))return notify("档案已更新，请重新打开");
      if(!window.confirm("重置这个联系人的手动风格？记忆内容会保留。"))return;
      await submit(r,"profile",{memoryPaused:r.profile?.memoryPaused===true,memoryCleared:r.profile?.memoryCleared===true,resetStyle:true,profileVersion:version});return;
    }
    case "profile":case "follow":case "defer":show(id);return;
    case "follow-save":{
      const note=field("follow");if(!note)return notify("请输入需要跟进的事项");
      user.follow.push({key,name:r.displayName||"联系人",text:note,due:Date.now()+Number(field("due"))*60000});
      await save();message="已加入本机跟进";show("detail");return;
    }
    case "rollback":
    case "save-profile":{
      const version=Number(screen?.querySelector("[data-profile-version]")?.getAttribute("data-profile-version"));
      if(version!==(r.profile?.version??0))return notify("档案已更新，请重新打开");
      await submit(r,"profile",id==="rollback"?{restoreVersion:version-1,profileVersion:version}:
        {style:field("style"),intimacy:field("intimacy"),stickerFrequency:field("frequency"),profileVersion:version});return;
    }
    case "ignore":await ignoreOnce(r);return;
    case "resume":check(r,id);return;
    case "delay":{
      let minutes=Number(value||field("minutes"));
      if(value==="0")minutes=Math.ceil((new Date().setHours(20,0,0,0)-Date.now())/60000);
      if(!Number.isInteger(minutes)||minutes<=0||minutes>10080)return notify("请选择未来 7 天内的时间");
      check(r,"defer",{minutes});return;
    }
    case "copy-reply":{
      const text=selected==="D"?draft().text:choice()?.bubbles.join("\n");
      if(!text)return;
      try{await navigator.clipboard.writeText(text);notify("已复制文字，尚未发送微信")}
      catch{notify("系统未允许复制，请长按回复文字复制")}
      return;
    }
    case "send":{
      const c=choice(),bubbles=c?c.bubbles:draft().text.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
      if(!selected||!bubbles.length||bubbles.length>5||bubbles.some(v=>[...v].length>180)||[...bubbles.join("")].length>600)
        return notify("限 1–5 条气泡，每条不超过 180 字，共 600 字");
      if(selected!=="D"&&(!c||!history[round].version||![r.optionsVersion,r.assistantOptionsVersion,phoneChoice(r)?.version].includes(history[round].version)))return notify("推荐已更新，请改为自定义后核对");
      const copied=phoneChoice(r)?.options.some(o=>o.bubbles.join("\n")===bubbles.join("\n"));
      check(r,deliveryAction(r),c?draftBody(c,history[round]):{choice:selected,bubbles,...(copied?{draftOrigin:"brain"}:{})});return;
    }
    case "sticker":{
      if(pane!=="confirm"||(!pending||!sending(pending.action))||pending.key!==keyOf(r))return;
      if(value && !stickerChoices().some(x=>x.id===value))return notify("表情包已变化，请重新选择");
      pending.body.stickerId=value||undefined;
      paint(true);return;
    }
    case "confirm":{
      if(pending?.body.stickerId && pending.body.stickerId!==choice()?.sticker?.id &&
        !stickerChoices().some(x=>x.id===pending?.body.stickerId))return notify("表情通道已变化，请重新选择");
      if(!pending||pending.key!==keyOf(r)||pending.name!==label(role)||pending.recipient!==r.displayName||
        pending.version!==r.optionsVersion||!can(r,pending.action))return notify("确认内容已变化，请返回重选");
      const body=sending(pending.action)
        ? {...pending.body,...(pending.action==="proactive"?{proactiveConfirmed:true}:{}),confirmedAccount:pending.name,confirmedRecipient:pending.recipient,stickerConfirmed:!!pending.body.stickerId}
        : pending.body;
      await submit(r,pending.action,body);
    }
  }
}
