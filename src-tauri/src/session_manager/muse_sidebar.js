// Operate only on controls and conversation DOM owned by the official Muse
// document. Never synthesize touch, click a guessed icon, or draw a substitute.
(() => {
  if (window !== window.top || !['https://muse.ai', 'https://www.muse.ai'].includes(location.origin) ||
      window.__sharkySidebar) return;
  const controlLabels = new Set([
    'sidebar', 'open sidebar', 'show sidebar', 'toggle sidebar', 'conversation list',
    'show conversations', 'chat history', 'show chat history', 'open conversation list',
    '侧栏', '侧边栏', '打开侧栏', '打开侧边栏', '展开侧边栏', '切换侧边栏',
    '对话列表', '打开对话列表', '展开对话列表', '会话列表', '打开会话列表', '展开会话列表',
  ]);
  const closeLabels = new Set(['close sidebar', 'hide sidebar', 'close conversation list',
    '关闭侧栏', '关闭侧边栏', '收起侧栏', '收起侧边栏', '关闭会话列表', '收起会话列表', '关闭对话列表']);
  const knownControls = new Set(['open-sidebar-button', 'sidebar-toggle', 'sidebar-trigger']);
  const panelSelector = '[data-testid="conversation-sidebar"],[data-testid="session-sidebar"],' +
    '[data-testid="chat-sidebar"],[data-sidebar="sidebar"]';
  const label = el => (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().toLowerCase();
  const pathnameBlocked = () => /(?:^|\/)(?:login|log-in|signin|sign-in|oauth|auth|verify|verification|challenge|captcha)(?:\/|$)/i.test(location.pathname);

  function drawable(el) {
    if (!el?.isConnected || el.closest('[hidden],[inert],[aria-hidden="true"],[data-state="closed"]')) return false;
    for (let p = el; p; p = p.parentElement) {
      const css = getComputedStyle(p);
      if (css.display === 'none' || css.visibility !== 'visible' || Number(css.opacity) < .08) return false;
    }
    return true;
  }
  function geometry(el) {
    const box = el.getBoundingClientRect();
    return { x:Math.max(0, Math.min(box.right, innerWidth) - Math.max(0, box.left)),
      y:Math.max(0, Math.min(box.bottom, innerHeight) - Math.max(0, box.top)), box };
  }
  function clickable(el) {
    if (!drawable(el) || el.disabled || el.getAttribute('aria-disabled') === 'true' ||
        (el.type === 'submit' && el.form) || el.closest('form,article,[contenteditable="true"]')) return false;
    const { x, y, box } = geometry(el);
    return x >= 12 && y >= 12 && el.contains(document.elementFromPoint(
      Math.min(innerWidth - 1, Math.max(0, box.left + box.width / 2)),
      Math.min(innerHeight - 1, Math.max(0, box.top + box.height / 2))));
  }
  function blocked() {
    return pathnameBlocked() || [...document.querySelectorAll(
      'input[type="password"],iframe[src*="captcha" i],[data-testid*="captcha" i],[data-testid="login-dialog"],[data-testid="auth-dialog"]'
    )].some(el => drawable(el) && geometry(el).x > 0 && geometry(el).y > 0);
  }
  function mapped(control) {
    const id = control?.getAttribute('aria-controls')?.trim();
    return id && !/\s/.test(id) ? document.getElementById(id) : null;
  }
  function controls() {
    return [...document.querySelectorAll('button[aria-controls],button[aria-label],button[title],button[data-testid]')]
      .filter(btn => controlLabels.has(label(btn)) || closeLabels.has(label(btn)) || knownControls.has(btn.dataset.testid));
  }
  const isOpening = el => !closeLabels.has(label(el)) && el.getAttribute('aria-expanded') !== 'true';
  function menu() {
    if (blocked()) return null;
    const candidates = controls().filter(el => isOpening(el) && clickable(el));
    return candidates.length === 1 ? candidates[0] : null;
  }
  function conversationItems(panel) {
    return [...panel.querySelectorAll('[data-session-id],[data-thread-id],[data-conversation-id],a[href],[role="listitem"]')]
      .filter(el => {
        if (el.closest('article,form,[contenteditable="true"]')) return false;
        if ([el.dataset.sessionId, el.dataset.threadId, el.dataset.conversationId].some(Boolean)) return true;
        if (el.tagName === 'A') {
          try {
            const url = new URL(el.href, location.href);
            return url.origin === location.origin && /\/(?:thread|chat|conversation)\/(?!new(?:\/|$))[^/]+/i.test(url.pathname);
          } catch { return false; }
        }
        return false;  // an empty list/footer does not prove loaded chats
      });
  }
  function identify() {
    if (blocked()) return null;
    const panels = new Set(document.querySelectorAll(panelSelector));
    for (const button of controls()) {
      const target = mapped(button);
      if (target?.matches('nav,aside,[role="navigation"],[role="complementary"],[data-sidebar]')) panels.add(target);
    }
    const relevant = [...panels].filter(el =>
      drawable(el) && !el.querySelector('textarea,[contenteditable="true"]') &&
      geometry(el).box.width >= Math.min(140, innerWidth * .45) &&
      geometry(el).box.height >= Math.min(160, innerHeight * .40) &&
      conversationItems(el).length);
    const outer = relevant.filter(el => !relevant.some(other => other !== el && other.contains(el)));
    return outer.length === 1 ? outer[0] : null;
  }
  function officialVisible() {
    if (gesture?.preview) return false; // visual preview is not an official open state
    const panel = identify();
    if (!panel) return false;
    const { x, y, box } = geometry(panel);
    if (x < Math.max(72, box.width * .8) || y < Math.min(120, box.height * .55)) return false;
    return conversationItems(panel).some(el => {
      const { x, y, box } = geometry(el);
      if (!drawable(el) || x < 12 || y < 12) return false;
      const onTop = document.elementFromPoint(
        (Math.max(0,box.left) + Math.min(innerWidth,box.right)) / 2,
        (Math.max(0,box.top) + Math.min(innerHeight,box.bottom)) / 2);
      return el.contains(onTop);
    });
  }

  let gesture;
  let pending;
  const clamp = p => Math.max(0, Math.min(1, Number.isFinite(p) ? p : 0));

  function restorePreview(g) {
    for (const [key, style] of g.styles) {
      const inline = g.panel.style;
      // Do not undo a real style change made independently by the provider.
      if (inline.getPropertyValue(key) !== style.applied ||
          inline.getPropertyPriority(key) !== 'important') continue;
      if (style.original) inline.setProperty(key, style.original, style.priority);
      else inline.removeProperty(key);
    }
    g.styles.clear();
    g.preview = false;
  }

  function stopPreview() {
    const g = gesture;
    gesture = undefined;
    if (!g) return;
    clearTimeout(g.watcher);
    restorePreview(g);
  }

  function watchPreview(g) {
    g.watcher = setTimeout(() => {
      if (gesture !== g) return;
      const now = performance.now();
      if (g.url !== location.href || blocked() || now >= g.hardEnd ||
          (g.preview && (!g.panel.isConnected || !g.control.isConnected ||
            mapped(g.control) !== g.panel || g.control.getAttribute('aria-expanded') !== 'false'))) {
        stopPreview();
        return;
      }
      // Restore a stationary preview without invalidating a held native gesture.
      if (g.preview && now >= g.idleEnd) restorePreview(g);
      watchPreview(g);
    }, 70);
  }

  function setPreviewStyle(g, key, value) {
    const inline = g.panel.style;
    const existing = g.styles.get(key);
    if (!existing || inline.getPropertyValue(key) !== existing.applied ||
        inline.getPropertyPriority(key) !== 'important') {
      g.styles.set(key, { original: inline.getPropertyValue(key),
        priority: inline.getPropertyPriority(key), applied: "" });
    }
    inline.setProperty(key, value, 'important');
    g.styles.get(key).applied = inline.getPropertyValue(key);
  }

  function preview(g, fraction) {
    if (!g.control && !pending && !officialVisible()) g.control = menu();
    const control = g.control;
    // A responsive portal may be mounted after touch-down. Only the same
    // uniquely identified official control may supply a late panel.
    if (!control?.isConnected || control.getAttribute('aria-expanded') !== 'false') return 0;
    const linked = mapped(control);
    if (!g.panel && linked?.matches('nav,aside,[role="navigation"],[role="complementary"],[data-sidebar]') &&
        !linked.querySelector('textarea,[contenteditable="true"]') && conversationItems(linked).length) g.panel = linked;
    const panel = g.panel;
    if (!panel || linked !== panel || !drawable(panel.parentElement)) return 0;
    // Leave hidden/aria-hidden/inert and all native state unchanged. Preview is
    // local presentation of this existing official node only, never a click.
    const css = getComputedStyle(panel);
    if (!['fixed', 'absolute'].includes(css.position)) return 0;
    if (!g.preview) {
      g.preview = true;
      if (css.display === 'none') setPreviewStyle(g, 'display', 'block');
      setPreviewStyle(g, 'visibility', 'visible');
      setPreviewStyle(g, 'opacity', '1');
      setPreviewStyle(g, 'pointer-events', 'none');
      setPreviewStyle(g, 'transition', 'none');
      setPreviewStyle(g, 'animation', 'none');
      setPreviewStyle(g, 'translate', 'none');
    }
    setPreviewStyle(g, 'transform', 'translate3d(' + ((clamp(fraction) - 1) * 100) + '%,0,0)');
    const box = panel.getBoundingClientRect();
    if (box.width < Math.min(140, innerWidth * .45) || box.height < Math.min(160, innerHeight * .40)) {
      stopPreview();
      return 0;
    }
    return 1;
  }

  function stalePending() {
    return pending && (pending.url !== location.href || performance.now() >= pending.expires);
  }
  function issueOpen() {
    if (stalePending()) return -1;
    if (officialVisible()) { pending = undefined; return 1; }
    if (pending) return 2;   // one request already issued, never toggle again
    const control = menu();
    if (!control) return 0;
    pending = { url: location.href, expires: performance.now() + 2300 };
    control.click();
    return 2;
  }

  function operate(action, fraction) {
    if (action === 'cancel') { stopPreview(); return 0; }
    if (blocked()) { stopPreview(); return -2; }
    if (action === 'visible') {
      if (stalePending()) return -1;
      if (officialVisible()) { pending = undefined; return 1; }
      return 0;
    }
    if (action === 'request') {
      // New, explicit native message-list handoff. Scope/token from a timed
      // out or departed page cannot poison a fresh user request.
      stopPreview();
      if (stalePending()) pending = undefined;
      return issueOpen();
    }
    if (action === 'open') return issueOpen();
    if (action === 'start') {
      stopPreview();
      if (stalePending()) pending = undefined;
      const now = performance.now();
      const g = gesture = { url: location.href, styles: new Map(),
        idleEnd: now + 2000, hardEnd: now + 12000 };
      watchPreview(g);
      return preview(g, fraction);
    }
    const g = gesture;
    if (!g || g.url !== location.href || performance.now() >= g.hardEnd) {
      stopPreview();
      return -1;
    }
    if (action === 'move') {
      g.idleEnd = performance.now() + 2000;
      return preview(g, fraction);
    }
    if (action === 'finish') {
      const idle = performance.now() >= g.idleEnd;
      stopPreview();
      if (idle) return -1; // a paused gesture needs new movement before release
      return issueOpen(); // only the committed native gesture can issue a click
    }
    return -1;
  }

  // Do not let a native preview mask a real toggle operated independently by
  // the user or survive a browser navigation/detached provider document.
  document.addEventListener('pointerdown', event => {
    if (event.isTrusted && gesture?.control?.contains(event.target)) stopPreview();
  }, true);
  addEventListener('pagehide', () => { stopPreview(); pending = undefined; });
  addEventListener('popstate', stopPreview);
  addEventListener('hashchange', stopPreview);

  window.__sharkySidebar = (action, p) => {
    try { return operate(action, p); }
    catch { stopPreview(); return -1; }
  };
  window.__sharkyChatMenu = menu;
  window.__sharkyChatList = identify;
})();
