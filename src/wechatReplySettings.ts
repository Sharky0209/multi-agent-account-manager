import {invoke} from "@tauri-apps/api/core";
import {installWechatBackSwipe} from "./wechatBackSwipe";

type Route="dot"|"brain"|"local"|"rules";
type Control={ok:boolean; enabled:boolean; listener:boolean; overrideCount:number; epoch:number; operationId?:string};
type Brain={available:boolean;name:string};
let dialog:HTMLDialogElement|undefined;
let openBrain:()=>void;
export function bindBrainSettings(open:()=>void){openBrain=open}
const remote=(action:string,payload?:unknown)=>invoke<Control>("desk_request",{action,payload});
const storage="sharky.wechat.";
export function replyRoute():Route{
  const route=localStorage.getItem(storage+"route");
  return route==="brain"||route==="local"||route==="rules"?route:"dot";
}
export function autoDraft(){return localStorage.getItem(storage+"autoDraft")==="yes"}
export function islandEnabled(){return localStorage.getItem(storage+"island")!=="off"}
export function updateIsland(live:boolean){
  return invoke<{authorized:boolean;enabled:boolean}>("wechat_todo_local",{action:"activity",payload:{live}});
}

export function closeReplySettings(){
  if(!dialog?.open)return false;
  dialog.close();
  return true;
}
export async function openReplySettings(){
  if(dialog?.open)return;
  const el=dialog=document.createElement("dialog");
  el.className="wx-reply-settings";
  el.setAttribute("aria-label","微信回复与提醒");
  const ios=document.documentElement.dataset.platform==="ios";
  el.innerHTML=`<div class="wx-settings-form">
    <header><strong>微信回复与提醒</strong><button type="button" data-dismiss aria-label="关闭">×</button></header>
    <section>
      <label>生成建议时使用<select data-route>
        <option value="dot">Dot 优先 · 电脑端</option>
        <option value="brain">本机内置大脑 · API Key</option>
        <option value="local">电脑本地模型接口</option>
        <option value="rules">仅本地规则</option>
      </select></label>
      <p data-tip></p>
      <button type="button" data-brain>配置内置大脑 / API Key　›</button>
      <small data-model>正在读取本机模型…</small>
      <label class="wx-setting-check"><input type="checkbox" data-draft>打开聊天时自动起草</label>
      <small>仅补充没有建议的普通消息，跳过推广。草稿不会自动发送。</small>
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
      <small data-island>按应用通知设置提醒新增待办。只显示数量，不显示私聊内容。推广不计入提醒。</small>
    </section>
    <footer><button type="button" data-dismiss>关闭</button><button type="button" data-save class="wx-primary">保存偏好</button></footer>
    <small role="status" data-note></small></div>`;
  document.body.append(el);
  el.onclose=()=>{el.remove();if(dialog===el)dialog=undefined};
  el.showModal();
  installWechatBackSwipe(el,()=>el.open,closeReplySettings);
  const get=<T extends HTMLElement=HTMLElement>(q:string)=>el.querySelector<T>("[data-"+q+"]")!;
  const select=get<HTMLSelectElement>("route"),draft=get<HTMLInputElement>("draft");
  select.value=replyRoute();
  draft.checked=autoDraft();
  const live=get<HTMLInputElement>("live");
  if(live)live.checked=islandEnabled();
  const tips:Record<Route,string>={
    dot:"仅在生成时把本轮消息和少量前文交给 Dot。失败时使用电脑模型或本地规则。",
    brain:"复用本机大脑选中的 API 模型，在手机上请求。无需重复填写密钥。",
    local:"调用电脑上已配置的 Magpie 模型网关，服务可能转发给模型提供方。",
    rules:"不调用模型，只用本地模板起草，复杂消息可能没有建议。",
  };
  const tip=()=>get("tip").textContent=tips[select.value as Route];
  select.onchange=tip;tip();
  el.querySelectorAll<HTMLButtonElement>("[data-dismiss]").forEach(b=>b.onclick=closeReplySettings);
  get("brain").onclick=()=>{
    el.close();
    document.querySelector<HTMLDialogElement>("dialog.wx-todo[open]")?.close();
    openBrain();
  };
  let brain:Brain|undefined;
  void invoke<Brain>("wechat_todo_local",{action:"brain-status"}).then(b=>{
    brain=b;
    get("model").textContent=b?.available?"已选模型 · "+b.name:"请在内置大脑中选择 API 模型";
  }).catch(()=>{get("model").textContent="本机模型状态暂不可用"});
  get("save").onclick=async()=>{
    if(select.value==="brain"&&!brain?.available){
      get("note").textContent="请先点「配置内置大脑 / API Key」选择模型";return;
    }
    localStorage.setItem(storage+"route",select.value);
    localStorage.setItem(storage+"autoDraft",draft.checked?"yes":"no");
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
