/** Share one recognizer between the visible rail and its list. Leave the
 * 42px Muse edge, native scrolling and nested workspaces to their owners. */
export function installHorizontalTabSwipe(root: HTMLElement, canStart: () => boolean): void {
  const excluded = [
    "input", "textarea", "select", "a", "audio", "video", "[contenteditable]", "dialog", "details",
    ".wx-todo", ".wechat-todo-section", ".wechat-todo-card", ".sharky-board-overlay",
    ".mobile-quick-menu", ".mobile-bottom-nav", ".sharky-swipe-list", "[data-handoff-task-card-id]",
    "#chat-filter-config-btn", "[data-no-tab-swipe]", "[role=slider]", "[draggable=true].dragging",
  ].join(",");
  let pending: { id:number; x:number; y:number; rail:HTMLElement; swipe:boolean } | undefined;
  let suppress = false;
  const reset = () => { pending = undefined; };
  root.addEventListener("touchstart", ev => {
    reset();
    suppress = false;
    if (ev.touches.length !== 1 || !canStart() || !(ev.target instanceof Element) ||
        ev.target.closest(excluded) || window.getSelection()?.type === "Range") return;
    const area = ev.target.closest<HTMLElement>(".mobile-im-scroll,.wx-chat-filter-bar.is-mobile,.work-tabs");
    const screen = area?.closest<HTMLElement>(".mobile-im-shell[data-screen]");
    if (!area || !screen || !["work","messages"].includes(screen.dataset.screen ?? "")) return;
    const rail = screen.querySelector<HTMLElement>(screen.dataset.screen === "work" ? ".work-tabs" : ".wx-chat-filter-bar.is-mobile");
    if (!rail) return;
    const touch = ev.touches[0];
    const bounds = screen.getBoundingClientRect();
    if (touch.clientX - bounds.left <= 42 || bounds.right - touch.clientX <= 24) return;
    for (let node: Element|null = ev.target; node && node !== area && node !== rail; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return;
    }
    pending = { id: touch.identifier, x: touch.clientX, y: touch.clientY, rail, swipe: false };
  }, { capture:true, passive:true });
  // Pointer events alone can be cancelled before pointerup by the WebView.
  root.addEventListener("touchmove", ev => {
    const p = pending, t = ev.touches[0];
    if (!p) return;
    if (ev.touches.length !== 1 || t.identifier !== p.id || !p.rail.isConnected || !canStart()) return reset();
    const dx = Math.abs(t.clientX - p.x), dy = Math.abs(t.clientY - p.y);
    if (!p.swipe) {
      if (Math.max(dx, dy) < 9) return;
      // Accept a deliberate diagonal rail swipe. Keep a clear vertical drag
      // with more than about 55 degrees of vertical dominance to scrolling.
      if (dx < dy * .65 || !ev.cancelable) return reset();
      p.swipe = true;
    }
    if (ev.cancelable) ev.preventDefault();
  }, {capture:true, passive:false});
  root.addEventListener("touchcancel", reset, {capture:true, passive:true});
  root.addEventListener("touchend", ev => {
    const p = pending;
    reset();
    const t = ev.changedTouches[0];
    if (!p?.swipe || !t || t.identifier !== p.id || ev.touches.length ||
        !p.rail.isConnected || !canStart()) return;
    if (ev.cancelable) ev.preventDefault();
    suppress = true;
    const dx = t.clientX - p.x;
    if (Math.abs(dx) < Math.max(42, Math.abs(t.clientY - p.y) * .6)) return;
    const tabs = [...p.rail.querySelectorAll<HTMLButtonElement>(
      "button[data-chat-filter]:enabled,button[data-work-tab]:enabled"
    )].filter(tab => tab.getAttribute("aria-disabled") !== "true");
    const index = tabs.findIndex(tab => tab.matches('[aria-selected="true"],[aria-pressed="true"]'));
    if (index < 0) return;
    const next = tabs[index + (dx < 0 ? 1 : -1)];
    if (!next) return; // no wrap
    next.click();
  }, {capture:true, passive:false});
  root.addEventListener("click", ev => {
    if (suppress && ev.isTrusted && ev.detail > 0) {
      suppress = false;
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }
  }, true);
}
