// Operate only on controls and conversation DOM owned by the official Muse
// document. Never synthesize touch, click a guessed icon, or draw a substitute.
(() => {
  if (window !== window.top || !['https://muse.ai', 'https://www.muse.ai'].includes(location.origin) ||
      window.__sharkySidebar) return;
  // The nonce is an internal process-local document identity, not an account
  // credential. Crucially it is checked *inside* the executing document before
  // any old queued native action can read state, preview, cancel or click.
  const newDocumentNonce = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  let documentNonce = newDocumentNonce();
  Object.defineProperty(window,'__sharkySidebarDocumentNonce', {get:()=>documentNonce});
  const controlLabels = new Set([
    'sidebar', 'open sidebar', 'show sidebar', 'toggle sidebar', 'conversation list',
    'show conversations', 'chat history', 'show chat history', 'open conversation list',
    'open navigation sidebar', 'toggle chat sidebar', 'open chat sidebar', 'open chat history',
    'open chats', '打开聊天列表', '展开聊天列表', '聊天列表', '展开对话', '展开侧栏',
    '侧栏', '侧边栏', '打开侧栏', '打开侧边栏', '展开侧边栏', '切换侧边栏',
    '对话列表', '打开对话列表', '展开对话列表', '会话列表', '打开会话列表', '展开会话列表',
  ]);
  const closeLabels = new Set(['close sidebar', 'hide sidebar', 'close conversation list',
    '关闭侧栏', '关闭侧边栏', '收起侧栏', '收起侧边栏', '关闭会话列表', '收起会话列表', '关闭对话列表']);
  const knownControls = new Set(['open-sidebar-button', 'sidebar-toggle', 'sidebar-trigger',
    'open-conversation-list', 'chat-sidebar-trigger', 'toggle-sidebar-button', 'mobile-sidebar-toggle']);
  const panelSelector = '[data-testid="conversation-sidebar"],[data-testid="session-sidebar"],' +
    '[data-testid="chat-sidebar"],[data-sidebar="sidebar"],[data-testid="conversation-list"],' +
    '[data-testid="chat-history"],[data-testid="mobile-sidebar"],[data-slot="sidebar"]';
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
  function panelLike(el) {
    return !!el?.matches('nav,aside,[role="navigation"],[role="complementary"],[data-sidebar]');
  }
  function knownSidebar(el) { return !!el?.matches(panelSelector); }
  // Mobile Muse can omit aria-controls until the overlay is mounted.
  // Identify a menu glyph by the bars, not the notification dot (unread
  // state is optional). Never dispatch a blind tap at a screen coordinate.
  function hasMenuGlyph(el) {
    if (el.querySelector('[data-icon="menu"],[data-icon="hamburger"],.lucide-menu,svg[aria-label="Menu"]')) return true;
    const lines = new Set();
    for (const shape of el.querySelectorAll('svg line,svg rect,svg path,span,div,i')) {
      const r = shape.getBoundingClientRect();
      if (r.width >= 9 && r.width <= 40 && r.height <= 4 && r.height < r.width / 3) {
        lines.add(Math.round(r.top));
      }
      if (shape.localName === 'path') {
        // A single path can encode several bars, but two M/L pairs also
        // describe an X. Count horizontal strokes only.
        const d = shape.getAttribute('d') || '';
        if (d.length >= 480) continue;
        const bars = new Set();
        for (const [,move,x,y,op,to,end] of d.matchAll(/([Mm])\s*([-\d.]+)[\s,]+([-\d.]+)\s*([HhLl])\s*([-\d.]+)(?:[\s,]+([-\d.]+))?/g)) {
          const relative = op === 'h' || op === 'l';
          if (Math.abs(Number(to) - (relative ? 0 : Number(x))) < 5) continue;
          if ((op === 'L' || op === 'l') && Number(end) !== (relative ? 0 : Number(y))) continue;
          if (move === 'M' || !bars.size) bars.add(Number(y));
          else if (Number(y)) bars.add('relative-' + bars.size);
        }
        if (bars.size >= 2 && bars.size <= 4) return true;
      }
    }
    return lines.size >= 2 && lines.size <= 4;
  }
  function cornerMenus() {
    const candidates = new Set();
    for (const y of [18, 36, 54, 72]) for (const x of [14, 30, 46, 62]) {
      let el = document.elementFromPoint(x, y);
      if (!el || el.closest('a,form,article,[role="dialog"],[role="menu"],[contenteditable="true"],[data-message-id]')) continue;
      const btn = el.closest('button,[role="button"],[data-sidebar="trigger"],[data-slot="sidebar-trigger"]');
      if (btn) el = btn;
      else {
        while (el && (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
          !(el.tabIndex >= 0 || getComputedStyle(el).cursor === 'pointer'))) el = el.parentElement;
      }
      if (!el || candidates.has(el) || el.matches('input,select,textarea') || !clickable(el)) continue;
      const box = el.getBoundingClientRect();
      if (box.width > 76 || box.height > 76 || box.left < -2 || box.top < -2 ||
          box.left > 48 || box.top > 60 || el.hasAttribute('aria-haspopup') && el.getAttribute('aria-haspopup') === 'menu') continue;
      const target = mapped(el);
      if (target && !panelLike(target) && !knownSidebar(target)) continue;
      const name = label(el);
      if (name && !/^(?:(?:open|toggle|show|expand) )?(?:main |chat |navigation |side )?menu$|^(?:展开|打开|显示|切换)?(?:主|侧边|导航|对话|聊天)?菜单$/.test(name)) continue;
      if (hasMenuGlyph(el) || el.matches('[data-sidebar="trigger"],[data-slot="sidebar-trigger"]')) candidates.add(el);
    }
    return [...candidates];
  }
  function controls() {
    const selector = 'button[aria-controls],button[aria-label],button[title],button[data-testid],' +
      '[role="button"][aria-controls],[role="button"][aria-label],[role="button"][title],[role="button"][data-testid],' +
      '[data-sidebar="trigger"],[data-slot="sidebar-trigger"]';
    const named = [...document.querySelectorAll(selector)].filter(btn => {
      const name = label(btn), target = mapped(btn);
      if (btn.closest('a,article,form,[data-message-id]')) return false;
      return controlLabels.has(name) || closeLabels.has(name) || knownControls.has(btn.dataset.testid) ||
        btn.matches('[data-sidebar="trigger"],[data-slot="sidebar-trigger"]') || knownSidebar(target);
    });
    return named;
  }
  const isOpening = el => !closeLabels.has(label(el)) && el.getAttribute('aria-expanded') !== 'true';
  function openers() {
    const named = controls().filter(el => isOpening(el) && clickable(el));
    return named.length ? named : cornerMenus().filter(isOpening);
  }
  function menu() {
    if (blocked()) return null;
    const candidates = openers();
    return candidates.length === 1 ? candidates[0] : null;
  }
  const idRow = '[data-session-id],[data-thread-id],[data-conversation-id],[data-chat-id]';
  const actionRow = 'a[href],button,[role="link"],[role="button"],[role="option"],[tabindex="0"]';
  const mainTitle = /^(?:主聊天|主会话|主聊|main chat|main conversation)(?:$|\s|刚刚|今天|昨天|\d)/i;
  const sideTitle = /^(?:旁聊|旁聊列表|侧聊|side chats?|side conversations?)(?:$|\s|[（(])/i;
  const caption = el => (el.textContent || '').trim().slice(0,64);
  function isAction(el) {
    return !el.closest('[disabled],[aria-disabled="true"],[inert],article,form,[contenteditable="true"]') &&
      (el.matches(actionRow) || typeof el.onclick === 'function' || getComputedStyle(el).cursor === 'pointer');
  }
  function conversationItems(panel) {
    const rows = new Set();
    for (const el of panel.querySelectorAll(idRow + ',a[href]')) {
      if (el.tagName === 'A') {
        try {
          const url = new URL(el.href, location.href);
          if (url.origin !== location.origin ||
              !(/\/(?:threads?|chats?|conversations?|sessions?|c)\/(?!new(?:\/|$))[^/]+/i.test(url.pathname) ||
                ['sessionId','chatId','threadId','conversationId'].some(k => url.searchParams.get(k)) ||
                el.matches(idRow))) continue;
        } catch { continue; }
      } else if (![el.dataset.sessionId,el.dataset.threadId,el.dataset.conversationId,el.dataset.chatId].some(Boolean)) continue;
      const row = isAction(el) ? el : el.querySelector(actionRow);
      if (row && isAction(row)) rows.add(row);
    }
    if (rows.size) return [...rows];
    // The Chinese mobile sheet uses a clickable main row followed by a
    // side-chat heading. Search, a title, a loading mask or + alone is not a row.
    const words = [...panel.querySelectorAll('button,span,div,p,h2,h3,[role="heading"]')]
      .filter(el => el.childElementCount < 2 && el.childNodes.length > 0 && el.childNodes.length < 6);
    if (!words.some(el => sideTitle.test(caption(el)) && drawable(el))) return [];
    for (const word of words) {
      if (!mainTitle.test(caption(word))) continue;
      for (let el = word; el && el !== panel; el = el.parentElement) {
        if (isAction(el) && !el.closest('a[href]') && el.getBoundingClientRect().width >= 64) {
          rows.add(el);
          break;
        }
      }
    }
    return [...rows];
  }
  function sidebarPanRoots() {
    const panels = new Set(document.querySelectorAll(panelSelector));
    for (const button of controls()) {
      const target = mapped(button);
      if (panelLike(target) || knownSidebar(target)) panels.add(target);
    }
    // Portals can be siblings of the app root and have no ARIA relation.
    for (const panel of document.querySelectorAll('aside,nav,[role="navigation"],[role="dialog"],[data-slot="sheet-content"],[data-vaul-drawer]')) {
      if (!panel.closest('article,form,[data-message-id]') && panel.getBoundingClientRect().left < 48) panels.add(panel);
    }
    for (const search of document.querySelectorAll('input[type="search"],[role="searchbox"],input[placeholder*="搜索"],input[placeholder*="search" i]')) {
      for (let el = search.parentElement; el && el !== document.body; el = el.parentElement) {
        const r = el.getBoundingClientRect();
        if (r.left < 48 && r.width >= 140 && r.width < innerWidth && r.height >= innerHeight * .45 &&
            !el.closest('article,[data-message-id]')) { panels.add(el); break; }
      }
    }
    return panels;
  }
  function hasConversationComposer(el) {
    return [...el.querySelectorAll('textarea,[contenteditable="true"]')].some(editor => {
      // A sidebar can contain its own search. Do not mistake that for a composer.
      return !editor.matches('[role="searchbox"]') && !editor.closest('[role="search"]');
    });
  }
  function identify() {
    if (blocked()) return null;
    const relevant = [...sidebarPanRoots()].filter(el =>
      drawable(el) && !hasConversationComposer(el) &&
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
      if (!isAction(el) || !drawable(el) || x < 12 || y < 12 ||
          getComputedStyle(el).pointerEvents === 'none') return false;
      const onTop = document.elementFromPoint(
        (Math.max(0,box.left) + Math.min(innerWidth,box.right)) / 2,
        (Math.max(0,box.top) + Math.min(innerHeight,box.bottom)) / 2);
      return el.contains(onTop);
    });
  }

  let gesture;
  let pending;

  // Local, in-memory evidence only. No DOM HTML, text, full URLs, cookies, storage, or network.
  const samples = [];
  let armed = null;
  let attempt = null;
  const pageKind = () => pathnameBlocked() ? 'authentication-route' :
    /^\/(?:thread|chat|conversation)(?:\/|$)/i.test(location.pathname) ? 'conversation-route' : 'other-muse-route';
  const structuralTestId = value => typeof value === 'string' && /^(?=.{1,45}$)(?:muse|web|app|mobile|desktop|left|right|nav|menu|hamburger|history|chat|chats|thread|threads|conversation|conversations|session|sessions|drawer|sidebar|open|close|toggle|button|trigger|content|root|sheet|layout|container|icon|view|list|account|profile|workspace|settings|top)(?:[-_](?:muse|web|app|mobile|desktop|left|right|nav|menu|hamburger|history|chat|chats|thread|threads|conversation|conversations|session|sessions|drawer|sidebar|open|close|toggle|button|trigger|content|root|sheet|layout|container|icon|view|list|account|profile|workspace|settings|top))*$/i.test(value) ? value : null;
  const safeRole = el => {
    const role = el?.getAttribute('role');
    return ['button','navigation','complementary','dialog','listbox','menu','searchbox'].includes(role) ? role : null;
  };
  function dims(el) {
    if (!el) return null;
    const {x,y,box} = geometry(el);
    return [Math.round(box.width),Math.round(box.height),Math.round(x),Math.round(y)];
  }
  function structure(control) {
    const target = mapped(control);
    const exp = control?.getAttribute('aria-expanded');
    const state = control?.getAttribute('data-state');
    const tag = control?.tagName?.toLowerCase();
    const name = label(control);
    return {tag:['button','a','div','span'].includes(tag) ? tag : 'other',
      role:safeRole(control),labelClass:controlLabels.has(name) ? 'sidebar-name' : closeLabels.has(name) ? 'sidebar-close-name' : 'other-or-absent',
      testId:structuralTestId(control?.dataset?.testid),expanded:['true','false'].includes(exp) ? exp : null,
      dataState:['open','closed'].includes(state) ? state : null,clickable:clickable(control),
      dims:dims(control),hasAriaControls:!!control?.hasAttribute('aria-controls'),
      target:target ? {role:safeRole(target),tag:panelLike(target) ? 'sidebar-structural' : 'other',
        testId:structuralTestId(target.dataset.testid),visible:drawable(target),dims:dims(target),
        conversationRows:Math.min(99,conversationItems(target).length)} : null};
  }
  function evidence(event, control = null) {
    if (samples.length >= 16) samples.shift();
    const item = {event,ms:Math.round(performance.now() - (attempt?.started ?? performance.now())),
      page:pageKind(),blocked:blocked()};
    if (!item.blocked) {
      const candidates = openers();
      const tagged = [...sidebarPanRoots()].slice(0,4);
      item.menuCandidates = candidates.slice(0,5).map(structure);
      item.openingCandidates = candidates.length;
      item.taggedPanels = tagged.map(el=>({role:safeRole(el),testId:structuralTestId(el.dataset.testid),
        visible:drawable(el),dims:dims(el),conversationRows:Math.min(99,conversationItems(el).length)}));
      item.confirmedVisible = officialVisible();
      if (control) item.manualOrClickedControl = structure(control);
    }
    samples.push(item);
  }
  function outcome(event, control = null) {
    if (attempt?.phase === event) return;
    attempt = {started:attempt?.started ?? performance.now(),phase:event};
    evidence(event,control);
  }
  function armDiagnostic() {
    if (blocked()) return false;
    armed = {url:location.href,until:performance.now()+12000};
    evidence('manual-before');
    return true;
  }
  document.addEventListener('click', event => {
    if (!armed || !event.isTrusted || armed.url !== location.href || performance.now() >= armed.until || blocked()) return;
    const el = event.composedPath().find(node => node instanceof Element && node.matches('button,[role="button"],a'));
    if (!el || !clickable(el)) return;
    const scope = armed.url;
    armed = null;
    evidence('manual-click',el);
    for (const ms of [120,480,1400,2800]) setTimeout(() => {
      if (location.href === scope && !blocked()) evidence('manual-after-'+ms,el.isConnected ? el : null);
    },ms);
  }, true);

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
    if (!g.panel && (panelLike(linked) || knownSidebar(linked)) &&
        !hasConversationComposer(linked) && conversationItems(linked).length) g.panel = linked;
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
    if (stalePending()) { outcome('scope-or-deadline'); return -1; }
    if (officialVisible()) { pending = undefined; outcome('visible-confirmed'); return 1; }
    if (pending) return 2;   // one request already issued, never toggle again
    const control = menu();
    if (!control) { outcome('awaiting-unique-control'); return 0; }
    pending = { url: location.href, expires: performance.now() + 4700 };
    outcome('single-click-issued',control);
    control.click();
    return 2;
  }

  function canBeginNativeDrag(point) {
    if (!Array.isArray(point) || point.length !== 2 ||
        !point.every(n => Number.isFinite(n) && n >= 0 && n < 1)) return false;
    let el = document.elementFromPoint(point[0] * innerWidth, point[1] * innerHeight);
    if (!el || el.closest('button,a,input,textarea,select,label,[contenteditable]:not([contenteditable="false"]),' +
        '[role="button"],[role="tab"],[role="tablist"],[role="slider"],[role="textbox"]')) return false;
    for (; el && el !== document.documentElement && el !== document.body; el = el.parentElement) {
      if (/^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowX) &&
          el.scrollWidth > el.clientWidth + 2) return false;
    }
    return true;
  }
  function operate(action, fraction, startPoint) {
    if (action === 'cancel') { stopPreview(); return 0; }
    if (blocked()) { stopPreview(); outcome('blocked-authentication'); return -2; }
    if (action === 'visible') {
      if (stalePending()) { outcome('scope-or-deadline'); return -1; }
      if (officialVisible()) { pending = undefined; outcome('visible-confirmed'); return 1; }
      if (pending) {
        if (attempt?.phase !== 'single-click-issued' && attempt?.phase !== 'awaiting-visible-rows') outcome('awaiting-visible-rows');
        // One post-click sample after paint; do not rescan the entire DOM on every poll.
        if (attempt?.phase === 'single-click-issued' && performance.now() + 4450 >= pending.expires) outcome('awaiting-visible-rows');
      }
      return 0;
    }
    if (action === 'request') {
      // New, explicit native message-list handoff. Scope/token from a timed
      // out or departed page cannot poison a fresh user request.
      stopPreview();
      if (!pending || stalePending()) attempt = {started:performance.now(),phase:'requested'};
      if (stalePending()) pending = undefined;
      return issueOpen();
    }
    if (action === 'open') return issueOpen();
    if (action === 'start') {
      // R5 iOS sends normalized touch coordinates. Existing Android entry
      // uses its existing native exclusions and the same nonce check.
      if (startPoint !== undefined && !canBeginNativeDrag(startPoint)) return -3;
      stopPreview();
      if (stalePending()) pending = undefined;
      const now = performance.now();
      if (!pending) attempt = {started:now,phase:'gesture'};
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
  addEventListener('pagehide', () => {
    documentNonce = null;
    stopPreview(); pending = undefined; armed = null; attempt = null;
    samples.length = 0;
  });
  addEventListener('pageshow', event => {
    if (event.persisted && documentNonce === null) documentNonce = newDocumentNonce();
  });
  addEventListener('popstate', stopPreview);
  addEventListener('hashchange', stopPreview);

  Object.defineProperty(window,'__sharkySidebar', {value:(action, p, issuedDocumentNonce, startPoint) => {
    if (documentNonce === null || issuedDocumentNonce !== documentNonce) return -4;
    try { return operate(action, p, startPoint); }
    catch { stopPreview(); return -1; }
  }});
  window.__sharkySidebarReport = () => {
    if (blocked()) return JSON.stringify({schema:1,blocked:true,page:pageKind()});
    evidence('report-now');
    const report = {schema:1,page:pageKind(),phase:attempt?.phase ?? null,armed:!!armed,samples:samples.slice()};
    while (report.samples.length > 1 && JSON.stringify(report).length > 18000) report.samples.shift();
    return JSON.stringify(report);
  };
  window.__sharkySidebarArmDiagnostic = armDiagnostic;
  window.__sharkyChatMenu = menu;
  window.__sharkyChatList = identify;
})();
