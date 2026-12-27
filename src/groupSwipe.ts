import { haptic } from "./ui/motion";

/** Install once on the persistent application root. Native vertical scrolling
 * and selection keep priority. The member carousel owns its entire gesture. */
export function installGroupSwipe(
  root: HTMLElement,
  canStart: () => boolean,
  makeUnderlay: () => HTMLElement,
  settled: (exit: boolean) => void,
  motionEnabled: () => boolean,
): () => boolean {
  let candidate: { id: number; x: number; y: number; started: number; last: number; armed: boolean; peak: number; front: HTMLElement } | undefined;
  let drag: { front: HTMLElement; back: HTMLElement; width: number } | undefined;
  let settling = false;
  let suppressClick = false;
  const controls = "button, a, input, textarea, select, summary, details, [contenteditable], [role=button], pre, table, audio, video, .group-composer, .group-member-bar, .group-mention-menu, .sharky-board-overlay, .wx-chat-filter-bar, .work-tabs";
  const engage = 6;
  const scrollLock = 12;

  function thresholdFor(width: number) {
    return Math.min(76, width * 0.19);
  }

  /** Finger samples decide slowly on purpose: a diagonal first sample is not a
   * rejection, only a clearly vertical drag or a leftward pull cancels. */
  function intent(dx: number, dy: number): "wait" | "start" | "cancel" {
    const ax = Math.abs(dx);
    // Hold a short diagonal sample, then lock the axis until release.
    if (dx >= engage && dx >= dy * .70) return "start";
    if (dx < 0 && ax >= engage && ax > dy * 0.9) return "cancel";
    if ((dy >= scrollLock && dy > ax * 1.8) || (dy >= 24 && dy * .70 > ax)) return "cancel";
    return "wait";
  }

  function offset(dx: number) {
    if (!drag) return;
    const x = Math.max(0, Math.min(dx, drag.width));
    drag.back.style.setProperty("--edge-x", x + "px");
    drag.back.style.setProperty("--edge-alpha", String(Math.min(1, x / 100)));
    drag.front.style.transform = "translate3d(" + x + "px,0,0)";
    drag.back.style.setProperty("--swipe-shade", String(0.26 * (1 - x / drag.width)));
  }

  function finish(exit: boolean, reason = "interrupted") {
    if (import.meta.env.DEV && drag && !settling) console.debug("group swipe", reason, candidate?.last);
    if (drag && candidate && exit) haptic("medium");
    candidate = undefined;
    if (!drag || settling) return;
    settling = true;
    const { front, back, width } = drag;
    const distance = Math.abs((exit ? width : 0) - front.getBoundingClientRect().left);
    const duration = motionEnabled() ? Math.round(120 + 96 * Math.min(1, distance / width)) : 0;
    back.style.setProperty("--settle-ms", duration + "ms");
    front.style.transition = "transform " + duration + "ms cubic-bezier(.19,.7,.26,1)";
    back.classList.add("swipe-settling");
    offset(exit ? width : 0);
    function cleanup() {
      if (drag?.back !== back) return;
      front.removeEventListener("transitionend", onEnd);
      clearTimeout(timer);
      back.remove();
      front.classList.remove("sharky-swiping");
      front.style.removeProperty("transition");
      front.style.removeProperty("transform");
      drag = undefined;
      settling = false;
      settled(exit);
    }
    function onEnd(event: TransitionEvent) {
      if (event.target === front && event.propertyName === "transform") cleanup();
    }
    const timer = window.setTimeout(cleanup, duration + 40);
    front.addEventListener("transitionend", onEnd);
    if (!duration || distance < 1) cleanup();
  }

  root.addEventListener("pointerdown", (ev) => {
    suppressClick = false;
    if (!ev.isPrimary) { finish(false); return; }
    const target = ev.target;
    if (drag || ev.button !== 0 || !(target instanceof Element) || target.closest(controls)) return;
    const front = target.closest<HTMLElement>(".wx-mobile.sharky-group-screen");
    if (!front || !canStart() || window.getSelection()?.isCollapsed === false) return;
    candidate = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, started: performance.now(), last: 0, armed: false, peak: 0, front };
  }, true);

  // WKWebView cancels the pointer stream the moment it claims the touch for
  // scrolling, which kills a right swipe whose first samples drift a little
  // vertically. Hold the scroll claim while the direction is still undecided or
  // rightward, and release it as soon as the sample is clearly a vertical drag.
  root.addEventListener("touchmove", (ev) => {
    if (settling || ev.touches.length !== 1) return;
    if (drag) {
      if (ev.cancelable) ev.preventDefault();
      return;
    }
    if (!candidate) return;
    const touch = ev.touches[0];
    const dx = touch.clientX - candidate.x, dy = Math.abs(touch.clientY - candidate.y);
    if (dx >= engage && intent(dx, dy) !== "cancel" && ev.cancelable) ev.preventDefault();
  }, { passive: false, capture: true });

  window.addEventListener("pointermove", (ev) => {
    if (!candidate || candidate.id !== ev.pointerId || settling) return;
    const { x, y, front } = candidate;
    const dx = ev.clientX - x;
    const dy = Math.abs(ev.clientY - y);
    if (!drag) {
      const verdict = intent(dx, dy);
      if (verdict === "wait") return;
      if (verdict === "cancel" || !front.isConnected || !canStart() || window.getSelection()?.isCollapsed === false) {
        candidate = undefined;
        return;
      }
      try { root.setPointerCapture(ev.pointerId); } catch { /* WKWebView may reject capture after a native handoff. */ }
      const back = makeUnderlay();
      drag = { front, back, width: front.getBoundingClientRect().width };
      front.classList.add("sharky-swiping");
      suppressClick = true;
    }
    ev.preventDefault();
    candidate.last = dx;
    candidate.peak = Math.max(candidate.peak, dx);
    const threshold = thresholdFor(drag.width);
    candidate.armed = dx >= threshold || (candidate.armed && dx >= threshold * .70);
    offset(dx);
  }, { passive: false, capture: true });

  window.addEventListener("pointerup", ev => {
    if (candidate?.id !== ev.pointerId) return;
    // Some WebViews report the origin at release. Keep the last drag sample.
    const dx = ev.clientX === 0 && ev.clientY === 0 ? candidate.last : ev.clientX - candidate.x;
    const threshold = thresholdFor(drag?.width ?? Infinity);
    const elapsed = Math.max(1, performance.now() - candidate.started);
    const flick = dx >= 48 && dx / elapsed >= .32 && dx >= candidate.peak - 16;
    const exit = dx >= threshold || (candidate.armed ? dx >= threshold * .70 : flick);
    finish(exit, exit ? "commit" : "short-or-retracted");
  }, true);
  window.addEventListener("pointercancel", ev => {
    if (candidate?.id === ev.pointerId) finish(false, "pointercancel");
  }, true);
  // Window listeners keep tracking after lostpointercapture; only actual
  // cancellation, release or leaving the document ends the gesture.
  document.addEventListener("visibilitychange", () => { if (document.hidden) finish(false, "hidden"); });
  root.addEventListener("click", ev => {
    if (!suppressClick || !ev.detail) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    suppressClick = false;
  }, true);
  window.addEventListener("blur", () => finish(false));
  window.addEventListener("orientationchange", () => finish(false));
  return () => Boolean(drag);
}
