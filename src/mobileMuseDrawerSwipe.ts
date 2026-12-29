/**
 * Delegation is installed on the persistent app root, not a row that a snapshot
 * will replace. Only a deliberate inward touch on the message screen is ours.
 * The completion callback authorizes a real account session, not a DOM drawer.
 */
export function installMobileMuseDrawerSwipe(
  root: HTMLElement,
  pickAccount: (target: Element, screen: HTMLElement) => string | undefined,
  reveal: (uuid: string) => void,
): void {
  const controls = "input, textarea, select, button, a, [contenteditable], [role=button], .mobile-nav, [data-mobile-tab]";
  let pending: { id: number; x: number; y: number; screen: HTMLElement; target: Element; uuid: string; horizontal: boolean } | undefined;
  let ghost: { until: number; x: number; y: number } | undefined;
  const stop = () => { pending = undefined; };

  root.addEventListener("touchstart", (event) => {
    stop();
    ghost = undefined;
    if (event.touches.length !== 1 || !(event.target instanceof Element) || event.target.closest(controls)) return;
    const screen = event.target.closest<HTMLElement>('.mobile-im-shell[data-screen="messages"]:not(.sharky-swipe-list)');
    const body = event.target.closest(".mobile-im-body");
    if (!screen || !body || !screen.contains(body)) return;
    const touch = event.touches[0];
    const rect = body.getBoundingClientRect();
    if (touch.clientX - rect.left < 0 || touch.clientX - rect.left > 42 ||
        touch.clientY < rect.top + 8 || touch.clientY > rect.bottom - 8) return;
    const uuid = pickAccount(event.target, screen);
    if (uuid) pending = { id: touch.identifier, x: touch.clientX, y: touch.clientY, screen, target: event.target, uuid, horizontal: false };
  }, { capture: true, passive: true });

  root.addEventListener("touchmove", (event) => {
    const p = pending;
    const touch = event.touches[0];
    if (!p || !touch) return;
    if (event.touches.length !== 1 || touch.identifier !== p.id || !p.screen.isConnected ||
        pickAccount(p.target, p.screen) !== p.uuid) { stop(); return; }
    const dx = touch.clientX - p.x, dy = Math.abs(touch.clientY - p.y);
    if (Math.max(Math.abs(dx), dy) < 10 && !p.horizontal) return;
    if (!p.horizontal && (dx <= 0 || dx < dy * .70)) {
      if (dx <= -6 || dy >= 12) stop();
      return;
    }
    p.horizontal = true;
    if (event.cancelable) event.preventDefault();
  }, { capture: true, passive: false });

  root.addEventListener("touchend", (event) => {
    const p = pending;
    stop();
    if (!p?.horizontal || event.touches.length || !p.screen.isConnected || pickAccount(p.target, p.screen) !== p.uuid) return;
    const touch = Array.from(event.changedTouches).find(t => t.identifier === p.id);
    if (!touch) return;
    const dx = touch.clientX - p.x, dy = Math.abs(touch.clientY - p.y);
    const threshold = Math.max(40, Math.min(68, p.screen.getBoundingClientRect().width * 0.16));
    if (dx < threshold || dx < dy * .55) return;
    if (event.cancelable) event.preventDefault();
    ghost = { until: performance.now() + 350, x: touch.clientX, y: touch.clientY };
    reveal(p.uuid);
  }, { capture: true, passive: false });

  root.addEventListener("touchcancel", stop, true);
  root.addEventListener("click", (event) => {
    const fromTouch = (event as MouseEvent & { sourceCapabilities?: { firesTouchEvents?: boolean } }).sourceCapabilities;
    if (!ghost || !event.detail || fromTouch?.firesTouchEvents === false || performance.now() > ghost.until ||
        Math.hypot(event.clientX - ghost.x, event.clientY - ghost.y) > 16) return;
    ghost = undefined;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener("blur", stop);
  window.addEventListener("orientationchange", stop);
}

/** The app's side chat has its own history. It must never switch a Muse account. */
export function installMuseTopicSwipe(root: HTMLElement, ready: () => boolean): void {
  let start:{id:number;x:number;y:number;panel:HTMLElement;armed:boolean;closing:boolean}|undefined;
  const reset=()=>{start=undefined};
  root.addEventListener("touchstart", e=>{
    reset();
    if (e.touches.length!==1 || !(e.target instanceof Element) ||
        e.target.closest("input:focus, textarea:focus, select, audio, video, [contenteditable]") ||
        window.getSelection()?.type==="Range") return;
    const chat=e.target.closest<HTMLElement>("[data-muse-side]");
    const open=chat?.querySelector<HTMLElement>(".direct-topics-popover") ||
      root.querySelector<HTMLElement>("[data-muse-side] .direct-topics-popover");
    if(open){
      // The open list owns left drags over the entire chat, including its
      // header, actions and archive buttons. Taps and vertical pans pass through.
      const t=e.touches[0];
      start={id:t.identifier,x:t.clientX,y:t.clientY,panel:open,armed:false,closing:true};
      return;
    }
    if(!ready() || e.target.closest("button, [role=button], input, textarea, a, details, pre, table"))return;
    const list=e.target.closest(".group-messages");
    const panel=list?.closest<HTMLElement>("[data-muse-side]");
    if(!panel)return;
    for(let node:Element|null=e.target;node&&node!==list;node=node.parentElement){
      if(node.scrollWidth>node.clientWidth+2&&/scroll|auto/.test(getComputedStyle(node).overflowX))return;
    }
    const t=e.touches[0];
    start={id:t.identifier,x:t.clientX,y:t.clientY,panel,armed:false,closing:false};
  },{capture:true,passive:true});
  root.addEventListener("touchmove", e=>{
    const p=start,t=e.touches[0];
    if(!p)return;
    if(e.touches.length!==1||t.identifier!==p.id||!p.panel.isConnected||(!p.closing&&!ready()))return reset();
    const dx=t.clientX-p.x,dy=Math.abs(t.clientY-p.y);
    const direction=p.closing?-dx:dx;
    if(!p.armed){
      if(Math.max(Math.abs(dx),dy)<10)return;
      if(direction<dy*.65 || direction<=0 || (!p.closing&&!e.cancelable))return reset();
      p.armed=true;
    }
    if(e.cancelable)e.preventDefault();
  },{capture:true,passive:false});
  root.addEventListener("touchcancel",reset,true);
  root.addEventListener("touchend",e=>{
    const p=start,t=e.changedTouches[0]; reset();
    if(!p?.armed||!t||t.identifier!==p.id||e.touches.length||!p.panel.isConnected||(!p.closing&&!ready()))return;
    if(e.cancelable)e.preventDefault();
    const dx=t.clientX-p.x;
    const threshold=p.closing?Math.min(40,Math.max(24,p.x*.45)):44;
    if((p.closing?-dx:dx)<Math.max(threshold,Math.abs(t.clientY-p.y)*.65))return;
    if(p.closing){
      p.panel.querySelector<HTMLButtonElement>("#direct-topics-close-btn")?.click();
      return;
    }
    p.panel.querySelector<HTMLButtonElement>("#direct-topics-toggle-btn")?.click();
  },{capture:true,passive:false});
}
