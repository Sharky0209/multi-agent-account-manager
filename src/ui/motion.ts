import { invoke } from "@tauri-apps/api/core";

// Capture only explicit actions. Background snapshots must never animate the list.
export function rowMotion(rows: HTMLElement[], skip?: HTMLElement) {
  if (document.documentElement.matches('[data-reduce-motion="true"],[data-perf-mode="true"]') || matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  const first = new Map(rows.filter(r=>r!==skip).map(r=>[r.dataset.chatEntryId || r.dataset.switchUuid,r.getBoundingClientRect().top]));
  return (next: HTMLElement[]) => {
    for(const row of next){
      const old = first.get(row.dataset.chatEntryId || row.dataset.switchUuid);
      if(old===undefined) continue;
      const dy=old-row.getBoundingClientRect().top;
      if(dy) row.animate([{transform:'translateY('+dy+'px)'},{transform:'none'}],{duration:180,easing:'cubic-bezier(.22,1,.36,1)'});
    }
  };
}

export type HapticKind = "light" | "medium" | "selection" | "success" | "warning" | "error";

let lastHapticAt = 0;

/** iOS WKWebView has no navigator.vibrate and Android WebView needs the VIBRATE
 * permission, so the mobile shell routes touch feedback through the native
 * account-session bridge. Desktop keeps the browser Vibration API fallback. */
export function haptic(kind: HapticKind = "light"){
  if (localStorage.getItem("sharky.haptics")==="off" || document.hidden) return;
  const now = Date.now();
  if(now - lastHapticAt < 40) return;
  lastHapticAt = now;
  const platform = document.documentElement.dataset.platform;
  if(platform === "ios" || platform === "android"){
    void invoke("haptic_feedback", { kind }).catch(() => {
      try { navigator.vibrate?.(kind === "light" ? 8 : 14) } catch { /* optional */ }
    });
    return;
  }
  try { navigator.vibrate?.(kind === "light" ? 8 : 14) } catch { /* optional */ }
}

export function tapFeedback(){ haptic("light") }

export function glint(target: Element | null){
  if(!target || matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.reduceMotion==='true')return;
  const rect=target.getBoundingClientRect();
  const host=target.closest('dialog') || document.body;
  const origin=host instanceof HTMLDialogElement?host.getBoundingClientRect():{left:0,top:0};
  for(let i=0;i<6;i++){
    const pixel=document.createElement('i');
    const a=i*Math.PI/3+.3;
    pixel.style.cssText='position:fixed;pointer-events:none;z-index:99999;width:3px;height:3px;background:'+(i%2?'#ff9a3c':'#25d6ea');
    pixel.style.left=rect.left+rect.width/2-origin.left+'px';
    pixel.style.top=rect.top+rect.height/2-origin.top+'px';
    host.append(pixel);
    pixel.animate([{opacity:1},{opacity:0,transform:'translate('+Math.cos(a)*26+'px,'+Math.sin(a)*26+'px)'}],{duration:260,easing:'ease-out'}).onfinish=()=>pixel.remove();
  }
}

export function confirmation(text:string){
  const sheet=document.querySelector('dialog[open]') || document.querySelector('.mobile-im-shell');
  if(!sheet)return;
  sheet.querySelector('.neo-confirm')?.remove();
  const note=document.createElement('span');
  note.className='neo-confirm';
  note.setAttribute('role','status');
  note.textContent=text;
  sheet.append(note);
  window.setTimeout(()=>note.remove(),1700);
}
