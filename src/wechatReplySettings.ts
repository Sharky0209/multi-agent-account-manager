import {invoke} from "@tauri-apps/api/core";
import {escapeHtml} from "./i18n";

type Settings={provider:"dot"|"api"|"local";apiUrl:string;model:string;hasKey:boolean;dotAvailable:boolean;autoReply:boolean};
let dialog:HTMLDialogElement|undefined;
const call=<T>(action:string,payload?:unknown)=>invoke<T>("wechat_todo_local",{action,payload});
const remote=<T>(action:string,payload?:unknown)=>invoke<T>("desk_request",{action:`wechat-${action}`,payload});
async function settingsCall<T>(action:string,payload?:unknown){
  try{return await call<T>(action,payload)}catch{return await remote<T>(action,payload)}
}
const esc=(v:unknown)=>escapeHtml(String(v??""));

export async function openReplySettings(){
  if(dialog?.open)return;
  let settings:Settings;
  try{settings=await settingsCall<Settings>("model");}
  catch{settings={provider:"dot",apiUrl:"https://api.openai.com/v1/chat/completions",model:"",hasKey:false,dotAvailable:false,autoReply:false};}
  dialog=document.createElement("dialog");dialog.className="wx-reply-settings";
  dialog.innerHTML=`<form method="dialog" class="wx-settings-form">
    <header><strong>回复设置</strong><button value="cancel" aria-label="关闭">×</button></header>
    <p class="wx-settings-note">建议只生成草稿。真实发送仍由电脑端权限和确认链路控制。</p>
    <label>优先线路<select data-setting="provider"><option value="dot" ${settings.provider==="dot"?"selected":""}>Dot（优先）</option><option value="api" ${settings.provider==="api"?"selected":""}>API Key</option><option value="local" ${settings.provider==="local"?"selected":""}>本地规则</option></select></label>
    <label>API 地址<input data-setting="apiUrl" value="${esc(settings.apiUrl)}" placeholder="https://api.openai.com/v1/chat/completions"></label>
    <label>模型<input data-setting="model" value="${esc(settings.model)}" placeholder="例如 gpt-4o-mini"></label>
    <label>API Key<input data-setting="apiKey" type="password" autocomplete="off" placeholder="${settings.hasKey?"已保存，留空保持不变":"仅保存到本机保护存储"}"></label>
    <label class="wx-setting-check"><input data-setting="autoReply" type="checkbox" ${settings.autoReply?"checked":""}>电脑端自动回复开关</label>
    <small class="wx-settings-status">${settings.dotAvailable?"Dot 已就绪":"Dot 当前不可用，可用 API 或本地规则"}</small>
    <footer><button value="cancel">取消</button><button id="wx-reply-settings-save" value="default" class="wx-primary">保存</button></footer>
  </form>`;
  document.body.append(dialog);dialog.showModal();
  dialog.querySelector("#wx-reply-settings-save")?.addEventListener("click",async e=>{
    e.preventDefault();
    const get=(name:string)=>dialog?.querySelector<HTMLInputElement|HTMLSelectElement>(`[data-setting="${name}"]`);
    const button=e.currentTarget as HTMLButtonElement;button.disabled=true;
    try{await settingsCall("save-model",{provider:(get("provider") as HTMLSelectElement).value,apiUrl:(get("apiUrl") as HTMLInputElement).value.trim(),model:(get("model") as HTMLInputElement).value.trim(),apiKey:(get("apiKey") as HTMLInputElement).value,autoReply:(get("autoReply") as HTMLInputElement).checked});dialog?.close();}
    catch{button.disabled=false;const note=dialog?.querySelector(".wx-settings-status");if(note)note.textContent="保存失败，请检查电脑连接和配置";}
  });
  dialog.addEventListener("close",()=>{dialog?.remove();dialog=undefined},{once:true});
}
export function closeReplySettings(){if(dialog?.open){dialog.close();return true}return false}
