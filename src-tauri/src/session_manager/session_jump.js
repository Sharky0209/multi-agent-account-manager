// Retried by the owning native view, never by a timer left on a parked page.
// "pending" means only that a menu was opened, not that a chat was selected.
(({ id, title, main }) => {
  if (window !== window.top || !['https://muse.ai','https://www.muse.ai'].includes(location.origin)) return false;
  const root = window.__sharkyChatList?.() || document;
  const rows = [...root.querySelectorAll(
    '[data-session-id],[data-conversation-id],[data-thread-id],nav a,aside a,nav button,aside button,[role="listitem"],[data-testid*="session"],[role="option"]'
    + (root !== document ? ',button,[role="button"],a' : '')
  )].filter(el => !el.closest('article,[contenteditable="true"],form') && !el.disabled && el.getClientRects().length);
  const exact = rows.find(row => {
    if ([row.dataset.sessionId,row.dataset.conversationId,row.dataset.threadId].includes(id)) return true;
    if (!row.href) return false;
    try {
      const url = new URL(row.href,location.href);
      return url.origin === location.origin &&
        (url.pathname.split('/').includes(id) || ['session','session_id','sessionId','conversationId'].some(k=>url.searchParams.get(k)===id));
    } catch { return false; }
  });
  const matches = label => label && ((title && label.trim() === title) || (main && /^(主聊天|主聊|主会话|Main chat)$/i.test(label.trim())));
  const titles = rows.filter(row => {
    if (row.dataset.sessionId || row.dataset.threadId || row.dataset.conversationId) {
      if (!main && !id.startsWith('title:')) return false;
    }
    return [row.title,row.getAttribute('aria-label'),row.textContent,
      ...Array.from(row.querySelectorAll('span,[data-title],div')).filter(n=>!n.childElementCount).map(n=>n.textContent)].some(matches);
  }).filter((row,_,all)=>!all.some(other=>other!==row && row.contains(other)));
  const target = exact || (titles.length === 1 && title !== '未命名旁聊' ? titles[0] : null);
  if (target) {
    const link=target.closest('a[href]');
    if (link && new URL(link.href,location.href).origin !== location.origin) return false;
    delete window.__sharkyJump;
    target.click();
    return true;
  }
  if (window.__sharkyJump?.id === id && Date.now() - window.__sharkyJump.time < 2600) return 'pending';
  if (root !== document) return false;
  const menu = window.__sharkyChatMenu?.() || document.querySelector('button[aria-label*="sidebar" i],button[aria-label*="侧边栏"],button[aria-label*="会话列表"],button[data-testid="open-sidebar-button"]');
  if (!menu) return false;
  window.__sharkyJump={id,time:Date.now()};
  menu.click();
  return 'pending';
})(__SHARKY_SESSION__)
