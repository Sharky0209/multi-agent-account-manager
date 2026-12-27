// Inject only into the account's own main document. No page text, messages,
// arbitrary image URLs, or screenshots leave this widget.
function officialAvatar(expected) {
  try {
    if (window !== top || location.protocol !== 'https:' || !navigator.onLine) return ''
    const visible = el => {
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height || r.bottom <= 0 || r.right <= 0 || r.left >= innerWidth || r.top >= innerHeight) return false
      for (let e = el; e; e = e.parentElement) {
        const s = getComputedStyle(e)
        if (s.display === 'none' || s.visibility !== 'visible' || Number(s.opacity) === 0 || e.getAttribute('aria-hidden') === 'true') return false
        for (const attr of e.attributes) {
          if (/status|state|offline|connect|login|auth/i.test(attr.name) &&
              (/offline|disconnect|logged.out|expired|signed.out|未登录|离线|断开/i.test(attr.value) ||
              /offline|disconnected/.test(attr.name) && attr.value !== 'false' ||
              /connected|authenticated/.test(attr.name) && attr.value === 'false')) return false
        }
      }
      return true
    }
    const hosts = [...document.querySelectorAll('[data-hatch-status-sidebar-avatar],[data-hatch-avatar-host="true"][data-hatch-avatar-display-stage="chat-nav"]')].filter(visible)
    if (hosts.length !== 1 || !expected) return ''
    const host = hosts[0]
    const layers = [...host.querySelectorAll('[data-hatch-avatar-slot="current"][data-hatch-avatar-layer="ready"]')].filter(visible)
    if (layers.length !== 1) return ''
    const layer = layers[0]
    const media = (layer.matches('video,canvas,img') ? [layer] : [...layer.querySelectorAll('video,canvas,img')]).filter(visible)
    if (media.length !== 1) return ''
    const m = media[0]
    const source = String(m.currentSrc || m.src || m.getAttribute('poster') || '').toLowerCase()
    if (/default|placeholder|anonymous|generic|fallback|avatar[_-]?blank/.test(source)) return ''
    const name = host.dataset.hatchAvatarName || host.dataset.hatchStatusSidebarAvatarName ||
      host.dataset.hatchDisplayName || host.getAttribute('aria-label') || host.title ||
      layer.dataset.hatchAvatarName || m.alt || m.getAttribute('aria-label')
    if (!name || name.trim().normalize('NFC') !== expected.trim().normalize('NFC')) return ''
    const w = m.videoWidth ?? m.naturalWidth ?? m.width
    const h = m.videoHeight ?? m.naturalHeight ?? m.height
    const side = Math.min(w,h)
    if (side < 8) return ''
    const frame = document.createElement('canvas')
    frame.width = frame.height = 112
    const ctx = frame.getContext('2d')
    ctx.drawImage(m,(w-side)/2,(h-side)/2,side,side,0,0,112,112)
    const rgba = ctx.getImageData(0,0,112,112).data
    if (!rgba.some((v,i) => i%4===3 && v>100)) return ''
    const result = frame.toDataURL('image/webp',.89)
    return /^data:image\/(webp|png);base64,/.test(result) && result.length <= 90000 ? result : ''
  } catch { return '' }
}
