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
