const extractAvatar = (force = false) => {
  const now = Date.now();
  const valid = raw => {
    if (typeof raw !== "string") return "";
    if (/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(raw) && raw.length < 480000) return raw;
    try {
      if (!raw || raw.length > 4096) return "";
      const u = new URL(raw, location.href);
      if (u.protocol !== "https:" || u.username || u.password ||
          /(?:default[-_]?avatar|avatar[-_]?(?:default|placeholder)|generic[-_]?avatar|default[-_]?profile)/i.test(u.pathname)) return "";
      return u.href;
    } catch (_) { return ""; }
  };
  // Unreadable corporate CDN images go back through the account-specific
  // allowlist in Rust. Never forward login cookies to their origin.
  const remote = raw => {
    const url = valid(raw);
    if (!url || url.startsWith("data:")) return url;
    if (!force && window.__sharkySentPhoto === url && now - (window.__sharkySentAt || 0) < 120000) return "";
    window.__sharkySentPhoto = url;
    window.__sharkySentAt = now;
    return url;
  };
  const excluded = '.landing-rebus-avatar-slot,article,[data-message-id],[data-session-id],[role="log"],[data-testid*="message" i],[data-testid*="conversation-row" i]';
  // Hatch can render a canvas, video poster, background image or an <img>.
  // Attribute markers often live on a parent, not the media node itself.
  const own = [
    '[data-hatch-media-owner="avatar-layer"]',
    '[data-hatch-avatar-host]:not([data-hatch-avatar-host-hidden="true"])',
    '[data-hatch-avatar-media-static]', '[class*="hatch-avatar" i]',
    '[data-avatar-parity-side]', '[data-hatch-avatar-host]',
    '[data-testid*="profile" i]', 'nav [data-testid*="avatar" i]',
    'header [data-testid*="user" i]', 'header [class*="avatar" i]',
    'nav [class*="avatar" i]', 'button[aria-label*="Profile" i]',
    'button[aria-label*="Account" i]', 'button[aria-label*="User" i]',
    'button[aria-label*="Settings" i]', '[aria-label*="头像"]',
    'button[aria-label*="账号"]', '[data-testid*="avatar" i]', 'img[alt*="avatar" i]'
  ];
  const seen = new Set();
  const sample = el => {
    const video = el.tagName === "VIDEO", drawn = el.tagName === "CANVAS";
    const sw = video ? el.videoWidth : drawn ? el.width : el.naturalWidth;
    const sh = video ? el.videoHeight : drawn ? el.height : el.naturalHeight;
    const src = video ? el.poster : el.currentSrc || el.src || "";
    if (src && !src.startsWith("blob:") && !valid(src)) return "";
    if (!sw || !sh || sw < 8 || sh < 8 || (video && el.readyState < 2)) return remote(src);
    const key = src || el;
    if (!force && window.__maamAvatarKey === key && window.__maamAvatarData &&
        now - (window.__maamAvatarCheckedAt || 0) < 120000) return window.__maamAvatarData;
    try {
      const size = 96, canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) return remote(src);
      const side = Math.min(sw, sh);
      ctx.drawImage(el, (sw-side)/2, (sh-side)/2, side, side, 0, 0, size, size);
      const px = ctx.getImageData(0, 0, size, size).data;
      let visible = 0;
      for (let i = 3; i < px.length; i += 64) {
        if (px[i] > 12 && ++visible >= 4) break;
      }
      if (visible < 4) return remote(src);
      const data = canvas.toDataURL("image/webp", .9);
      if (data.length > 32 && data.length < 80000 && valid(data)) {
        window.__maamAvatarKey = key;
        window.__maamAvatarData = data;
        window.__maamAvatarCheckedAt = now;
        return data;
      }
    } catch (_) { /* tainted canvas */ }
    return remote(src);
  };
  for (const selector of own) {
    const hatch = selector.includes("hatch");
    for (const host of document.querySelectorAll(selector)) {
      if (host.closest(excluded)) continue;
      const els = [host, ...host.querySelectorAll('img,video,canvas,[style*="background"]')];
      if (host.shadowRoot) els.push(...host.shadowRoot.querySelectorAll("img,video,canvas"));
      for (const el of els) {
        if (seen.has(el) || el.closest(excluded)) continue;
        seen.add(el);
        const r = el.getBoundingClientRect();
        if (!hatch && (r.width < 16 || r.height < 16 || r.width > 520 || Math.abs(r.width-r.height)>64)) continue;
        if (["CANVAS", "IMG", "VIDEO"].includes(el.tagName)) {
          const data = sample(el);
          if (data) return data;
        }
        const css = getComputedStyle(el).backgroundImage || "";
        const url = css.match(/^url\(["']?(.+?)["']?\)$/i)?.[1];
        const data = remote(url);
        if (data) return data;
      }
    }
  }
  return remote(window.__maamApiAvatar);
};
