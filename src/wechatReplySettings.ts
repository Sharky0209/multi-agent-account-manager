import {invoke} from "@tauri-apps/api/core";
import {islandFocus,fleetPending} from "./sharkyActivity";
import {installWechatBackSwipe} from "./wechatBackSwipe";

type Route="assistant"|"dot"|"brain"|"local"|"rules";
type Control={ok:boolean; enabled:boolean; listener:boolean; overrideCount:number; epoch:number; operationId?:string};
type BrainTarget={id:string;name:string;provider:string;family?:string};
type Brain={available:boolean;name:string;provider:string;reason?:string;targets:BrainTarget[]};
const sharedConversation=(p:string)=>p==="dot";
const family=(target:BrainTarget)=>target.family||target.provider;
const modelLabel=(target:BrainTarget)=>target.provider==="api"?
  (family(target)==="gpt"?"GPT API · ":"自定义 API · ")+target.name:target.name;
const brainStatus=()=>invoke<Brain>("wechat_todo_local",{action:"brain-status"});
let dialog:HTMLDialogElement|undefined;
type OpenBrain=(restore?:()=>void)=>void;
let openBrain:OpenBrain;
// Respect explicit WeChat preferences. A sole selected Muse can also be
// used on a manual tap before the user has ever saved WeChat settings.
let implicitMuse:string|undefined;
export function bindBrainSettings(open:OpenBrain, keys:string[]){
  openBrain=open;
  implicitMuse=keys.length===1 && keys[0].startsWith("muse:")?keys[0]:undefined;
}
const remote=(action:string,payload?:unknown)=>invoke<Control>("desk_request",{action,payload});
const storage="sharky.wechat.";
export function replyRoute():Route{
  const route=localStorage.getItem(storage+"route");
  if(!route && implicitMuse)return "brain";
  return route==="brain"||route==="local"||route==="rules"||route==="dot"?route:"assistant";
}
export function draftLabel(){
  const provider=localStorage.getItem(storage+"provider")||(implicitMuse?"muse":"");
  return ({muse:"Muse",dot:"Dot",api:"API",gemini:"Gemini"} as Record<string,string>)[provider]||"内置大脑";
}
export function autoDraft(){
  if(replyRoute()==="brain"&&draftLabel()==="Muse"&&localStorage.getItem(storage+"autoDraft")===null)return true;
  return !!localStorage.getItem(storage+"route") && localStorage.getItem(storage+"autoDraft")==="yes" &&
    !(replyRoute()==="brain" && sharedConversation(localStorage.getItem(storage+"provider")||""));
}
export async function draftTarget(){
  const status=await brainStatus();
  const explicit=!!localStorage.getItem(storage+"brainId");
  const id=explicit?localStorage.getItem(storage+"brainId"):implicitMuse;
  const provider=explicit?localStorage.getItem(storage+"provider"):"muse";
  const target=status.targets.find(t=>t.id===id&&t.provider===provider);
  if(!target || !status.available)throw Error("已选大脑不可用，请在回复设置中重新选择");
  return target;
}
export function confirmSharedDraft(target:BrainTarget):Promise<boolean>{
  if(!sharedConversation(target.provider))return Promise.resolve(true);
  return new Promise(resolve=>{
    const sheet=document.createElement("dialog");
    sheet.className="wx-reply-settings";
    sheet.innerHTML='<form method="dialog" class="wx-settings-form"><header><strong>使用已选账号起草</strong></header><p></p><footer><button value="cancel">取消</button><button class="wx-primary" value="yes">仅本次生成</button></footer></form>';
    sheet.querySelector("p")!.textContent=target.name+" 会在该账号已有会话中收到本轮消息和少量前文，服务端可能保留记录。不会发送微信。";
    document.body.append(sheet);
    sheet.onclose=()=>{sheet.remove();resolve(sheet.returnValue==="yes")};
    sheet.showModal();
  });
}
export function islandEnabled(){return localStorage.getItem(storage+"island")!=="off"}
let drafting="";
let islandQueue:Promise<void>=Promise.resolve();
document.addEventListener("sharky-activity",()=>void updateIsland(islandEnabled()).catch(()=>console.warn("实时活动暂不可用")));
export function updateIsland(live:boolean){
  const focus=islandEnabled()?islandFocus():"";
  const payload={live:live||!!focus,drafting:focus||(live?drafting:""),workCount:fleetPending(),preview:localStorage.getItem(storage+"preview")==="on"};
  const next=islandQueue.then(()=>invoke<{authorized:boolean;enabled:boolean}>("wechat_todo_local",{action:"activity",payload}));
  // A failed ActivityKit request must not block the following update.
  islandQueue=next.then(()=>{},()=>{});
  return next;
}
export function showDraftActivity(target?:BrainTarget){
  drafting=target?family(target):"";
  if(document.documentElement.dataset.platform==="ios"&&islandEnabled())
    void updateIsland(true).catch(()=>console.warn("起草状态暂时无法显示在灵动岛"));
}

export function closeReplySettings(){
  if(!dialog?.open)return false;
  dialog.close();
  return true;
}
export async function openReplySettings(fromBrain=false, restore?:()=>void, preferred?:string){
  if(dialog?.open)return;
  const el=dialog=document.createElement("dialog");
  el.className="wx-reply-settings";
  el.setAttribute("aria-label","微信回复与提醒");
  const ios=document.documentElement.dataset.platform==="ios";
  el.innerHTML=`<div class="wx-settings-form">
    <header><strong>微信回复与提醒</strong><button type="button" data-dismiss aria-label="关闭">×</button></header>
    <section>
      <label>生成建议时使用<select data-route>
        <option value="assistant">电脑未回复助手</option>
        <option value="dot">Dot 优先 · 电脑端</option>
        <option value="brain">本机内置大脑 · 账号 / API</option>
        <option value="local">电脑本地模型接口</option>
        <option value="rules">仅本地规则</option>
      </select></label>
      <p data-tip></p>
      <label data-pick hidden>用于微信的账号或模型<select data-target></select></label>
      <button type="button" data-brain>选择 AI 账号 / 配置 API Key　›</button>
      <small data-model role="status">正在读取本机模型…</small>
      <label class="wx-setting-check"><input type="checkbox" data-draft>打开聊天时自动起草</label>
      <small>只为缺少建议的非推广消息起草，不会自动发送。</small>
    </section>
    <section><h3>电脑端自动回复</h3>
      <button type="button" data-toggle disabled>正在同步…</button>
      <p data-state role="status"></p>
      <div data-confirm hidden><p></p>
        <button type="button" data-cancel>取消</button><button type="button" data-apply>确认</button>
      </div>
      <button type="button" data-reload hidden>重新读取开关</button>
    </section>
    <section>
      <h3>消息提醒</h3>
      ${ios?'<label class="wx-setting-check"><input type="checkbox" data-live>灵动岛与锁屏实时活动</label>':""}
      ${ios?'<label>灵动岛优先显示<select data-focus><option value="auto">自动 · 当前 Muse 优先</option><option value="muse">Muse 会话</option><option value="codex">电脑 Codex 完成</option><option value="work">WORK 待处理</option><option value="wechat">微信待办</option></select></label><label class="wx-setting-check"><input type="checkbox" data-preview>通知显示联系人和消息摘要</label>':""}
      <small data-island>微信新增提醒排除推广。实时活动随前台收到的状态更新，系统挂起后可能延迟。</small>
    </section>
    <footer><small role="status" data-note></small><button type="button" data-dismiss>关闭</button><button type="button" data-save class="wx-primary">保存偏好</button></footer></div>`;
  document.body.append(el);
  el.onclose=()=>{el.remove();if(dialog===el)dialog=undefined;restore?.()};
  el.showModal();
  installWechatBackSwipe(el,()=>el.open,closeReplySettings);
  const get=<T extends HTMLElement=HTMLElement>(q:string)=>el.querySelector<T>("[data-"+q+"]")!;
  const select=get<HTMLSelectElement>("route"),draft=get<HTMLInputElement>("draft");
  select.value=fromBrain?"brain":replyRoute();
  draft.checked=autoDraft();
  const live=get<HTMLInputElement>("live");
  if(live){
    live.checked=islandEnabled();
    get<HTMLSelectElement>("focus").value=localStorage.getItem(storage+"focus")||"auto";
    get<HTMLInputElement>("preview").checked=localStorage.getItem(storage+"preview")==="on";
  }
  const tips:Record<Route,string>={
    assistant:"优先显示电脑已有选项，换一组时使用当前联系人的风格和记忆。",
    dot:"仅在生成时把本轮消息和少量前文交给 Dot。失败时使用电脑模型或本地规则。",
    brain:"从内置大脑选一个账号或 API 生成三条建议。账号不可用时不会改用其他账号。",
    local:"调用电脑上已配置的 Magpie 模型网关，服务可能转发给模型提供方。",
    rules:"不调用模型，只用本地模板起草，复杂消息可能没有建议。",
  };
  const chooser=get<HTMLSelectElement>("target");
  let targets:BrainTarget[]=[];
  const chosen=()=>targets.find(t=>t.id===chooser.value);
  const tip=()=>{
    const accountMode=select.value==="brain";
    get("pick").hidden=!accountMode||!targets.length;
    get("note").textContent="";
    const provider=accountMode?chosen()?.provider:"";
    draft.disabled=!!provider&&sharedConversation(provider);
    if(draft.disabled)draft.checked=false;
    get("tip").textContent=draft.disabled?"该账号使用已有会话，每次起草都将单独确认。":
      provider==="muse"?"使用手机已登录的 Muse 新建旁聊，电脑离线时可根据已同步的消息起草。需要手机联网，可附本轮最多 3 张缩略图。服务端会保留记录。":tips[select.value as Route];
    if(chosen())get("model").textContent=(accountMode?"已选模型 · ":"内置大脑可用 · ")+modelLabel(chosen()!);
  };
  chooser.onchange=tip;
  select.onchange=tip;tip();
  el.querySelectorAll<HTMLButtonElement>("[data-dismiss]").forEach(b=>b.onclick=closeReplySettings);
  get("brain").onclick=()=>{
    const resume=restore;
    restore=undefined;
    el.close();
    document.querySelector<HTMLDialogElement>("dialog.wx-todo[open]")?.close();
    openBrain(resume);
  };
  void brainStatus().then(b=>{
    targets=b?.available&&Array.isArray(b.targets)?b.targets:[];
    const pinned=preferred||localStorage.getItem(storage+"brainId")||implicitMuse;
    const missing=pinned&&!targets.some(t=>t.id===pinned);
    if(missing)chooser.add(new Option("原账号已移除，请重新选择",""));
    for(const t of targets){
      const duplicate=targets.some(other=>other!==t&&modelLabel(other)===modelLabel(t));
      chooser.add(new Option(modelLabel(t)+(duplicate?" · "+t.id.slice(-6):""),t.id));
    }
    if(pinned&&!missing)chooser.value=pinned;
    get("model").textContent=missing?"之前的账号已不可用，请重新选择。":b?.reason||"请在内置大脑勾选已登录账号或配置 API。";
    tip();
  }).catch(()=>{get("model").textContent="本机模型状态暂不可用"});
  get("save").onclick=async()=>{
    if(select.value==="brain"){
      const target=chosen();
      if(!target){get("note").textContent="请先选择可用的账号或 API 模型";return}
      localStorage.setItem(storage+"brainId",target.id);
      localStorage.setItem(storage+"provider",target.provider);
    }
    localStorage.setItem(storage+"route",select.value);
    localStorage.setItem(storage+"autoDraft",draft.checked?"yes":"no");
    if(live){
      localStorage.setItem(storage+"focus",get<HTMLSelectElement>("focus").value);
      localStorage.setItem(storage+"preview",get<HTMLInputElement>("preview").checked?"on":"off");
    }
    if(live && live.checked!==islandEnabled()){
      localStorage.setItem(storage+"island",live.checked?"on":"off");
      try{
        const result=await updateIsland(live.checked);
        if(live.checked&&!result.authorized){
          get("note").textContent="偏好已保存。请检查实时活动权限和系统版本。";return;
        }
      }catch{get("note").textContent="偏好已保存，实时活动待下次同步时更新";return}
    }
    el.close();
    document.dispatchEvent(new Event("sharky-reply-changed"));
  };
  let current:Control|undefined;
  const toggle=get<HTMLButtonElement>("toggle"),confirm=get("confirm"),apply=get<HTMLButtonElement>("apply");
  const reload=get<HTMLButtonElement>("reload");
  const show=async(note="",desired?:boolean)=>{
    toggle.disabled=true;reload.hidden=true;confirm.hidden=true;current=undefined;
    try{
      const state=await remote("wechat-auto");
      if(state?.ok!==true||typeof state.enabled!=="boolean"||!Number.isSafeInteger(state.epoch))throw Error();
      current=state;
      toggle.textContent=state.enabled?"全局已开启　·　关闭":"全局已关闭　·　开启";
      toggle.disabled=false;
      const extra=state.overrideCount+" 位联系人有单独设置"+(!state.enabled&&state.listener?"，仍有单独设置生效":"");
      get("state").textContent=(desired!=null && state.enabled!==desired?"状态与请求不一致，请核对。":note)+extra+"。";
    }catch{
      toggle.textContent="开关状态未知";reload.hidden=false;
      get("state").textContent="未能核实电脑状态，请检查 SharkyLink。";
    }
  };
  reload.onclick=()=>void show();
  toggle.onclick=()=>{
    if(!current)return;
    confirm.hidden=false;
    confirm.querySelector("p")!.textContent=current.enabled?"关闭电脑全局回复后，单独开启的联系人仍然有效。":"将对电脑助手管辖的私聊启用真实自动发送，沿用各联系人的单独设置。";
    apply.textContent=current.enabled?"确认关闭":"确认开启";
  };
  get("cancel").onclick=()=>{confirm.hidden=true};
  apply.onclick=async()=>{
    if(!current||apply.disabled||confirm.hidden)return;
    const desired=!current.enabled,operationId=crypto.randomUUID();
    apply.disabled=toggle.disabled=true;confirm.hidden=true;
    get("state").textContent="正在核实电脑端结果…";
    let note="未确认原请求，以下为当前状态。";
    try{
      const result=await remote("wechat-auto-set",{operationId,expectedEpoch:current.epoch,enabled:desired,
        confirmed:true,createdAtMs:Date.now()});
      if(result.ok===true&&result.operationId===operationId&&result.enabled===desired)note="电脑已核验。";
    }catch{/* A lost response only permits a status read, never another write. */}
    await show(note,desired);apply.disabled=false;
  };
  await show();
}
