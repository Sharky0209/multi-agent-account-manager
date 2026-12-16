const extractAvatar = () => {
  const avatarNow = Date.now();
  // Some official CDN images taint the browser canvas. Hand only the URL of
  // a matching identity image to the native client, at most once per 2 min.
  const remote = raw => {
    if (typeof raw !== 'string' || !raw.startsWith('https://') || raw.length > 4096) return '';
    if (window.__sharkySentPhoto === raw && avatarNow - (window.__sharkySentAt || 0) < 120000) return '';
    window.__sharkySentPhoto = raw;
    window.__sharkySentAt = avatarNow;
    return raw;
  };
  const fallback = () => typeof window.__maamApiAvatar === 'string' && window.__maamApiAvatar.startsWith('data:image/')
    ? window.__maamApiAvatar : remote(window.__maamApiAvatar);
  const selectors = [
    '[data-hatch-media-owner="avatar-layer"]',
    '[data-hatch-avatar-host]:not([data-hatch-avatar-host-hidden="true"]) img',
    '[data-hatch-avatar-host]:not([data-hatch-avatar-host-hidden="true"]) video',
    '[data-hatch-avatar-host] img',
    '[data-hatch-avatar-host] video',
    '[data-hatch-avatar-media-static] img',
    '[data-hatch-avatar-media-static] video',
    '[class*="hatch-avatar"] img',
    '[class*="hatch-avatar"] video',
    '[data-avatar-parity-side] img',
    '[data-testid*="profile" i] img',
    'nav [data-testid*="avatar" i] img',
    'header [data-testid*="user" i] img',
    'header [class*="avatar" i] img',
    'nav [class*="avatar" i] img',
    'button[aria-label*="Profile" i] img',
    'button[aria-label*="Account" i] img',
    'button[aria-label*="User" i] img',
    'button[aria-label*="Settings" i] img',
    '[data-testid*="avatar" i] img',
    '[aria-label*="头像"] img',
    'img[alt*="avatar" i]'
  ];
  let target = null;
  for (const sel of selectors) {
    const isHatchAvatar = sel.includes('hatch');
    const list = document.querySelectorAll(sel);
    for (const el of list) {
      if (el.closest?.('.landing-rebus-avatar-slot, article, [data-message-id], [role="log"], [data-testid*="message" i]')) continue;
      const r = el.getBoundingClientRect();
      if (!isHatchAvatar && (r.width < 16 || r.height < 16 || r.width > 520 || Math.abs(r.width - r.height) > 64)) continue;
      if (isHatchAvatar && r.width > 520) continue;
      if (el.tagName === 'IMG' && el.complete && el.naturalWidth > 0) {
        target = el;
        break;
      }
      if (el.tagName === 'VIDEO' && el.readyState >= 2 && el.videoWidth > 0) {
        target = el;
        break;
      }
    }
    if (target) break;
  }
  if (!target) return fallback();
  const srcKey = target.currentSrc || target.src || target.poster || '';
  if (srcKey && window.__maamAvatarKey === srcKey && window.__maamAvatarData && avatarNow - (window.__maamAvatarCheckedAt || 0) < 120000) {
    return window.__maamAvatarData;
  }
  try {
    const sw = target.tagName === 'VIDEO' ? target.videoWidth : target.naturalWidth;
    const sh = target.tagName === 'VIDEO' ? target.videoHeight : target.naturalHeight;
    if (!sw || !sh) return fallback();
    const size = 72;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    const side = Math.min(sw, sh);
    const sx = (sw - side) / 2;
    const sy = (sh - side) / 2;
    ctx.drawImage(target, sx, sy, side, side, 0, 0, size, size);
    const px = ctx.getImageData(0, 0, size, size).data;
    let visible = 0;
    for (let i = 3; i < px.length; i += 64) {
      if (px[i] > 12) { visible++; if (visible >= 4) break; }
    }
    if (visible < 4) return fallback();
    let dataUrl = canvas.toDataURL('image/webp', 0.86);
    if (!dataUrl || dataUrl.length < 32) {
      dataUrl = canvas.toDataURL('image/png');
    }
    if (dataUrl && dataUrl.startsWith('data:image/') && dataUrl.length < 60000) {
      window.__maamAvatarKey = srcKey;
      window.__maamAvatarData = dataUrl;
      window.__maamAvatarCheckedAt = avatarNow;
      return dataUrl;
    }
  } catch (_) {}
  return remote(target.poster || srcKey) || fallback();
};
