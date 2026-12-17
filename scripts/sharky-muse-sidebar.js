/* UI only. Evaluated in the current main-frame official page, never during auth. */
((action) => {
  if (self !== top || location.protocol !== "https:" ||
      !["muse.ai", "www.muse.ai"].includes(location.hostname) ||
      /(?:^|\/)(?:log-?in|sign-?in|oauth|auth|verify|challenge)(?:\/|$)/i.test(location.pathname) ||
      document.querySelector('input[type="password"],[aria-modal="true"]')) return "blocked";
  const onScreen = (node) => {
    if (!node || node.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    const rect = node.getBoundingClientRect();
    if (Math.min(rect.right, innerWidth) - Math.max(rect.left, 0) < 12 ||
        Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0) < 12) return false;
    for (let n = node; n; n = n.parentElement) {
      const style = getComputedStyle(n);
      if (style.display === "none" || style.visibility !== "visible" ||
          Number(style.opacity) < 0.1) return false;
    }
    return true;
  };
  // Never click a generic “conversation” button (e.g. New conversation),
  // arbitrary icon, or form submit. The native caller only permits one tap.
  const labels = new Set([
    "sidebar", "open sidebar", "show sidebar", "toggle sidebar", "conversation list", "show conversations",
    "chat history", "show chat history", "侧边栏", "打开侧边栏", "展开侧边栏", "切换侧边栏", "对话列表",
    "打开对话列表", "展开对话列表", "会话列表", "打开会话列表", "展开会话列表",
  ]);
  const knownControl = new Set(["open-sidebar-button", "sidebar-toggle"]);
  const controls = Array.from(document.querySelectorAll("button[aria-controls],button[aria-label],button[data-testid]"))
    .filter(button => !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
      !(button.type === "submit" && button.form) &&
      (labels.has((button.getAttribute("aria-label") || "").trim().toLowerCase()) ||
       knownControl.has(button.dataset.testid || "")));
  const panels = new Set(document.querySelectorAll(
    '[data-testid="conversation-sidebar"],[data-testid="session-sidebar"],[data-testid="chat-sidebar"]'
  ));
  for (const button of controls) {
    if (button.getAttribute("aria-expanded") === "false") continue;
    const id = (button.getAttribute("aria-controls") || "").trim();
    const linked = id && !/\s/.test(id) && document.getElementById(id);
    if (linked && (linked.matches('nav,aside,[role="navigation"],[role="complementary"]') ||
        linked.querySelector('nav,[role="navigation"],[data-session-id],[data-thread-id]'))) panels.add(linked);
  }
  const visible = [...panels].filter(panel => {
    if (!onScreen(panel)) return false;
    const rect = panel.getBoundingClientRect();
    const width = Math.min(rect.right, innerWidth) - Math.max(rect.left, 0);
    if (width < Math.max(72, Math.min(rect.width * 0.8, innerWidth * 0.8))) return false;
    const list = panel.querySelectorAll('a[href],button,[data-session-id],[data-thread-id],[role="listitem"]');
    return [...list].some(row => onScreen(row));
  });
  if (visible.length === 1) return "visible";
  if (visible.length > 1) return "ambiguous";
  if (action !== "open") return "unavailable";
  const candidates = controls.filter(button => {
    if (!onScreen(button)) return false;
    const rect = button.getBoundingClientRect();
    const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
    return hit && button.contains(hit);
  }).filter(button =>
    button.getAttribute("aria-expanded") !== "true" &&
    !/close|collapse|hide|关闭|收起/i.test(button.getAttribute("aria-label") || ""));
  if (candidates.length !== 1) return candidates.length ? "ambiguous" : "unavailable";
  candidates[0].click();
  return "pending"; // A click is never success. Native polls actual panel geometry.
})(__SHARKY_ACTION__)
