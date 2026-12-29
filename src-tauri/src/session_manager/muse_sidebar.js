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
    'open chat list', 'show chat list', 'open navigation', 'open conversations', 'show history',
    'expand sidebar', 'expand chat list', 'open side panel', 'toggle navigation', 'toggle conversations',
    '展开会话', '切换会话列表', '打开聊天记录', '展开聊天记录', '展开对话栏', '打开聊天侧边栏',
    'open chats', '打开聊天列表', '展开聊天列表', '聊天列表', '展开对话', '展开侧栏',
    '侧栏', '侧边栏', '打开侧栏', '打开侧边栏', '展开侧边栏', '切换侧边栏',
    '对话列表', '打开对话列表', '展开对话列表', '会话列表', '打开会话列表', '展开会话列表',
  ]);
  const closeLabels = new Set(['close sidebar', 'hide sidebar', 'close conversation list',
    'close chat list', 'close chat history', '关闭聊天列表', '收起聊天列表',
    '关闭侧栏', '关闭侧边栏', '收起侧栏', '收起侧边栏', '关闭会话列表', '收起会话列表', '关闭对话列表']);
  const knownControls = new Set(['open-sidebar-button', 'sidebar-toggle', 'sidebar-trigger',
    'open-conversation-list', 'chat-sidebar-trigger', 'toggle-sidebar-button', 'mobile-sidebar-toggle']);
  const panelSelector = '[data-testid="conversation-sidebar"],[data-testid="session-sidebar"],' +
    '[data-testid="chat-sidebar"],[data-sidebar="sidebar"],[data-testid="conversation-list"],' +
    '[data-testid="chat-history"],[data-testid="mobile-sidebar"],[data-slot="sidebar"]';
  const label = el => (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().toLowerCase();
  const pathnameBlocked = () => /(?:^|\/)(?:login|log-in|signin|sign-in|oauth|auth|verify|verification|challenge|captcha)(?:\/|$)/i.test(location.pathname);

  function drawable(el, control = false) {
    if (!el?.isConnected || el.closest('[hidden],[inert],[aria-hidden="true"]') ||
        (!control && el.closest('[data-state="closed"]'))) return false;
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
    // A closed trigger is still visible. data-state="closed" describes its panel.
    if (!drawable(el,true) || el.disabled || el.getAttribute('aria-disabled') === 'true' ||
        (el.type === 'submit' && el.form) || el.closest('form,article,[contenteditable="true"]')) return false;
    const { x, y, box } = geometry(el);
    return x >= 12 && y >= 12 && within(el, hitAt(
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
    return id && !/\s/.test(id) ? control.getRootNode().getElementById(id) : null;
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
    for (const mark of [el, ...el.querySelectorAll('svg,use,img,span,i,[data-icon]')]) {
      if (iconName.test(mark.getAttribute('data-icon') || '') ||
          ((mark.localName === 'svg' || mark.localName === 'i') &&
           iconName.test(mark.getAttribute('class') || '') && !/account|user|profile|more|close|settings/i.test(mark.getAttribute('class') || '')) ||
          (mark.localName === 'use' && iconName.test(mark.getAttribute('href') || mark.getAttribute('xlink:href') || '')) ||
          (mark.localName === 'img' && menuName.test(mark.alt))) return true;
    }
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
        if (d.length >= 2400) continue;
        if (/[aAcCqQ]/.test(d) && filledBars(shape)) return true;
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
  // Filled paths with rounded ends, SVG symbols and CSS masks often have
  // no line elements. Sample only the local geometry of a small corner icon.
  function filledBars(path) {
    if (typeof path.isPointInFill !== 'function') return false;
    let box;
    try { box = path.getBBox(); } catch { return false; }
    if (!box || box.width < 5 || box.height < 3 || box.width < box.height * .9) return false;
    let runs = 0, thickness = 0;
    for (let y=0; y<24; y++) {
      let solid=0;
      for (let x=1; x<=9; x++) {
        const p = new DOMPoint(box.x + box.width*x/10, box.y + box.height*(y+.5)/24);
        if (path.isPointInFill(p)) solid++;
      }
      if (solid >= 5) {
        if (thickness++ === 0) runs++;
        if (thickness > 8) return false;
      } else {
        if (thickness && thickness < 2) return false;
        thickness = 0;
      }
    }
    return runs === 2 || runs === 3;
  }
  const parentOf = el => el.parentElement || el.getRootNode()?.host;
  function hitAt(x,y) {
    let hit = document.elementFromPoint(x,y);
    for (let n=0; n<6 && hit?.shadowRoot; n++) {
      const inner = hit.shadowRoot.elementFromPoint?.(x,y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  }
  function within(el, hit) {
    while (hit) {
      if (el.contains(hit)) return true;
      hit = hit.getRootNode()?.host;
    }
    return false;
  }
  const unrelated = 'a,form,article,input,select,textarea,summary,iframe,video,[inert],[disabled],'+
    '[aria-disabled="true"],[role="menu"],[role="dialog"],[role="link"],[role="textbox"],'+
    '[role="switch"],[role="tab"],[contenteditable]:not([contenteditable="false"]),[data-message-id]';
  const trigger = 'button,[role="button"],[data-sidebar="trigger"],[data-slot="sidebar-trigger"]';
  const menuName = /^(?:(?:open|toggle|show|expand) )?(?:main |chat |navigation |side )?menu$|^(?:展开|打开|显示|切换)?(?:主|侧边|导航|对话|聊天)?菜单$/i;
  const iconName = /(?:^|[-_#\s/])(?:hamburger|menu(?:-\d+)?|align-left|panel-left|sidebar(?:-open)?|bars(?:-\d+)?)(?:[.?_#\s/-]|$)/i;

  // The native page may use an ordinary div with delegated touch handling.
  // A hit point locates the owner. It is never sufficient to authorize a tap.
  function cornerOwner(hit, observed = false) {
    let owner = null;
    for (let el=hit; el && el!==document.body; el=parentOf(el)) {
      if (el.matches(unrelated) || el.isContentEditable) return null;
      if (!(el instanceof HTMLElement || el instanceof SVGSVGElement)) continue;
      const r=el.getBoundingClientRect();
      if (r.width<12 || r.height<12 || r.width>84 || r.height>84 ||
          r.left< -2 || r.top< -2 || r.left+r.width/2>76 || r.top+r.height/2>122) {
        if (el.matches(trigger)) return null;
        continue;
      }
      if (!owner || el.matches(trigger) ||
          (r.width >= 26 && r.width <= 62 && r.height >= 26 && r.height <= 62)) owner=el;
      if (el.matches(trigger)) break;
    }
    if (!owner || !clickable(owner) || !isOpening(owner)) return null;
    const name=label(owner);
    if (!observed && name && !controlLabels.has(name) && !menuName.test(name)) return null;
    const target=mapped(owner);
    if (target && !panelLike(target) && !knownSidebar(target) && !target.matches('[role="dialog"],[data-vaul-drawer]')) return null;
    if (owner.querySelector('button,a[href],input,textarea,select,[role="button"]')) return null;
    if (owner.closest('[aria-disabled=true],[contenteditable=true],[disabled],article,[role="dialog"],[role="menu"],[data-message-id],form,a,[inert]')) return null;
    return owner;
  }
  function cornerControls() {
    const found=new Set(), seen=new Set();
    for (const y of [22,42,60,78,98,116]) for (const x of [12,28,44,60,74]) {
      const hit=hitAt(x,y);
      if (!hit || seen.has(hit)) continue;
      seen.add(hit);
      const owner=cornerOwner(hit);
      if (owner) found.add(owner);
    }
    return [...found].filter(el=>![...found].some(other=>other!==el && other.contains(el)));
  }
  function cornerMenus() {
    return cornerControls().filter(el => hasMenuGlyph(el) || el.matches('[data-sidebar="trigger"],[data-slot="sidebar-trigger"]'));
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
  const hatchHeader = '[data-testid="hatch-chat-leading-controls"]';
  function openers() {
    // Muse renders Back to main chat beside the switcher on thread routes.
    // A hidden or ambiguous switcher must never redirect activation to Back.
    if (document.querySelector(hatchHeader)) {
      return [...document.querySelectorAll(hatchHeader + ' button[data-testid="hatch-chat-switcher-trigger"]')]
        .filter(el => !el.closest(unrelated) && isOpening(el) && clickable(el));
    }
    const remembered = learnedOpener();
    if (remembered) return [remembered];
    const named = controls().filter(el => isOpening(el) && clickable(el));
    return named.length ? named : cornerMenus().filter(isOpening);
  }
  function menu() {
    if (blocked()) return null;
    const candidates = openers();
    return candidates.length === 1 ? candidates[0] : null;
  }
  const idRow = '[data-session-id],[data-thread-id],[data-conversation-id],[data-chat-id]';
  const actionRow = 'a[href],button,[role="tab"],[role="menuitem"],[data-pressable],[data-radix-collection-item],[role="link"],[role="button"],[role="option"],[tabindex="0"]';
  const mainTitle = /^(?:主聊天|主会话|主聊|main chat|main conversation)(?:$|\s|刚刚|今天|昨天|\d)/i;
  const sideTitle = /^(?:旁聊|旁聊列表|侧聊|side chats?|side conversations?)(?:$|\s|[（(])/i;
  const caption = el => (el.textContent || '').trim().slice(0,64);
  function localAnchor(el) {
    const a=el.closest('a[href]');
    if (!a) return true;
    try { return new URL(a.href, location.href).origin === location.origin; } catch { return false; }
  }
  function isAction(el) {
    return !el.closest('[disabled],[aria-disabled="true"],[inert],article,form,[contenteditable="true"]') &&
      (el.matches(actionRow+', [tabindex="-1"][aria-current], [role="listitem"][tabindex]') || typeof el.onclick === 'function' || getComputedStyle(el).cursor === 'pointer' ||
        getComputedStyle(el).touchAction === 'manipulation');
  }
  function conversationItems(panel) {
    const rows = new Set();
    if (panel.matches('[role="dialog"]') && panel.querySelector('[data-testid="hatch-chat-search-toolbar"]')) {
      for (const row of panel.querySelectorAll('[data-testid="hatch-thread-row"][role="button"]')) {
        if (isAction(row)) rows.add(row);
      }
    }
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
    if ([...rows].some(r=>drawable(r) && geometry(r).x >= 12)) return [...rows];
    // The Chinese mobile sheet uses a clickable main row followed by a
    // side-chat heading. Search, a title, a loading mask or + alone is not a row.
    const words = [...panel.querySelectorAll('button,span,div,p,h2,h3,li,strong,label,[role="heading"],[role="button"]')];
    // React rows can put the title, timestamp and actions into one div.
    // Match direct text independently of those siblings.
    const titled=(el,re)=>re.test(caption(el)) || re.test(label(el)) ||
      [...el.childNodes].some(n=>n.nodeType===3 && re.test(n.data.trim()));
    if (!words.some(el => titled(el,sideTitle) && drawable(el))) return [...rows];
    for (const word of words) {
      if (!titled(word,mainTitle)) continue;
      for (let el = word; el && el !== panel; el = el.parentElement) {
        const rect = el.getBoundingClientRect();
        if (isAction(el) &&
            localAnchor(el) && rect.width >= 64 && rect.height <= 104) {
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
    // Some versions use a plain portal without a landmark or a real search
    // input. Walk up from the left column, never scan the whole chat body.
    for (const y of [.12,.26,.44,.68]) {
      for (let el=hitAt(Math.min(80,innerWidth*.2),y*innerHeight); el && el!==document.body; el=parentOf(el)) {
        if (el.matches('article,[data-message-id],form')) break;
        const r=el.getBoundingClientRect();
        if (r.left > 48 || r.width < 140 || r.width > innerWidth*.96 || r.height < innerHeight*.4) continue;
        if (el.querySelector(idRow + ',a[href*="/chat/"],a[href*="/session/"]') ||
            /主聊天|主聊|主会话|main chat|main conversation/i.test((el.textContent || '').slice(0,260))) {
          panels.add(el);
          break;
        }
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
    // A portal above a still-mounted desktop sidebar owns hit testing.
    const dialogs = relevant.filter(el => el.matches('[role="dialog"],dialog') && geometry(el).x >= 72);
    if (dialogs.length === 1) return dialogs[0];
    const outer = relevant.filter(el => !relevant.some(other => other !== el && other.contains(el)));
    return outer.length === 1 ? outer[0] : null;
  }
  function officialVisible(panel = identify()) {
    if (gesture?.preview) return false; // visual preview is not an official open state
    if (!panel) return false;
    const { x, y, box } = geometry(panel);
    if (x < Math.max(72, box.width * .8) || y < Math.min(120, box.height * .55)) return false;
    return conversationItems(panel).some(el => {
      const { x, y, box } = geometry(el);
      if (!isAction(el) || !drawable(el) || x < 12 || y < 12 ||
          getComputedStyle(el).pointerEvents === 'none') return false;
      const left=Math.max(0,box.left), top=Math.max(0,box.top);
      return [.5,.25,.75].some(f=>within(el,hitAt(left+x*f,top+y/2)));
    });
  }

  let gesture;
  let pending;
  let cancelRowWait;
  let iconScope;
  let iconProbe = null;
  let nativeAuthority; // process-issued request on this provider document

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
      if (!candidates.length && !officialVisible()) {
        // Keep the actual top-left hit chain even if every candidate was
        // rejected. Never collect markup, classes, text, links or image data.
        const hits = new Set([22,42,66,90,114].map(y=>hitAt(30,y)));
        item.hits = [...hits].filter(Boolean).slice(0,5).map(el=>{
          const r=el.getBoundingClientRect(), tag=el.localName;
          return {tag:['svg','path','canvas','img','button','div','span','nav','a','iframe'].includes(tag) ? tag : 'other',
            role:safeRole(el),rect:[r.left,r.top,r.width,r.height].map(Math.round),
            named:!!label(el),touchable:!!cornerOwner(el,true)};
        });
        item.corner = cornerControls().slice(0,3).map(c=>({
          ...structure(c),glyph:hasMenuGlyph(c),svg:!!c.querySelector('svg'),
          raster:!!c.querySelector('canvas,img,picture'),pressed:c===learned?.node
        }));
      }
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
  // Only an observed, successful tap on this page may teach us an opaque
  // glyph. Never save markup, coordinates, labels or account data to storage.
  let learned = null, tap = null;
  function learnedOpener() {
    const node = learned?.node;
    if (!node) return null;
    if (!node.isConnected || learned.url !== location.href || label(node) !== learned.name) {
      learned = null;
      return null;
    }
    if (!clickable(node) || !isOpening(node)) return null;
    const r = node.getBoundingClientRect();
    return cornerOwner(hitAt(r.left+r.width/2,r.top+r.height/2),true)===node ? node : null;
  }
  function expireArm(token) {
    if (!token || armed !== token) return;
    armed = null;
    if (token.url === location.href && !blocked()) evidence('manual-expired');
  }
  function armDiagnostic() {
    if (blocked()) return false;
    tap = null;
    attempt = {started:performance.now(),phase:'manual-before'};
    const token = armed = {url:location.href,until:performance.now()+5000};
    evidence('manual-before');
    setTimeout(()=>expireArm(token),5000);
    return true;
  }
  function watchTap(record) {
    for (const ms of [120,480,1400,2800,4400]) setTimeout(() => {
      if (tap !== record || !documentNonce || record.url !== location.href || blocked()) return;
      if (record.diagnostic) evidence('manual-after-'+ms,record.node?.isConnected ? record.node : null);
      if (officialVisible()) {
        if (record.node) learned = {node:record.node,url:record.url,name:record.name};
        tap = null;
        armed = null;
        outcome('manual-verified');
      } else if (ms === 4400) {
        tap = null;
        if (record.diagnostic) outcome('manual-no-rows');
      }
    },ms);
  }
  function observeTap(event) {
    const point=event.touches?.[0] || event;
    if (!event.isTrusted || !documentNonce || (event.type==='pointerdown' && event.isPrimary===false) ||
        event.touches?.length>1) return;
    if (point.clientX>96 || point.clientY>144) {
      if (armed && event.type==='pointerdown' && !blocked()) evidence('manual-outside');
      return;
    }
    if (blocked()) return;
    const now=performance.now();
    if (armed && (armed.url!==location.href || now>=armed.until)) expireArm(armed);
    const hit=event.composedPath().find(n=>n instanceof Element);
    if (!hit) return;
    if (event.type==='click' && tap && tap.url===location.href && now-tap.started<1250 &&
        (tap.node?.contains(hit) || tap.hit===hit)) {
      if (tap.diagnostic) evidence('manual-click',tap.node || hit);
      return;
    }
    // Collect a pointer/touch sample before the page has a chance to unmount
    // its toggle. A delegated div may never send a click on iOS.
    if (event.type!=='click' && tap && now-tap.started<120 && tap.hit===hit) return;
    const node=cornerOwner(hit,true);
    const diagnostic = !!armed;
    if ((!node && !diagnostic) || officialVisible()) return;
    const record=tap={node,hit,started:now,url:location.href,name:node?label(node):'',diagnostic};
    if (diagnostic) {
      armed = null;
      evidence(event.type==='click'?'manual-click':'manual-down',node || hit);
    }
    watchTap(record);
  }
  for (const type of ['pointerdown','touchstart','click']) {
    window.addEventListener(type,observeTap,{capture:true,passive:true});
  }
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
  // Only after a native snapshot found ONE hamburger. Pixel evidence
  // is a locator; the DOM must still attest an unobstructed, unique owner.
  const historyName = /^(聊天记录|历史会话|对话历史|会话历史|sidebar menu|history|chats)$/i;
  const explicitOtherName = /^(?:back|go back|close|dismiss|new chat|new conversation|profile|account|settings|delete|返回|返回上一页|关闭|新对话|新建对话|账户|账号|个人资料|设置|删除)$/i;
  function explicitlyNotSidebar(el) {
    return !knownControls.has(el.dataset.testid) && !knownSidebar(mapped(el)) &&
      (explicitOtherName.test(label(el)) || closeLabels.has(label(el)) ||
       el.matches('[aria-haspopup="listbox"],[aria-haspopup="tree"]'));
  }
  function cornerButtons() {
    return [...document.querySelectorAll('button,[role="button"]')].filter(el => {
      const r=el.getBoundingClientRect();
      return r.left>=0 && r.top>=0 && r.left+r.width/2<=76 && r.top+r.height/2<=122 &&
        r.width>=24 && r.width<=52 && r.height>=24 && r.height<=52 && clickable(el);
    });
  }
  // Pin the snapshot to the actual element, never the first bars in a
  // screen-sized header. The snapshot itself is never passed to the page.
  let snapshotOwner;
  Object.defineProperty(window,'__sharkySidebarIconBox',{value:(nonce,id,url)=>{
    if (!documentNonce || nonce!==documentNonce || !nativeOwns(id,url,'committed') ||
        !iconScope || iconScope.request!==id || url!==location.href || blocked() ||
        pageKind()!=='conversation-route') return null;
    if (document.querySelector(hatchHeader)) return null;
    const buttons=cornerButtons();
    if (buttons.length!==1) return null;
    const b=buttons[0], r=b.getBoundingClientRect();
    if (explicitlyNotSidebar(b) || !isOpening(b) || !b.querySelector('svg') ||
        r.width<28 || r.width>40 || r.height<28 || r.height>40) return null;
    snapshotOwner={id,b,name:label(b)};
    return [r.left/innerWidth,r.top/innerHeight,r.width/innerWidth,r.height/innerHeight];
  }});
  function conversationButton(x,y,hit) {
    if (pageKind() !== 'conversation-route') return {control:null, veto:false};
    const buttons=cornerButtons();
    iconProbe.rawButtons = Math.min(99,buttons.length);
    if (!buttons.length) return {control:null,veto:false};
    const remaining = buttons.filter(b => !explicitlyNotSidebar(b));
    iconProbe.remainingButtons = Math.min(99,remaining.length);
    // Only an explicitly named history owner can exclude proven unrelated
    // siblings. An unknown button is never treated as a harmless sibling,
    // and an anonymous owner still needs the original single-button gate.
    if (remaining.length !== 1 || (buttons.length !== 1 && !historyName.test(label(remaining[0])))) {
      iconProbe.reason = 'icon-ambiguous-button';
      return {control:null,veto:true};
    }
    const b=remaining[0], r=b.getBoundingClientRect(), name=label(b);
    // Measure ownership before applying policy. A false default used to
    // masquerade as a miss even when only the accessible name was unfamiliar.
    const inside = box => x>=box.left && x<box.right && y>=box.top && y<box.bottom;
    iconProbe.pointOwned = inside(r) && within(b,hit);
    const reject = reason => {
      iconProbe.reason = reason;
      return {control:null,veto:true};
    };
    if (snapshotOwner && (snapshotOwner.b!==b || snapshotOwner.name!==name))
      return reject('icon-owner-changed');
    const liveGlyph=b.querySelector('svg');
    const g=liveGlyph?.getBoundingClientRect();
    // If the header moved between frames, require independent DOM bar
    // geometry and a clear current center. A masked point is always a veto.
    const recentered=!inside(r) && buttons.length===1 && name && g &&
      !hit?.closest(trigger+','+unrelated) && r.left<=24 && r.top<=36 &&
      g.width>=18 && g.width<=30 && g.height>=18 && g.height<=30 &&
      within(b,hitAt(g.left+g.width/2,g.top+g.height/2)) && hasMenuGlyph(b);
    if (!iconProbe.pointOwned && !recentered) return reject('icon-hit-mismatch');
    if (!isOpening(b) || b.closest(unrelated+',aside') ||
        b.querySelector('a,button,input,select,textarea,[role="button"]'))
      return reject('icon-unsafe-context');
    const popup = b.getAttribute('aria-haspopup');
    if (popup && !['dialog','menu','true','false'].includes(popup))
      return reject('icon-other-popup');
    const known = controlLabels.has(name) || menuName.test(name) || historyName.test(name);
    const other = /back|close|dismiss|new[ _-]?(chat|conversation)|profile|settings|delete|account|search|more|share|archive|logout|返回|后退|新建|新对话|新聊天|个人资料|设置|删除|账号|账户|搜索|更多|分享|归档|关闭|退出/i;
    if (other.test(b.dataset.testid || '') || (!known && other.test(name)))
      return reject('icon-other-action');
    // Muse's localized tooltip and screen-reader copy can change. For
    // unknown names accept only the single compact top-left SVG enclosing
    // the *native* hamburger, with an independent live center hit.
    const glyph = buttons.length===1 && r.width>=28 && r.width<=40 &&
      r.height>=28 && r.height<=40 && r.left<=24 && r.top<=36 &&
      [...b.querySelectorAll('svg')].some(svg=>{
        const g=svg.getBoundingClientRect();
        return getComputedStyle(svg).visibility==='visible' && Number(getComputedStyle(svg).opacity)>0 && g.width>=16 && g.width<=32 && g.height>=16 && g.height<=32 &&
          (inside(g) || recentered) && Math.abs(g.left+g.width/2-r.left-r.width/2)<=4 &&
          Math.abs(g.top+g.height/2-r.top-r.height/2)<=4 &&
          within(b,hitAt(g.left+g.width/2,g.top+g.height/2));
      });
    if (name && !known && !glyph) return reject('icon-name-unverified');
    if ((b.innerText || '').trim().length>1) {
      // Ignore SVG titles and clipped accessibility text, never a text action.
      const walker=document.createTreeWalker(b,NodeFilter.SHOW_TEXT);
      for(let t=walker.nextNode();t;t=walker.nextNode()) {
        if (!t.data.trim() || t.parentElement.closest('svg')) continue;
        const range=document.createRange();
        range.selectNodeContents(t);
        const box=range.getBoundingClientRect(), parent=t.parentElement.getBoundingClientRect();
        if (!glyph || (box.width>4 && box.height>4 && parent.width>2 && parent.height>2))
          return reject('icon-text-action');
      }
    }
    iconProbe.reason=recentered ? 'icon-live-glyph' : known || !name ? 'icon-button-verified' : 'icon-svg-verified';
    return {control:b,veto:false};
  }
  function checkedIcon(point) {
    iconProbe = {reason:'icon-invalid-point', rawButtons:null, remainingButtons:null, pointOwned:false};
    if (!Array.isArray(point) || point.length!==2 || !point.every(v=>Number.isFinite(v) && v>0 && v<1)) return null;
    const x=point[0]*innerWidth, y=point[1]*innerHeight;
    if (x>76 || y>122) { iconProbe.reason='icon-outside-corner'; return null; }
    if (openers().length!==0) { iconProbe.reason='icon-existing-openers'; return null; }
    if (document.querySelector(hatchHeader)) return null;
    const hit=hitAt(x,y);
    const button=conversationButton(x,y,hit);
    if (button.control || button.veto) return button.control;
    const owner=cornerOwner(hit);
    iconProbe.reason='icon-owner-rejected';
    if (!owner || !isOpening(owner) || owner.closest('aside') ||
        owner.matches('[aria-haspopup="listbox"],[aria-haspopup="tree"]')) return null;
    // Do not turn a text chip, arbitrary tool, or form action into a menu
    // even when two light lines nearby resemble a hamburger.
    if (!owner.querySelector('svg,canvas,img,picture,i') && !owner.matches('canvas,img') &&
        (owner.textContent || '').trim().length > 1) return null;
    const r=owner.getBoundingClientRect();
    if (Math.abs(x-r.left-r.width/2)>r.width*.36 || Math.abs(y-r.top-r.height/2)>r.height*.36) return null;
    iconProbe.reason='icon-corner-owner-verified';
    iconProbe.pointOwned=true;
    return owner;
  }
  function commitOpen(request) {
    // An asynchronous screenshot is valid only for this committed page
    // request, never a cancelled gesture or the next same-document URL.
    snapshotOwner = undefined;
    iconProbe = null;
    const status = issueOpen(undefined,request);
    iconScope = status === 0 ? {request,url:location.href,expires:performance.now()+4700} : undefined;
    return status;
  }
  function issueOpen(iconPoint, request) {
    if (stalePending()) { outcome('scope-or-deadline'); return -1; }
    if (officialVisible()) { pending = undefined; outcome('visible-confirmed'); return 1; }
    if (pending) return 2;   // one request already issued, never toggle again
    // A manual or provider swipe can mount a sheet before its rows.
    // Never toggle it shut while hydration/animation is in progress.
    if (pageKind()==='conversation-route' && [...document.querySelectorAll('[role="dialog"],dialog[open]')].some(el=>{
      const r=el.getBoundingClientRect();
      return drawable(el) && r.left<48 && r.right>0 && r.width>=140 && r.height>=160;
    })) {
      pending={request,url:location.href,expires:performance.now()+4700};
      return 2;
    }
    const control = menu() || (iconPoint && checkedIcon(iconPoint));
    if (!control) { outcome('awaiting-unique-control'); return 0; }
    // An actual press of this same owner can precede portal insertion.
    // Await that user's action; a second click could immediately close it.
    if (tap?.url === location.href && performance.now()-tap.started < 4400 &&
        (tap.node === control || within(control,tap.hit))) {
      pending = {request,url:location.href,expires:tap.started+4700};
      outcome('awaiting-visible-rows');
      return 2;
    }
    iconScope = undefined;
    pending = { request, url: location.href, expires: performance.now() + 4700 };
    outcome('single-click-issued',control);
    // Dispatch one normal DOM activation. Preserve delegated handlers on an
    // inner HTML icon without dispatching a second click on its parent.
    const rect=control.getBoundingClientRect();
    const child=hitAt(rect.left+rect.width/2,rect.top+rect.height/2);
    const target=child instanceof HTMLElement && within(control,child) &&
      !child.closest('a,input,select,textarea,form,[disabled],[aria-disabled="true"]') ? child : control;
    if (typeof target.click === 'function') target.click();
    else if (target instanceof SVGElement) {
      // An SVG may itself be the labelled button. Its interface has no
      // HTMLElement.click(). Activate that verified element once, no touch
      // sequence, coordinates or second event on an ancestor.
      target.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true,view:window}));
    } else {
      pending = undefined;
      return -1;
    }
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
  function operate(action, fraction, startPoint, request) {
    if (action === 'cancel') {
      const current = iconScope || gesture || pending;
      if (request !== undefined && current?.request !== undefined && current.request !== request) return 0;
      iconScope = undefined;
      cancelRowWait?.();
      stopPreview();
      return 0;
    }
    if (blocked()) { iconScope = undefined; stopPreview(); outcome('blocked-authentication'); return -2; }
    if (action === 'visible') {
      // A busy WebKit process may deliver the first check after the
      // deadline. Only a read of the same route can confirm late rows.
      if (pending && pending.url !== location.href) { outcome('scope-or-deadline'); return -1; }
      if (officialVisible()) { pending = undefined; outcome('visible-confirmed'); return 1; }
      if (stalePending()) { outcome('scope-or-deadline'); return -1; }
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
      return commitOpen(request);
    }
    if (action === 'open') {
      // A crop can lack sufficient contrast. Permit a live SVG hamburger
      // only for the same scoped, unobstructed button measured before capture.
      if (snapshotOwner && snapshotOwner.id===request && iconScope?.request===request &&
          iconScope.url===location.href && performance.now()<iconScope.expires) {
        const {b}=snapshotOwner;
        if (b.isConnected && clickable(b) && hasMenuGlyph(b)) {
          const r=b.getBoundingClientRect();
          iconScope=undefined;
          return issueOpen([(r.left+r.width/2)/innerWidth,(r.top+r.height/2)/innerHeight],request);
        }
      }
      return issueOpen(undefined,request);
    }
    if (action === 'icon') {
      // A repeated callback of this owner is read-only while its shot is pending.
      if (pending && pending.request === request && !stalePending()) return issueOpen(startPoint,request);
      if (!iconScope || iconScope.request !== request || iconScope.url !== location.href || performance.now() >= iconScope.expires) {
        iconProbe = {reason:'icon-no-current-commit'};
        return 0;
      }
      iconScope = undefined; // a native image gets one resolution attempt
      return issueOpen(startPoint,request);
    }
    if (action === 'start') {
      // R5 iOS sends normalized touch coordinates. Existing Android entry
      // uses its existing native exclusions and the same nonce check.
      iconScope = undefined;
      iconProbe = null;
      if (startPoint !== undefined && !canBeginNativeDrag(startPoint)) return -3;
      stopPreview();
      if (stalePending()) pending = undefined;
      const now = performance.now();
      if (!pending) attempt = {started:now,phase:'gesture'};
      const g = gesture = { request, url: location.href, styles: new Map(),
        idleEnd: now + 2000, hardEnd: now + 12000 };
      watchPreview(g);
      return preview(g, fraction);
    }
    const g = gesture;
    if (g && g.request !== request) return -1;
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
      return commitOpen(request); // only the committed native gesture can issue a click
    }
    return -1;
  }

  // The provider's sheet can be a sibling of the backdrop or a child of
  // it. Never forward a gesture to an unrelated button or message at right.
  function dismissal(panel) {
    const matches=controls().filter(btn => clickable(btn) &&
      (closeLabels.has(label(btn)) || mapped(btn) === panel && btn.getAttribute('aria-expanded') === 'true'));
    for (const btn of panel.querySelectorAll('button,[role="button"]')) {
      if (btn.closest('form,article,[data-message-id],[data-testid="hatch-thread-row"],'+idRow)) continue;
      if (btn.matches('[data-slot="sheet-close"],[data-slot="dialog-close"],[data-testid="hatch-chat-switcher-close"]') ||
          (panel.matches('[role="dialog"]') && /^(close|关闭)$/.test(label(btn)))) {
        if (clickable(btn) && !matches.includes(btn)) matches.push(btn);
      }
    }
    if (matches.length) return matches.length === 1 ? matches[0] : null;
    const right=innerWidth-5;
    if (panel.getBoundingClientRect().right >= right) return null;
    const hit=hitAt(right,innerHeight*.5);
    if (!(hit instanceof HTMLElement) || within(panel,hit) ||
        hit.closest('button,a,input,textarea,select,form,article,[role=button],[contenteditable],[data-message-id]')) return null;
    const marked=hit.closest('[data-slot="sheet-overlay"],[data-slot="dialog-overlay"],[data-vaul-overlay],' +
      '[data-testid="sidebar-backdrop"],[data-testid="hatch-chat-switcher-overlay"]');
    const el=marked || hit;
    if (el===document.body || el===document.documentElement) return null;
    const rect=el.getBoundingClientRect();
    const sibling=el.parentElement===panel.parentElement && el.childElementCount===0 && !el.textContent.trim();
    const wrapper=panel.parentElement===el && el.childElementCount===1;
    const shade=marked || ((sibling || wrapper) && ['absolute','fixed'].includes(getComputedStyle(el).position));
    return shade && rect.height>=innerHeight*.8 && rect.right>=right ? el : null;
  }
  function canDismissFrom(target,panel) {
    if (!(target instanceof Element) || target.closest('input:focus,textarea:focus,select,[contenteditable]:not([contenteditable="false"]),audio,video,[role=slider]') ||
        document.getSelection()?.type==='Range' || Math.abs((visualViewport?.scale??1)-1)>.02) return false;
    if (within(panel,target)) return true;
    const shade=dismissal(panel);
    return shade && within(shade,target);
  }
  function dismiss(d) {
    if (!d || d.url!==location.href || !d.panel.isConnected || d.panel!==identify() || !officialVisible(d.panel)) return false;
    const close=dismissal(d.panel);
    if (!close) return false;
    close.click();
    return true;
  }
  // A UIKit pan can cancel DOM touches on the sheet's scroll view. Reserve
  // the original panel in the isolated WK world before testing account swipe.
  // Only a completed pan can consume it, once, in the same document.
  let nativeDismiss;
  if (window.__sharkyNativeSidebarPan) {
    Object.defineProperty(window,'__sharkySidebarCapture',{value:(x,y)=>{
      nativeDismiss=undefined;
      if (!documentNonce) return false;
      const panel=identify();
      if (!panel || !officialVisible(panel)) return null;
      if (!canDismissFrom(hitAt(x*innerWidth,y*innerHeight),panel)) return false;
      const id=newDocumentNonce();
      nativeDismiss={id,panel,url:location.href};
      return id;
    }});
    Object.defineProperty(window,'__sharkySidebarDismiss',{value:id=>{
      if (!documentNonce || !nativeDismiss || nativeDismiss.id!==id) return false;
      const captured=nativeDismiss;
      nativeDismiss=undefined;
      return dismiss(captured);
    }});
  }
  let dismissDrag;
  function clearDismiss() {
    if (dismissDrag) document.documentElement.removeAttribute('data-sharky-sidebar-drag');
    dismissDrag=undefined;
  }
  document.addEventListener('touchstart', e=>{
    clearDismiss();
    const target=e.target;
    if (window.__sharkyNativeSidebarPan || !e.isTrusted || !documentNonce || e.touches.length!==1) return;
    const panel=identify();
    if (!panel || !officialVisible(panel) || !canDismissFrom(target,panel)) return;
    const t=e.touches[0];
    dismissDrag={panel,url:location.href,id:t.identifier,x:t.clientX,y:t.clientY,armed:false};
    document.documentElement.setAttribute('data-sharky-sidebar-drag','');
  },{capture:true,passive:true});
  document.addEventListener('touchmove', e=>{
    const d=dismissDrag,t=e.touches[0];
    if (!d || !e.isTrusted) return;
    if (e.touches.length!==1 || t.identifier!==d.id || !d.panel.isConnected || d.url!==location.href) return clearDismiss();
    const dx=d.x-t.clientX,dy=Math.abs(t.clientY-d.y);
    if (!d.armed) {
      if (Math.max(Math.abs(dx),dy)<9) return;
      if (dx<=0 || dx<dy*.65 || !e.cancelable) return clearDismiss();
      d.armed=true;
    }
    if (e.cancelable) e.preventDefault();
  },{capture:true,passive:false});
  document.addEventListener('touchend', e=>{
    const d=dismissDrag,t=e.changedTouches[0];
    clearDismiss();
    if (!d?.armed || !e.isTrusted || e.touches.length || t?.identifier!==d.id) return;
    if (e.cancelable) e.preventDefault();
    const threshold=Math.min(44,Math.max(24,d.x*.52));
    if (d.x-t.clientX>=Math.max(threshold,Math.abs(d.y-t.clientY)*.65)) dismiss(d);
  },{capture:true,passive:false});
  document.addEventListener('touchcancel',clearDismiss,true);
  addEventListener('pagehide',clearDismiss);

  // Do not let a native preview mask a real toggle operated independently by
  // the user or survive a browser navigation/detached provider document.
  document.addEventListener('pointerdown', event => {
    if (event.isTrusted && gesture?.control?.contains(event.target)) stopPreview();
  }, true);
  addEventListener('pagehide', () => {
    cancelRowWait?.();
    nativeDismiss = undefined;
    documentNonce = null;
    learned = tap = null;
    stopPreview(); pending = iconScope = undefined; if (nativeAuthority) nativeAuthority.phase='closed';
    iconProbe = null; armed = null; attempt = null;
    samples.length = 0;
  });
  addEventListener('pageshow', event => {
    if (event.persisted && documentNonce === null) documentNonce = newDocumentNonce();
  });
  function routeChanged() { nativeDismiss = undefined; clearDismiss(); iconScope = undefined; if (nativeAuthority) nativeAuthority.phase='closed'; stopPreview(); }
  addEventListener('popstate', routeChanged);
  addEventListener('hashchange', routeChanged);

  function freshNativeRequest(id) {
    const prev=nativeAuthority?.id;
    return !prev || id.length>prev.length || (id.length===prev.length && id>prev);
  }
  function nativeRouteMatches(route) {
    if (typeof route!=='string') return false;
    try { return new URL(route,location.href).href===location.href; } catch { return false; }
  }
  function nativeOwns(id, route, phase) {
    return nativeAuthority?.id===id && nativeAuthority.url===location.href &&
      nativeRouteMatches(route) && nativeAuthority.phase===phase &&
      performance.now()<nativeAuthority.deadline;
  }
  function dispatchNative(action,p,point,id,route) {
    // Android/legacy has no scoped request argument; maintain its receiver
    // protocol. iOS always sends a process-monotonic decimal ID and a URL.
    if (id===undefined) return operate(action,p,point,undefined);
    if (typeof id!=='string' || !/^[1-9][0-9]{0,19}$/.test(id) ||
        (id.length===20 && id>'18446744073709551615') || !nativeRouteMatches(route)) return -4;
    const now=performance.now();
    if (action==='start' || action==='request') {
      if (!freshNativeRequest(id)) return -4;
      nativeAuthority={id,url:location.href,phase:action==='start'?'gesture':'committed',
        deadline:now+(action==='start'?12000:7000)};
    } else if (action==='cancel') {
      // Cancel may beat its queued start, so keep a tombstone for this ID.
      if (nativeAuthority?.id!==id && !freshNativeRequest(id)) return 0;
      nativeAuthority={id,url:location.href,phase:'closed',deadline:now};
    } else if (action==='move' || action==='finish') {
      if (!nativeOwns(id,route,'gesture')) return -4;
      if (action==='finish') { nativeAuthority.phase='committed'; nativeAuthority.deadline=now+7000; }
    } else if (action==='open' || action==='icon' || action==='visible') {
      // Once a real row confirms an open, this ID is permanently read-only.
      // A user can close the panel before a queued duplicate open reaches JS.
      if (nativeOwns(id,route,'settled')) return blocked() ? -2 : officialVisible() ? 1 : 0;
      if (!nativeOwns(id,route,'committed')) return action==='icon' ? 0 : -4;
    } else return -4;
    const status=operate(action,p,point,id);
    if (status===-2 || status===-3) nativeAuthority.phase='closed';
    else if (status===1 && nativeAuthority.phase==='committed') nativeAuthority.phase='settled';
    return status;
  }
  Object.defineProperty(window,'__sharkySidebar', {value:(action, p, issuedDocumentNonce, startPoint, request, route) => {
    if (documentNonce === null || issuedDocumentNonce !== documentNonce) return -4;
    try { return dispatchNative(action,p,startPoint,request,route); }
    catch { stopPreview(); return -1; }
  }});
  // iOS awaits one result in the isolated document. A provider DOM update
  // can mount the row while the app's main thread is busy. Never click here.
  Object.defineProperty(window,'__sharkySidebarAwaitRows', {value:(nonce,scopedId,route) => {
    if (!documentNonce || nonce !== documentNonce) return -4;
    if (scopedId!==undefined && nativeOwns(scopedId,route,'settled')) {
      return dispatchNative('visible',0,undefined,scopedId,route);
    }
    if (scopedId!==undefined && !nativeOwns(scopedId,route,'committed')) return -4;
    cancelRowWait?.();
    const request = pending;
    const read = () => window.__sharkySidebar('visible',0,nonce,undefined,scopedId,route);
    const first = read();
    if (first !== 0 || !request) return first;
    return new Promise(resolve => {
      let timer, frame, finished = false;
      const finish = status => {
        if (finished) return;
        finished = true;
        observer.disconnect();
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        document.removeEventListener('transitionend',schedule,true);
        document.removeEventListener('animationend',schedule,true);
        if (cancelRowWait === cancel) cancelRowWait = undefined;
        resolve(status);
      };
      function cancel() { finish(-1); }
      function check() {
        frame = 0;
        if (finished) return;
        if (request !== pending || request.url !== location.href) return cancel();
        const status = read();
        if (status !== 0) return finish(status);
        const remaining = request.expires - performance.now();
        if (remaining <= 0) return cancel();
        // Canvas rendering and pure CSS transitions may produce no mutation.
        clearTimeout(timer);
        timer = setTimeout(check,Math.min(350,remaining));
      }
      function schedule() {
        if (!frame && !finished) frame = requestAnimationFrame(check);
      }
      const observer = new MutationObserver(schedule);
      cancelRowWait = cancel;
      observer.observe(document,{childList:true,subtree:true,characterData:true,
        attributes:true,attributeFilter:['class','style','hidden','inert','aria-hidden','aria-disabled','data-state']});
      document.addEventListener('transitionend',schedule,true);
      document.addEventListener('animationend',schedule,true);
      timer = setTimeout(check,350);
    });
  }});
  window.__sharkySidebarReport = () => {
    if (blocked()) return JSON.stringify({schema:1,blocked:true,page:pageKind()});
    if (armed && (performance.now()>=armed.until || armed.url!==location.href)) expireArm(armed);
    evidence('report-now');
    const report = {schema:2,page:pageKind(),phase:attempt?.phase ?? null,armed:!!armed,iconProbe,samples:samples.slice()};
    while (report.samples.length > 1 && JSON.stringify(report).length > 18000) report.samples.shift();
    return JSON.stringify(report);
  };
  window.__sharkySidebarArmDiagnostic = armDiagnostic;
  window.__sharkyChatMenu = menu;
  window.__sharkyChatList = identify;
})();
