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
    // The sidebar can wrap the nav widget. Count its media owner only once.
    const owners = hosts.filter(el => !hosts.some(other => other !== el && el.contains(other)))
    if (owners.length !== 1 || !expected) return ''
    const host = owners[0]
    const layers = [...host.querySelectorAll('[data-hatch-avatar-slot="current"][data-hatch-avatar-layer="ready"]')].filter(visible)
    if (layers.length !== 1) return ''
    const layer = layers[0]
    const media = (layer.matches('video,canvas,img') ? [layer] : [...layer.querySelectorAll('video,canvas,img')]).filter(visible)
    const ready = media.filter(m => m.tagName === 'VIDEO' ? m.readyState >= 2 : m.tagName !== 'IMG' || m.complete && m.naturalWidth)
    if (ready.length !== 1) return ''
    const m = ready[0]
    const source = m.currentSrc || m.src || ''
    if (source && !source.startsWith('data:') && /default|placeholder|anonymous|generic|fallback|avatar[_-]?blank/i.test(new URL(source,location.href).pathname)) return ''
    if (host.dataset.hatchAvatarDefault === 'true' || layer.dataset.hatchAvatarDefault === 'true') return ''
    const name = host.dataset.hatchAvatarName || host.dataset.hatchStatusSidebarAvatarName ||
      host.dataset.hatchDisplayName || host.getAttribute('aria-label') || host.title ||
      layer.dataset.hatchAvatarName || m.alt || m.getAttribute('aria-label')
    const normalize = s => s.trim().normalize('NFC').toLowerCase()
    if (!name || normalize(name) !== normalize(expected)) return ''
    const w = m.videoWidth ?? m.naturalWidth ?? m.width
    const h = m.videoHeight ?? m.naturalHeight ?? m.height
    const side = Math.min(w,h)
    if (side < 8) return ''
    const frame = document.createElement('canvas')
    frame.width = frame.height = 112
    const ctx = frame.getContext('2d')
    ctx.drawImage(m,(w-side)/2,(h-side)/2,side,side,0,0,112,112)
    let rgba
    try { rgba = ctx.getImageData(0,0,112,112).data }
    catch (error) {
      // Only this verified widget's static image. Rust checks each redirect
      // against the provider allowlist using this account's route, no cookies.
      if (error.name === 'SecurityError' && m.tagName === 'IMG' && source.startsWith('https://') && source.length <= 4096) return source
      return ''
    }
    if (!rgba.some((v,i) => i%4===3 && v>100)) return ''
    const result = frame.toDataURL('image/webp',.89)
    return /^data:image\/(webp|png);base64,/.test(result) && result.length <= 90000 ? result : ''
  } catch { return '' }
}
