// Only run on the top-level Muse app. This code never sees the account list,
// authentication data, or native callbacks. The gesture owner sends a fraction.
(() => {
  if (window !== window.top || !['https://muse.ai', 'https://www.muse.ai'].includes(location.origin)
      || window.__sharkySidebar) return;

  const buttons = 'button,[role="button"]';
  const menuPattern = /sidebar|side-bar|toggle.navigation|session.list|chat.list|conversations.menu|history.panel|open.menu|侧边栏|侧栏|会话列表|展开对话|聊天列表|打开菜单/i;
  const label = el => ['aria-label','title','data-testid','aria-controls'].map(a=>el.getAttribute(a) || '').join(' ').trim();
  const visible = el => {
    const b = el.getBoundingClientRect();
    return b.width > 0 && b.height > 0 && b.right > 0 && b.left < innerWidth && b.bottom > 0 &&
      b.top < innerHeight && getComputedStyle(el).visibility !== 'hidden';
  };
  function menu() {
    const candidates = Array.from(document.querySelectorAll(buttons)).filter(el => {
      if (el.disabled || el.closest('form,article,[role="menu"],[role="dialog"],[contenteditable="true"]')) return false;
      const b = el.getBoundingClientRect();
      return b.top >= -4 && b.top < 120 && b.left < innerWidth * .5 && visible(el);
    });
    return candidates.find(el=>menuPattern.test(label(el)) && !/close|收起|关闭/i.test(label(el))) ||
      candidates.find(el => {
        // The compact header sometimes renders an unlabeled hamburger icon.
        const b = el.getBoundingClientRect();
        return b.left < 72 && !el.textContent.trim() &&
          (/^(menu|菜单|导航)$/i.test(label(el)) ||
           el.querySelector('svg.lucide-panel-left,svg.lucide-menu,svg[data-icon="bars"],svg[data-icon="sidebar"],[data-testid="menu-icon"]'));
      });
  }
  function identify() {
    const candidates = new Set(document.querySelectorAll(
      'aside,nav,[role="navigation"],[role="dialog"],[data-sidebar],[data-testid*="sidebar" i],[class*="sidebar" i],[class*="drawer" i],[data-vaul-drawer]'));
    // Some builds have only unlabelled nested divs. Ascend from the two
    // section headings, never from arbitrary message or composer content.
    for (let el of document.querySelectorAll('span,h2,h3,button,div')) {
      if (el.childElementCount || !/^(主聊天|主聊|旁聊|main chat|side chats?)$/i.test(el.textContent.trim()) || el.closest('article,form,[contenteditable]')) continue;
      for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) candidates.add(n);
    }
    return Array.from(candidates).filter(el => {
      if (el.matches('[aria-hidden="true"],[data-state="closed"]') || el.querySelector('textarea,[contenteditable=true]')) return false;
      const b = el.getBoundingClientRect();
      if (b.width < Math.min(170,innerWidth*.5) || b.width > innerWidth*.98 || b.height < innerHeight*.45 ||
          b.left > 40 || b.right < -2 || getComputedStyle(el).visibility === 'hidden') return false;
      const text = el.textContent;
      const main = /主聊天|主聊|主会话|main chat/i.test(text);
      const side = /旁聊|side chats?/i.test(text);
      const list = !!el.querySelector('[data-session-id],[data-thread-id],[data-conversation-id],a[href*="/chat/"],a[href*="session="]');
      const search = !!el.querySelector('input[placeholder*="搜索"],input[placeholder*="search" i],[type="search"]');
      return (main && side) || ((main || side || list) && (search || list));
    }).sort((a,b)=>b.getBoundingClientRect().height-a.getBoundingClientRect().height)[0];
  }
  let gesture;
  function save(el, keys) {
    const saved = keys.map(k=>[k,el.style.getPropertyValue(k),el.style.getPropertyPriority(k)]);
    return () => saved.forEach(([key,v,p])=>v ? el.style.setProperty(key,v,p) : el.style.removeProperty(key));
  }
  function sendTouch(g, name, x) {
    if (!g.origin || !window.Touch || !window.TouchEvent) return;
    try {
      const touch = new Touch({identifier:47,target:g.origin,clientX:x,clientY:g.y,pageX:x,pageY:g.y,screenX:x,screenY:g.y});
      const list = name === 'touchend' || name === 'touchcancel' ? [] : [touch];
      g.origin.dispatchEvent(new TouchEvent(name,{bubbles:true,cancelable:true,composed:true,touches:list,targetTouches:list,changedTouches:[touch]}));
    } catch { g.origin = null; }
  }
  function sync(g, fraction) {
    if (g.origin) sendTouch(g,'touchmove',Math.max(2,innerWidth*.8*fraction));
    if (!g.panel?.isConnected) {
      if (fraction < 1 && performance.now() - (g.checked || -100) < 36) return 0;
      g.checked=performance.now();
      const panel = identify();
      if (!panel) return 0;
      if (g.panel === undefined && g.alreadyOpen) { g.panel=panel; return 1; }
      if (panel.getBoundingClientRect().right <= 0 && !g.trigger) return 0;
      g.restore?.();
      g.panel=panel;
      g.restore=save(panel,['transition','transform','translate','animation']);
      const mask = panel.parentElement?.querySelector('[data-vaul-overlay],[class*="backdrop" i],[data-radix-dialog-overlay]');
      if (mask && !mask.contains(panel)) {
        g.mask=mask;
        g.restoreMask=save(mask,['opacity','transition']);
        mask.style.setProperty('transition','none','important');
      }
    }
    if (!g.alreadyOpen) {
      const s=g.panel.style;
      s.setProperty('transition','none','important');
      s.setProperty('animation','none','important');
      s.setProperty('translate','none','important');
      s.setProperty('transform','translate3d('+((fraction-1)*100)+'%,0,0)','important');
      g.mask?.style.setProperty('opacity',String(fraction*.6),'important');
    }
    return 1;
  }
  function stop(g, commit) {
    if (g.origin) sendTouch(g,commit?'touchend':'touchcancel',commit?innerWidth*.8:2);
    g.restore?.();
    g.restoreMask?.();
    if (!commit && !g.alreadyOpen) {
      const back = g.panel && Array.from(g.panel.querySelectorAll(buttons)).find(el=>
        visible(el) && /^(?:close|关闭)$|(?:close|hide).{0,4}(?:sidebar|menu)|(?:关闭|收起)(?:列表|侧栏|菜单|侧边栏)/i.test(label(el)));
      if (back) back.click();
      else if (g.mask?.isConnected) g.mask.click();
      else if (g.trigger?.isConnected && (g.panel || g.trigger.getAttribute('aria-expanded') === 'true')) g.trigger.click();
      else if (g.panel) document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    }
    if (gesture===g) gesture=null;
  }
  function operate(action,fraction=0) {
    if (action==='visible') {
      const el=identify();
      return el && visible(el) && el.getBoundingClientRect().left > -el.getBoundingClientRect().width*.5 ? 1 : 0;
    }
    if (action==='start') {
      if (gesture) stop(gesture,false);
      const found=identify();
      const g=gesture={alreadyOpen:found && visible(found) && found.getBoundingClientRect().left>=-2};
      if (!g.alreadyOpen) {
        g.trigger=menu();
        if (g.trigger) g.trigger.click();
        else {
          g.y=Math.round(innerHeight*.48);
          g.origin=document.elementFromPoint(2,g.y);
          sendTouch(g,'touchstart',2);
        }
      }
    }
    const g=gesture;
    if (!g) return -1;
    if (action==='cancel') {stop(g,false); return 0;}
    if (action==='finish' && g.origin) {
      sendTouch(g,'touchmove',innerWidth*.8);
      sendTouch(g,'touchend',innerWidth*.8);
      g.origin=null;
    }
    const ready=sync(g,Math.max(0,Math.min(1,fraction)));
    if (action==='finish' && ready) {
      stop(g,true);
      return 1;
    }
    return ready;
  }
  window.__sharkySidebar=(action,p)=>{
    try {return operate(action,p);}
    catch {if (gesture) stop(gesture,false);return -1;}
  };
  window.__sharkyChatMenu=menu;
  window.__sharkyChatList=identify;
})();
