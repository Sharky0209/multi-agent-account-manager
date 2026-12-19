import WebKit

// Watch real touches inside the active account page, not in the manager list
// or a UIKit-wide pan that cannot identify editable WebKit/scrolling controls.
@MainActor
enum SharkyRightSwipe {
  static let name = "sharkyAccountSwipe"
  static var world: WKContentWorld { WKContentWorld.world(name: "Sharky.AccountSwipe") }

  static func addScript(to controller: WKUserContentController) {
    controller.addUserScript(WKUserScript(
      source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world
    ))
  }

  static let source = #"""
(() => {
  'use strict';
  if (window !== window.top || location.protocol !== 'https:') return;
  const channel = window.webkit?.messageHandlers?.sharkyAccountSwipe;
  if (!channel) return;
  const documentKey = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    n => n.toString(16).padStart(2, '0')).join('');
  const control =
    'a,button,input,textarea,select,option,label,summary,iframe,audio,video,' +
    '[contenteditable],[draggable=true],[role=button],[role=link],[role=textbox],' +
    '[role=searchbox],[role=combobox],[role=spinbutton],[role=checkbox],[role=radio],' +
    '[role=switch],[role=menuitem],[role=tab],[role=slider],[role=tablist],' +
    '[data-carousel],[aria-roledescription=carousel]';
  const editable = 'input,textarea,select,[contenteditable],[role=textbox],[role=searchbox],[role=combobox]';
  let move = null, pending = null, sequence = 0;
  const focusedEditor = () => {
    let node = document.activeElement;
    while (node?.shadowRoot?.activeElement) node = node.shadowRoot.activeElement;
    return Boolean(node?.matches(editable));
  };
  const protectsTarget = event => {
    if (focusedEditor() || document.getSelection()?.type === 'Range') return true;
    return event.composedPath().some(node => {
      if (!(node instanceof Element)) return false;
      if (node.matches(control)) return true;
      const style = getComputedStyle(node);
      const action = style.touchAction;
      return /(?:^|\s)(?:none|pan-x|pan-left|pan-right)(?:\s|$)/.test(action) ||
        (node.scrollWidth > node.clientWidth + 2 && /^(auto|scroll|overlay)$/.test(style.overflowX));
    });
  };
  const samePage = active => active.url === location.href && active.width === innerWidth &&
    document.visibilityState === 'visible' && !focusedEditor() &&
    Math.abs((window.visualViewport?.scale ?? 1) - 1) <= 0.02;
  const cancel = () => { move = null; pending = null; };
  const options = {capture:true, passive:true};
  window.addEventListener('touchstart', event => {
    if (!event.isTrusted) return;
    cancel();
    if (event.touches.length !== 1 || event.defaultPrevented || protectsTarget(event)) return;
    const t = event.touches[0];
    const active = {id:t.identifier, x:t.clientX, y:t.clientY, width:innerWidth, url:location.href,
                    scrollX, scrollY, lock:false};
    if (active.x < active.width / 2 || active.x > active.width || !samePage(active)) return;
    move = active;
  }, options);
  const distance = (event, active) => {
    const t = Array.from(event.changedTouches).find(x => x.identifier === active.id);
    return t ? [active.x - t.clientX, Math.abs(active.y - t.clientY)] : [0, 0];
  };
  window.addEventListener('touchmove', event => {
    if (!event.isTrusted || !move) return;
    if (event.touches.length !== 1 || event.defaultPrevented || !samePage(move) ||
        Math.abs(scrollX - move.scrollX) > 10 || Math.abs(scrollY - move.scrollY) > 10) {
      move = null; return;
    }
    const [x, y] = distance(event, move);
    if (Math.max(Math.abs(x), y) < 12) return;
    if (x <= y * 1.35 || (!move.lock && y >= 18)) { move = null; return; }
    move.lock = true;
  }, options);
  window.addEventListener('touchend', event => {
    if (!event.isTrusted || !move) return;
    const active = move;
    move = null;
    if (!active.lock || event.touches.length !== 0 || event.defaultPrevented || !samePage(active) ||
        Math.abs(scrollX - active.scrollX) > 10 || Math.abs(scrollY - active.scrollY) > 10) return;
    const [x, y] = distance(event, active);
    if (x < Math.min(380, active.width * 0.86) / 2 || x <= y * 1.35) return;
    pending = {ticket:documentKey + ':' + ++sequence, until:performance.now() + 900, active};
    channel.postMessage(pending.ticket);
  }, options);
  window.addEventListener('touchcancel', event => { if (event.isTrusted) cancel(); }, options);
  window.addEventListener('pagehide', cancel, options);
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); }, options);
  Object.defineProperty(window, '__sharkyTakeAccountSwipe', {value: ticket => {
    if (!pending || ticket !== pending.ticket) return false;
    const current = pending;
    pending = null;
    return performance.now() <= current.until && samePage(current.active);
  }});
})();
"""#
}
