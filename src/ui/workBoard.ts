import {invoke} from "@tauri-apps/api/core";
import {escapeHtml} from "../i18n";
import {handoffStatusLabel,workBucket,type DeskTask,type WorkTarget} from "../deskContract";
import {readWorkReceipt} from "../workReceipt";
import {deskBoard,deskDevice,deskWorkReady,deskWorkReason,refreshDesk} from "./link";
import {confirmation,haptic} from "./motion";
import type {GroupTaskCard,ManagerSnapshot} from "../types";
import "./workBoard.css";

type Handoff=NonNullable<GroupTaskCard["handoff"]>;
type Save=(groupId:string,cardId:string,handoff:Handoff,expectedRevision?:number)=>Promise<boolean>;
const selections=new Map<string,string>();
const submitting=new Set<string>();
const errors=new Map<string,string>();

export function workFailure(id:string, message?:string){
  if(message)errors.set(id,message);else errors.delete(id);
  const el=document.querySelector<HTMLElement>('[data-work-error="'+CSS.escape(id)+'"]');
  if(el)el.textContent=message||"";
}
export function workDetail(handoff:Handoff) {
  const id=escapeHtml(handoff.operationId);
  const target=deskBoard()?.targets.find(t=>t.id===handoff.targetAccountId)?.name;
  return '<details><summary>'+handoffStatusLabel(handoff.status)+(target?" · "+escapeHtml(target):"")+
    '</summary>'+escapeHtml(handoff.resultSummary||"等待电脑核对原任务")+'<small>'+id+'</small></details>'+
    '<small role="status" data-work-error="'+id+'">'+escapeHtml(errors.get(handoff.operationId)||"")+'</small>';
}

// Only operation metadata persists locally. The desktop owns the task and its content.
function pendingKey(task:DeskTask){return ["sharky.work",deskDevice(),task.id,task.updatedAtMs].join(".")}
function pending(task:DeskTask){
  const raw=localStorage.getItem(pendingKey(task));
  if(!raw)return;
  const [operationId,targetAccountId]=raw.split("/");
  return {operationId,targetAccountId,status:"unknown" as const,updatedAtMs:0};
}

function choice(key:string,targets:WorkTarget[]){
  const explicit=selections.get(key);
  return explicit?targets.find(t=>t.id===explicit):targets.find(t=>t.sharky&&t.ready)||targets.find(t=>t.ready)||targets.find(t=>t.sharky);
}

function populate(box:HTMLElement,key:string,targets:WorkTarget[]){
  const selected=choice(key,targets);
  const button=document.createElement("button");
  button.type="button";button.className="give-sharky";
  button.textContent="交给 "+(selected?.sharky?"Sharky":selected?.name || (selections.has(key)?"已失效账号":"Sharky"));
  button.disabled=!deskWorkReady()||!selected?.ready||submitting.has(key);
  button.dataset.selectedAccount=selected?.id||"";
  const label=document.createElement("label");
  label.className="work-choose";label.textContent="⌄";
  const menu=document.createElement("select");
  menu.setAttribute("aria-label","选择处理人");
  menu.append(new Option("选择处理人","",false,!selected));
  menu.options[0].disabled=true;
  for(const t of targets) {
    const option=new Option([t.sharky?"Sharky":t.name,t.provider,t.id.slice(-6),t.ready?"":t.reason||"暂不可用"].filter(Boolean).join(" · "),t.id,false,t===selected);
    option.disabled=!t.ready;menu.append(option);
  }
  if(targets.length&&!targets.some(t=>/^(dot|gpt)$/i.test(t.provider))){
    const unsupported=new Option("Dot / GPT · 电脑尚未提供交接能力","");
    unsupported.disabled=true;menu.append(unsupported);
  }
  menu.disabled=!deskWorkReady()||submitting.has(key);
  menu.onchange=()=>{selections.set(key,menu.value);populate(box,key,targets);haptic("selection")};
  label.append(menu);
  box.replaceChildren(button,label);
  if(deskWorkReady()&&!selected?.ready){
    const help=document.createElement("small");
    help.textContent=selected?.reason||"处理人未核验，请另选账号";
    box.append(help);
  }
}

export function workChooser(group:string,id:string,revision:number) {
  return '<div class="work-chooser" data-work-origin="'+escapeHtml(group)+'" data-work-id="'+escapeHtml(id)+'" data-revision="'+revision+'"></div>';
}

function draftReview(task:DeskTask,target:WorkTarget):Promise<string|null>{
  return new Promise(resolve=>{
    const dialog=document.createElement("dialog");
    dialog.className="work-review";
    dialog.setAttribute("aria-labelledby","work-review-title");
    dialog.innerHTML='<form method="dialog"><h3 id="work-review-title">交给 '+escapeHtml(target.sharky?"Sharky":target.name)+'</h3>'+
      '<small></small><strong></strong><label>核对要求<textarea rows="4" maxlength="1200" required></textarea></label>'+
      '<p>新开旁聊分析这条记录，不重跑原任务。</p><footer><button value="cancel" formnovalidate>取消</button>'+
      '<button value="submit" data-submit-review>提交核对</button></footer></form>';
    dialog.querySelector("strong")!.textContent=task.title;
    dialog.querySelector("small")!.textContent=[task.source,task.owner,date(task.updatedAtMs)].filter(Boolean).join(" · ");
    const text=dialog.querySelector("textarea")!;
    text.value=task.status==="failed"?"核对这次失败的原因、后续是否恢复，给出处理建议。":"核对这条记录的最新进展，列出仍需我处理的事项。";
    text.oninput=()=>{dialog.querySelector<HTMLButtonElement>("[data-submit-review]")!.disabled=!text.value.trim()};
    dialog.onclose=()=>{
      resolve(dialog.returnValue==="submit"&&text.value.trim()?text.value.trim():null);
      dialog.remove();
    };
    document.body.append(dialog);dialog.showModal();dialog.querySelector("button")!.focus({preventScroll:true});
  });
}

function reviewTargets(task:DeskTask|undefined,targets:WorkTarget[]){
  return task?.reviewId ? targets.filter(t=>t.reviewReady&&t.ready) : targets;
}

function handoffError(error:unknown){
  const code=String(error).match(/交接接口 HTTP (400|401|403|409|423|429)$/)?.[1];
  if(!code)return "";
  return ({"400":"交接信息不完整，请刷新后核对","401":"手机配对已失效，请重新连接","403":"此手机没有交接权限",
    "409":"任务或处理人已变化，已停止交接，请刷新核对","423":"请先解锁电脑工作台","429":"提交过于频繁，请稍后核对"} as Record<string,string>)[code];
}

const date=(v:number)=>new Date(v).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
function renderDesktop(task:DeskTask){
  const wait=pending(task);
  const state=!task.operationId && typeof task.sourceState==="string" && /^[\u4e00-\u9fff]{2,12}$/.test(task.sourceState)
    ? task.sourceState : task.reviewState || handoffStatusLabel(task.status);
  const summary=task.operationId?'<details><summary>查看进度</summary>'+escapeHtml(task.resultSummary||"等待确认")+'<small>'+escapeHtml(task.operationId)+'</small></details>':
    wait?'<button type="button" class="desk-state" data-query-desktop="'+escapeHtml(task.id)+'">结果待核对 · 查询原任务</button>':
    task.canDelegate||task.reviewId?workChooser("",task.id,task.updatedAtMs):
    (task.status==="failed"||task.status==="needs_attention")?'<small>当前来源未开放交接，请在电脑核对原事项</small>':"";
  return '<article><div class="work-computer"><strong>'+escapeHtml(task.title)+'</strong><small>'+
    escapeHtml(["电脑",task.source,task.owner,state,date(task.updatedAtMs)].filter(Boolean).join(" · "))+
    '</small></div>'+summary+'</article>';
}

export function bindWorkBoard(state:ManagerSnapshot,tab:number,save:Save){
  const board=deskBoard();
  const tasks=board?.tasks||[];
  const sources=document.querySelector<HTMLElement>("[data-work-sources]");
  const refreshButton=document.querySelector<HTMLButtonElement>("[data-refresh-work]");
  if(refreshButton){
    refreshButton.onclick=async()=>{
      refreshButton.disabled=true;refreshButton.textContent="刷新中";
      try{await refreshDesk()}
      finally{refreshButton.disabled=false;refreshButton.textContent="刷新"}
    };
  }
  const sourceNames=[...new Set(tasks.map(t=>t.source))];
  const source=sources?.dataset.active||"";
  const active=sourceNames.includes(source)?source:"";
  if(sources){
    const offset=sources.scrollLeft;
    sources.dataset.active=active;
    sources.replaceChildren(...(board?["",...sourceNames]:[]).map(name=>{
      const item=document.createElement("button");
      item.type="button";
      item.textContent=(name||"电脑全部")+" "+tasks.filter(t=>!name||t.source===name).length;
      item.setAttribute("aria-pressed",String(active===name));
      item.onclick=()=>{sources.dataset.active=name;bindWorkBoard(state,tab,save)};
      return item;
    }));
    sources.scrollLeft=offset;
  }
  const selected=tasks.filter(t=>!active||t.source===active);
  const count=[0,0,0,0,0];
  const rows=selected.filter(task=>{
    const i=workBucket(task.status);count[i]++;
    return tab===i;
  }).sort((a,b)=>b.updatedAtMs-a.updatedAtMs);
  const indicator=document.querySelector<HTMLElement>(".work-stack .desk-state[data-tide-open]");
  if(indicator)indicator.textContent=deskWorkReason()+(board?" · "+date(board.observedAt):"")+" ›";
  document.querySelectorAll<HTMLElement>("[data-work-tab]").forEach(b=>{
    const n=b.querySelector("b")!;
    n.dataset.localCount??=n.textContent||"0";
    const total=Number(n.dataset.localCount)+count[Number(b.dataset.workTab)];
    n.textContent=(!board || board.partial) ? (total?total+"+":"—") : String(total);
    n.title=(!board||board.partial)?"仅显示已核实的任务":"群聊和电脑任务总数";
  });
  const list=document.querySelector<HTMLElement>("[data-desk-list]");
  if(list){
    const expanded=list.querySelector<HTMLDetailsElement>("[data-more-work]")?.open;
    const open=new Set([...list.querySelectorAll("article details[open] small")].map(el=>el.textContent));
    // A desktop can contribute over 100 rows. Keep the WeChat accounts in reach.
    const previous=rows.filter(task=>tab===0&&task.status==="failed"&&!task.operationId&&
      new Date(task.updatedAtMs).toDateString()!==new Date().toDateString());
    const earlier=list.querySelector<HTMLDetailsElement>("[data-earlier-work]")?.open;
    const recent=rows.filter(task=>!previous.includes(task));
    const first=recent.slice(0,2).map(renderDesktop).join("");
    const more=recent.length>2?'<details data-more-work'+(expanded?' open':'')+'><summary>其余 '+
      (recent.length-2)+' 条电脑任务</summary>'+recent.slice(2).map(renderDesktop).join("")+'</details>':"";
    list.innerHTML=first+more+(previous.length?'<details data-earlier-work'+(earlier?' open':'')+
      '><summary>较早的失败记录 · '+previous.length+'</summary>'+previous.map(renderDesktop).join("")+'</details>':"");
    for(const details of list.querySelectorAll<HTMLDetailsElement>("article details"))if(open.has(details.querySelector("small")?.textContent||""))details.open=true;
    const empty=document.querySelector<HTMLElement>("[data-work-empty]");
    if(empty){
      empty.hidden=rows.length>0;
      empty.textContent=!board?"本机暂无此类任务，电脑数据尚未确认":board.partial?"已同步的来源暂无此类任务":"暂无此类任务";
    }
  }
  document.querySelectorAll<HTMLButtonElement>("[data-query-desktop]").forEach(btn=>btn.onclick=async()=>{
    const task=tasks.find(t=>t.id===btn.dataset.queryDesktop);
    const prior=task&&pending(task);
    if(!task||!prior)return;
    btn.disabled=true;
    try{
      const receipt=await invoke<Record<string,unknown>>("desk_request",{action:"work-status",payload:{operation_id:prior.operationId}});
      const result=readWorkReceipt(receipt,task.reviewId||task.id,prior);
      confirmation(handoffStatusLabel(result.status));
      await refreshDesk();
    }catch{confirmation("电脑尚未确认原操作，未重复提交")}
    finally{btn.disabled=false}
  });
  document.querySelectorAll<HTMLElement>(".work-chooser").forEach(box=>{
    const gid=box.dataset.workOrigin!,cid=box.dataset.workId!,revision=Number(box.dataset.revision);
    const key=JSON.stringify([gid,cid,revision]);
    const getTargets=()=>reviewTargets(gid?undefined:deskBoard()?.tasks.find(t=>t.id===cid),deskBoard()?.targets||[]);
    populate(box,key,getTargets());
    box.onclick=async event=>{
      const button=event.target instanceof Element?event.target.closest<HTMLButtonElement>(".give-sharky"):null;
      if(!button||button.disabled||submitting.has(key))return;
      const target=choice(key,getTargets());
      if(!deskWorkReady()||!target?.ready||target.id!==button.dataset.selectedAccount){
        confirmation("处理账号已变化，请刷新后重新选择");return;
      }
      const groupCard=gid?state.groupChats.find(g=>g.id===gid)?.taskCards?.find(c=>c.id===cid):null;
      const task=gid?null:deskBoard()?.tasks.find(t=>t.id===cid);
      if((gid&&(!groupCard||groupCard.handoff||!["todo","blocked"].includes(groupCard.status)))||
        (!gid&&(!task||!task.canDelegate&&!task.reviewId||task.operationId||pending(task)))||
        (groupCard||task)?.updatedAtMs!==revision){
        confirmation("任务已变化，请刷新后核对");return;
      }
      const title=(groupCard||task)!.title;
      let instruction=groupCard?.stepLabel?.trim()||title;
      const taskId=task?.reviewId||cid;
      if(task?.reviewId){
        const edited=await draftReview(task,target);
        if(!edited)return;
        const current=deskBoard()?.tasks.find(t=>t.id===cid);
        if(!current||current.reviewId!==taskId||current.operationId||pending(current)||current.updatedAtMs!==revision||
          current.title!==title||current.status!==task.status||!deskWorkReady()||
          choice(key,getTargets())?.id!==target.id||submitting.has(key)){
          confirmation("事项已更新，请核对后再交接");return;
        }
        instruction=edited;
      }
      const operationId=crypto.randomUUID();
      const prior:Handoff={operationId,targetAccountId:target.id,status:"unknown",updatedAtMs:0};
      submitting.add(key);button.disabled=true;
      try{
        if(gid){
          if(!await save(gid,cid,prior,revision)){confirmation("任务登记失败，未派发");return}
        }else{
          localStorage.setItem(pendingKey(task!),operationId+"/"+target.id);
        }
        const receipt=await invoke<Record<string,unknown>>("desk_request",{action:"handoff",payload:{
          operation_id:operationId,task_card_id:taskId,title,target_account_id:target.id,
          source_kind:gid?"group":"desktop",card_revision:revision,
          instruction,
        }});
        const result=readWorkReceipt(receipt,taskId,prior);
        if(gid&&!await save(gid,cid,result))throw Error("原任务状态待核对");
        confirmation(target.name+" · "+handoffStatusLabel(result.status));
        haptic(["failed","expired","unknown"].includes(result.status)?"warning":"success");
      }catch(error){
        const reason=handoffError(error);
        if(reason&&task){
          localStorage.removeItem(pendingKey(task));
          confirmation(reason);haptic("warning");return;
        }
        workFailure(operationId,"交接结果待核对，将按原编号查询");
        confirmation("交接结果待核对，未重复提交");haptic("warning");
      }finally{
        submitting.delete(key);
        if(box.isConnected)populate(box,key,getTargets());
        if(task&&box.isConnected)bindWorkBoard(state,tab,save);
        void refreshDesk();
      }
    };
  });
}
