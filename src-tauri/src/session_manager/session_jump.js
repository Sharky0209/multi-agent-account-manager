// Main frame only. Values arrive as JSON arguments, never selectors.
(({ id, title, main }) => {
  if (location.protocol !== 'https:' || !['muse.ai','www.muse.ai'].includes(location.hostname)) return false;
  const find = () => {
    const rows = [...document.querySelectorAll('[data-session-id],[data-conversation-id],[data-thread-id],nav a,aside a,nav button,aside button,[role="listitem"],[data-testid*="session"]')];
    const exact = rows.find(row => {
      if ([row.dataset.sessionId,row.dataset.conversationId,row.dataset.threadId].includes(id)) return true;
      if (!row.href) return false;
      try {
        const url = new URL(row.href,location.href);
        return url.origin === location.origin &&
          (url.pathname.split('/').includes(id) || ['session','session_id','sessionId','conversationId'].some(k=>url.searchParams.get(k)===id));
      } catch { return false; }
    });
    const titles = rows.filter(row => {
      const label = (row.title || row.getAttribute('aria-label') || row.textContent || '').trim();
      return (title && label === title) || (main && /^(主聊|主会话|Main chat)$/i.test(label));
    });
    const target = exact || (titles.length === 1 && title !== '未命名旁聊' ? titles[0] : null);
    if (!target || (target.href && new URL(target.href,location.href).origin !== location.origin)) return false;
    target.click();
    return true;
  };
  if (find()) return true;
  const menu = document.querySelector('button[aria-label*="sidebar" i],button[aria-label*="侧边栏"],button[aria-label*="会话列表"],button[data-testid="open-sidebar-button"]');
  if (!menu) return false;
  menu.click();
  let attempts = 0;
  const retry = setInterval(() => {
    if (find() || ++attempts >= 12) clearInterval(retry);
  }, 100);
  return true;
})(__SHARKY_SESSION__)

