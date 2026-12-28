package com.ldjx.accountmanager

import android.annotation.SuppressLint
import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.graphics.Canvas
import android.view.animation.DecelerateInterpolator
import android.graphics.Color
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.Toast
import org.json.JSONObject
import kotlin.math.abs

/** Native directional gestures own the transition. Account data goes only to the
 * offline, network-disabled sheet, never to the provider WebView. */
@SuppressLint("SetJavaScriptEnabled")
internal class SharkyDrawer(
    private val host: FrameLayout,
    private val account: () -> AndroidAccountSessionSpec?,
    private val page: () -> WebView?,
) {
// BEGIN SHARKY MUSE PROBE
private val museSidebarProbe =
    "/* UI only. Evaluated in the current main-frame official page, never during auth. */" +
    "\n((action) => {" +
    "\n  if (self !== top || location.protocol !== \"https:\" ||" +
    "\n      ![\"muse.ai\", \"www.muse.ai\"].includes(location.hostname) ||" +
    "\n      /(?:^|\\/)(?:log-?in|sign-?in|oauth|auth|verify|challenge)(?:\\/|\$)/i.test(location.pathname) ||" +
    "\n      document.querySelector('input[type=\"password\"],[aria-modal=\"true\"]')) return \"blocked\";" +
    "\n  const onScreen = (node) => {" +
    "\n    if (!node || node.closest('[hidden],[inert],[aria-hidden=\"true\"]')) return false;" +
    "\n    const rect = node.getBoundingClientRect();" +
    "\n    if (Math.min(rect.right, innerWidth) - Math.max(rect.left, 0) < 12 ||" +
    "\n        Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0) < 12) return false;" +
    "\n    for (let n = node; n; n = n.parentElement) {" +
    "\n      const style = getComputedStyle(n);" +
    "\n      if (style.display === \"none\" || style.visibility !== \"visible\" ||" +
    "\n          Number(style.opacity) < 0.1) return false;" +
    "\n    }" +
    "\n    return true;" +
    "\n  };" +
    "\n  // Never click a generic “conversation” button (e.g. New conversation)," +
    "\n  // arbitrary icon, or form submit. The native caller only permits one tap." +
    "\n  const labels = new Set([" +
    "\n    \"sidebar\", \"open sidebar\", \"show sidebar\", \"toggle sidebar\", \"conversation list\", \"show conversations\"," +
    "\n    \"chat history\", \"show chat history\", \"侧边栏\", \"打开侧边栏\", \"展开侧边栏\", \"切换侧边栏\", \"对话列表\"," +
    "\n    \"打开对话列表\", \"展开对话列表\", \"会话列表\", \"打开会话列表\", \"展开会话列表\"," +
    "\n  ]);" +
    "\n  const knownControl = new Set([\"open-sidebar-button\", \"sidebar-toggle\"]);" +
    "\n  const controls = Array.from(document.querySelectorAll(\"button[aria-controls],button[aria-label],button[data-testid]\"))" +
    "\n    .filter(button => !button.disabled && button.getAttribute(\"aria-disabled\") !== \"true\" &&" +
    "\n      !(button.type === \"submit\" && button.form) &&" +
    "\n      (labels.has((button.getAttribute(\"aria-label\") || \"\").trim().toLowerCase()) ||" +
    "\n       knownControl.has(button.dataset.testid || \"\")));" +
    "\n  const panels = new Set(document.querySelectorAll(" +
    "\n    '[data-testid=\"conversation-sidebar\"],[data-testid=\"session-sidebar\"],[data-testid=\"chat-sidebar\"]'" +
    "\n  ));" +
    "\n  for (const button of controls) {" +
    "\n    if (button.getAttribute(\"aria-expanded\") === \"false\") continue;" +
    "\n    const id = (button.getAttribute(\"aria-controls\") || \"\").trim();" +
    "\n    const linked = id && !/\\s/.test(id) && document.getElementById(id);" +
    "\n    if (linked && (linked.matches('nav,aside,[role=\"navigation\"],[role=\"complementary\"]') ||" +
    "\n        linked.querySelector('nav,[role=\"navigation\"],[data-session-id],[data-thread-id]'))) panels.add(linked);" +
    "\n  }" +
    "\n  const visible = [...panels].filter(panel => {" +
    "\n    if (!onScreen(panel)) return false;" +
    "\n    const rect = panel.getBoundingClientRect();" +
    "\n    const width = Math.min(rect.right, innerWidth) - Math.max(rect.left, 0);" +
    "\n    if (width < Math.max(72, Math.min(rect.width * 0.8, innerWidth * 0.8))) return false;" +
    "\n    const list = panel.querySelectorAll('a[href],button,[data-session-id],[data-thread-id],[role=\"listitem\"]');" +
    "\n    return [...list].some(row => onScreen(row));" +
    "\n  });" +
    "\n  if (visible.length === 1) return \"visible\";" +
    "\n  if (visible.length > 1) return \"ambiguous\";" +
    "\n  if (action !== \"open\") return \"unavailable\";" +
    "\n  const candidates = controls.filter(button => {" +
    "\n    if (!onScreen(button)) return false;" +
    "\n    const rect = button.getBoundingClientRect();" +
    "\n    const hit = document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);" +
    "\n    return hit && button.contains(hit);" +
    "\n  }).filter(button =>" +
    "\n    button.getAttribute(\"aria-expanded\") !== \"true\" &&" +
    "\n    !/close|collapse|hide|关闭|收起/i.test(button.getAttribute(\"aria-label\") || \"\"));" +
    "\n  if (candidates.length !== 1) return candidates.length ? \"ambiguous\" : \"unavailable\";" +
    "\n  candidates[0].click();" +
    "\n  return \"pending\"; // A click is never success. Native polls actual panel geometry." +
    "\n})(__SHARKY_ACTION__)"
// END SHARKY MUSE PROBE
    private val context = host.context
    val pixelFont = runCatching { Typeface.createFromAsset(context.assets, "zpix.ttf") }.getOrDefault(Typeface.DEFAULT_BOLD)
    private val scale = context.resources.displayMetrics.density
    private fun dp(v: Int) = (v * scale).toInt()
    private val shade = View(context)
    private val tide = SharkyTide(context)
    private var animator: ValueAnimator? = null
    private val sheet: WebView = object : WebView(context) {
        override fun draw(canvas: Canvas) {
            if (tide.contour.isEmpty) { super.draw(canvas); return }
            val saved = canvas.save()
            canvas.clipPath(tide.contour)
            super.draw(canvas)
            canvas.restoreToCount(saved)
        }
    }
    // Same touch-origin veto as WKWebView, verified in the bridge tests.
    private val hitTest = """
if (window !== window.top || document.documentElement.hasAttribute('data-sharky-sidebar-drag') ||
    document.getSelection()?.type === 'Range' ||
    Math.abs((window.visualViewport?.scale ?? 1) - 1) > 0.02) return false;
const px = x * innerWidth, py = y * innerHeight;
let node = document.elementFromPoint(px, py);
if (!node) return false;
while (node.shadowRoot) {
  const inside = node.shadowRoot.elementFromPoint?.(px, py);
  if (!inside || inside === node) break;
  node = inside;
}
const control = 'a,button,input,textarea,select,option,label,summary,iframe,audio,video,' +
  '[contenteditable]:not([contenteditable="false"]),[draggable=true],[role=button],[role=link],' +
  '[role=textbox],[role=searchbox],[role=combobox],[role=spinbutton],[role=checkbox],[role=radio],' +
  '[role=switch],[role=menuitem],[role=tab],[role=slider],[role=tablist],[role=scrollbar],' +
  '[data-carousel],[aria-roledescription=carousel]';
for (; node; node = node.parentElement || node.getRootNode().host) {
  if (node.matches(control) || node.isContentEditable) return false;
  const css = getComputedStyle(node);
  if (node.scrollWidth > node.clientWidth + 2 && /^(auto|scroll|overlay)$/.test(css.overflowX)) return false;
  if (/(?:^|\s)(?:pan-x|pan-left|pan-right)(?:\s|$)/.test(css.touchAction)) return false;
}
return true;
"""
    private var mode = ""
    private var ready = false
    private var loaded = false
    private var disposed = false
    private var body: JSONObject? = null
    private var request = 0L
    private var width = dp(320)
    private var x0 = 0f
    private var y0 = 0f
    private var direction = 1f
    var onDrawerProgress: ((Float) -> Unit)? = null
    private var progress = 0f
        set(value) {
            field = value
            onDrawerProgress?.invoke(if (mode == "accounts") value else 0f)
        }
    private var tracking = false
    private var dragging = false
    private var probing = false
    private var fromOpen = false
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private val sea = Color.parseColor("#081423")
    private val cyan = Color.parseColor("#6fe7ee")
    private val orange = Color.parseColor("#ffb95d")
    private val tile = Color.parseColor("#102b43")

    init {
        shade.setBackgroundColor(Color.argb(158, 0, 0, 0))
        shade.setOnClickListener { close() }
        shade.contentDescription = "关闭抽屉"
        sheet.apply {
            setBackgroundColor(sea)
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.blockNetworkLoads = true
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = false
            isVerticalScrollBarEnabled = false
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String?) {
                    ready = true
                    paint()
                }
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (request.isForMainFrame) act(request.url)
                    return true
                }
            }
        }
        host.addView(shade, FrameLayout.LayoutParams(-1, -1))
        host.addView(sheet, FrameLayout.LayoutParams(width, -1))
        host.addView(tide, FrameLayout.LayoutParams(dp(136), -1, Gravity.LEFT))
        shade.visibility = View.GONE
        sheet.visibility = View.GONE
        host.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
            val w = host.width
            if (w > 0 && w != width) {
                width = w
                position()
                if (!probing && sheet.visibility == View.VISIBLE) update(progress)
            }
            edgeExclusion()
        }
    }

    private fun position() {
        val gravity = if (direction < 0) Gravity.RIGHT else Gravity.LEFT
        sheet.layoutParams = FrameLayout.LayoutParams(width, -1, gravity)
    }

    private fun edgeExclusion() {
        if (Build.VERSION.SDK_INT >= 29) {
            val mid = host.height / 2
            val rects = mutableListOf(Rect(maxOf(0, host.width - dp(20)), maxOf(0, mid - dp(100)), host.width, mid + dp(100)))
            if (account()?.providerId == "muse") rects.add(Rect(0, maxOf(0, mid - dp(100)), dp(20), mid + dp(100)))
            host.systemGestureExclusionRects = rects
        }
    }

    fun pixelButton(button: Button, accent: Boolean = false) {
        button.apply {
            setTextColor(if (accent) sea else cyan)
            typeface = pixelFont
            isAllCaps = false
            minimumWidth = dp(53)
            minWidth = dp(53)
            minimumHeight = dp(44)
            minHeight = dp(44)
            setPadding(dp(8), dp(4), dp(8), dp(4))
            backgroundTintList = null
            background = GradientDrawable().apply {
                cornerRadius = dp(22).toFloat()
                setColor(Color.parseColor("#1A6FE7EE"))
                setStroke(dp(1), Color.parseColor("#526FE7EE"))
            }
            elevation = dp(3).toFloat()
        }
    }

    fun reset() {
        invalidateOfficialNavigation()
        probing = false
        request++
        mode = ""
        body = null
        stopAnimation()
        sheet.visibility = View.GONE
        shade.visibility = View.GONE
        tide.frame(0f, 0, 0)
        tracking = false
        dragging = false
        edgeExclusion()
        if (!loaded) account()?.let {
            loaded = true
            val encoded = android.util.Base64.encodeToString(it.drawerHtml.toByteArray(), android.util.Base64.NO_WRAP)
            sheet.loadData(encoded, "text/html", "base64")
        }
        paint()
    }

    fun dispose() {
        disposed = true
        request++
        probing = false
        stopAnimation()
        host.removeView(tide)
        host.removeView(sheet)
        sheet.destroy()
    }

    fun close(): Boolean {
        if (probing) { reset(); return true }
        if (sheet.visibility != View.VISIBLE) return false
        settle(false)
        return true
    }

    private fun begin(panel: String) {
        mode = panel
        direction = if (panel == "accounts") -1f else 1f
        stopAnimation()
        position()
        shade.visibility = View.VISIBLE
        sheet.visibility = View.VISIBLE
        shade.bringToFront()
        sheet.bringToFront()
        tide.bringToFront()
        update(0f)
        fetch()
    }

    private var quickRequest: Long? = null

    fun showAccounts(previous: Boolean = false) {
        if (mode == "accounts" && close()) return
        if (probing) reset()
        begin("accounts")
        quickRequest = if (previous) request else null
        settle(true)
    }

    private fun fetch() {
        val spec = account() ?: return
        val id = ++request
        body = null
        paint()
        host.postDelayed({
            if (request == id && body == null && !disposed) {
                body = JSONObject().put("error", "未收到应用响应，请重试。若仍失败，请返回消息页重新打开账号。")
                paint()
            }
        }, if (mode == "accounts") 6000L else 20000L)
        AccountSessionCoordinator.requestPanel(spec, mode, id)
    }

    fun receive(panel: String, data: JSONObject) {
        if (disposed || mode != panel || data.optLong("requestId") != request) return
        val quick = quickRequest == request && body == null
        quickRequest = null
        body = data
        paint()
        if (quick && mode == "accounts" && sheet.visibility == View.VISIBLE) {
            val rows = data.optJSONArray("items") ?: return
            val spec = account() ?: return
            for (index in 0 until rows.length()) {
                val row = rows.optJSONObject(index) ?: continue
                if (row.optBoolean("previous") && row.optString("state") == "online") {
                    AccountSessionCoordinator.requestSwitch(spec, row.getString("providerId"), row.getString("id"))
                    close()
                    return
                }
            }
        }
    }

    private fun paint() {
        if (!ready || disposed) return
        val data = body?.let { JSONObject().apply {
            put("dark", it.optBoolean("dark", true))
            put("items", it.optJSONArray("items"))
            put("error", it.optString("error", ""))
        } }
        sheet.evaluateJavascript("window.drawSharkyPanel('$mode',$request,$data)", null)
    }

    private fun act(url: Uri) {
        val parts = url.pathSegments
        if (disposed || sheet.visibility != View.VISIBLE || url.scheme != "sharky-local" || url.host != "drawer" ||
            parts.size != 2 || parts[0].toLongOrNull() != request) return
        when (val action = parts[1]) {
            "close" -> close()
            "refresh" -> fetch()
            else -> {
                val row = body?.optJSONArray("items")?.optJSONObject(action.toIntOrNull() ?: return) ?: return
                val spec = account() ?: return
                if (mode == "accounts") {
                    AccountSessionCoordinator.requestSwitch(spec, row.getString("providerId"), row.getString("id"))
                } else if (mode == "sessions" && spec.providerId == "muse") {
                    val web = page() ?: return
                    val link = row.optString("link").takeIf {
                        val uri = Uri.parse(it)
                        uri.scheme == "https" && uri.host in setOf("muse.ai", "www.muse.ai")
                    }
                    if (link != null) web.loadUrl(link)
                    else jump(web, body?.optString("jump")?.replace("__SHARKY_SESSION__", row.toString()) ?: return, 16)
                }
                close()
            }
        }
    }

    private fun jump(web: WebView, script: String, retries: Int) {
        if (disposed || page() !== web) return
        web.evaluateJavascript(script) { result ->
            if (!disposed && page() === web && result != "true") {
                if (result == "\"pending\"" && retries > 0) {
                    host.postDelayed({ jump(web, script, retries - 1) }, 100L)
                } else Toast.makeText(context, "未找到对应会话，请刷新列表或从 Muse 菜单中选择。", Toast.LENGTH_LONG).show()
            }
        }
    }

    private var officialPage: java.lang.ref.WeakReference<android.webkit.WebView>? = null
    private var officialUrl: String? = null
    private var officialDocumentNonce: String? = null
    private var preparedOfficialPage: java.lang.ref.WeakReference<android.webkit.WebView>? = null
    private var preparedOfficialNonce: String? = null
    private var officialDocumentRevision = 0L

    fun prepareOfficialDocument(web: android.webkit.WebView) {
        if (disposed || account()?.providerId != "muse" || page() !== web) return
        val uri = android.net.Uri.parse(web.url ?: return)
        if (uri.scheme != "https" || (uri.host != "muse.ai" && uri.host != "www.muse.ai")) return
        val revision = officialDocumentRevision
        web.evaluateJavascript("window.__sharkySidebarDocumentNonce || null") { raw ->
            if (!disposed && officialDocumentRevision == revision && page() === web) {
                // evaluateJavascript JSON-quotes a JavaScript string. Accept
                // only the fixed hex document identifier, never arbitrary JS.
                val nonce = raw?.takeIf { it.length == 34 && it.first() == '"' && it.last() == '"' }
                    ?.substring(1, 33)?.takeIf { v -> v.all { it in '0'..'9' || it in 'a'..'f' } }
                if (nonce != null) {
                    preparedOfficialPage = java.lang.ref.WeakReference(web)
                    preparedOfficialNonce = nonce
                }
            }
        }
    }

    private fun drive(action: String, done: ((Int) -> Unit)? = null) {
        val web = officialPage?.get()
        val url = officialUrl
        val nonce = officialDocumentNonce
        if (web == null || url == null || nonce == null || page() !== web || web.url != url) {
            done?.invoke(-1)
            return
        }
        // An already queued evaluateJavascript can hit a refreshed document.
        // The receiver rejects the captured old nonce before dispatching.
        val script = "window.__sharkySidebar ? window.__sharkySidebar('$action',$progress,'$nonce') : -4"
        web.evaluateJavascript(script) { result ->
            if (!disposed && page() === web && officialPage?.get() === web &&
                officialUrl == url && officialDocumentNonce == nonce && web.url == url) done?.invoke(result?.toIntOrNull() ?: -1)
            else done?.invoke(-1)
        }
    }

    fun showOfficialUnavailable() {
        Toast.makeText(context, AccountSessionLanguage.text(
            "Muse 官方对话侧栏未打开，请使用网页菜单。未显示备用列表。",
            "Muse chat sidebar did not open. Use the page's menu; no substitute was opened."
        ), Toast.LENGTH_LONG).show()
    }

    private fun finishOfficial(id: Long, opened: Boolean, report: Boolean = true) {
        if (!probing || request != id) return
        if (!opened) drive("cancel")
        officialPage = null
        officialUrl = null
        officialDocumentNonce = null
        probing = false
        mode = ""
        progress = 0f
        if (!opened && report) showOfficialUnavailable()
    }

    private fun verifyOfficial(id: Long, remaining: Int) {
        if (!probing || request != id) return
        drive("visible") { status ->
            if (probing && request == id) {
                when {
                    status == 1 -> finishOfficial(id, true)
                    status < 0 -> finishOfficial(id, false)
                    remaining > 0 -> host.postDelayed({ verifyOfficial(id, remaining - 1) }, 100L)
                    else -> finishOfficial(id, false)
                }
            }
        }
    }

    private fun openOfficial(id: Long, action: String, remaining: Int) {
        if (!probing || request != id) return
        drive(action) { status ->
            if (probing && request == id) {
                when {
                    status == 1 || status == 2 -> verifyOfficial(id, 42)
                    status == 0 && remaining > 0 -> {
                        host.postDelayed({ openOfficial(id, "open", remaining - 1) }, 100L)
                    }
                    else -> finishOfficial(id, false)
                }
            }
        }
    }

    private fun startOfficial(): Long? {
        if (probing || disposed || sheet.visibility == View.VISIBLE ||
            account()?.providerId != "muse") return null
        val web = page() ?: return null
        val url = web.url ?: return null
        val uri = android.net.Uri.parse(url)
        if (uri.scheme != "https" || (uri.host != "muse.ai" && uri.host != "www.muse.ai")) return null
        val nonce = preparedOfficialNonce ?: return null
        if (preparedOfficialPage?.get() !== web) return null
        officialPage = java.lang.ref.WeakReference(web)
        officialUrl = url
        officialDocumentNonce = nonce
        request++
        probing = true
        mode = "officialMuse"
        progress = 0f
        return request
    }

    fun invalidateOfficialNavigation() {
        officialDocumentRevision++
        gestureId++
        tracking = false
        if (dragging && !probing && sheet.visibility == View.VISIBLE) settle(fromOpen)
        dragging = false
        preparedOfficialPage = null
        preparedOfficialNonce = null
        if (!probing || mode != "officialMuse") return
        finishOfficial(request, false, report = false)
    }

    fun openOfficialFromMessages(): Boolean {
        val id = startOfficial() ?: return false
        openOfficial(id, "request", 20)
        host.postDelayed({ finishOfficial(id, false) }, 7000L)
        return true
    }

    private fun update(value: Float) {
        progress = value.coerceIn(0f, 1f)
        if (probing) drive("move")
        else {
            sheet.translationX = direction * (progress - 1f) * width
            shade.alpha = progress
            tide.frame(progress, width, host.height)
            sheet.invalidate()
        }
    }

    private fun stopAnimation() {
        animator?.removeAllListeners()
        animator?.cancel()
        animator = null
    }

    private fun settle(open: Boolean) {
        if (!open) quickRequest = null
        val end = if (open) 1f else 0f
        if (probing) {
            progress = end
            val id = request
            if (open) {
                openOfficial(id, "finish", 20)
                host.postDelayed({ finishOfficial(id, false) }, 7000L)
            } else finishOfficial(id, false, report = false)
            return
        }
        val id = request
        stopAnimation()
        animator = ValueAnimator.ofFloat(progress, end).apply {
            duration = (120 + 150 * abs(end-progress)).toLong()
            interpolator = DecelerateInterpolator(1.5f)
            addUpdateListener { update(it.animatedValue as Float) }
            addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: Animator) {
                    animator = null
                    if (!open && request == id && !disposed) reset()
                }
            })
        }
        animator?.start()
    }

    // Resolve direction after movement. This keeps full-screen rightward drags
    // reserved for Muse while a leftward drag may start anywhere on the page.
    private var gestureId = 0L
    private var allowed = false
    private var startX = 0f
    private var travel = 1f
    private var initialProgress = 0f

    private fun checkTarget(web: WebView, x: Float, y: Float, id: Long) {
        val revision = officialDocumentRevision
        val url = web.url
        web.evaluateJavascript("((x,y)=>{ $hitTest })($x,$y)") { result ->
            if (id == gestureId && tracking && !disposed && officialDocumentRevision == revision &&
                web.url == url && (if (fromOpen) sheet else page()) === web) {
                allowed = result == "true"
                if (!allowed) tracking = false
            }
        }
    }

    fun touch(event: MotionEvent, cancelChild: () -> Unit): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                gestureId++
                dragging = false
                tracking = false
                allowed = false
                if (disposed || probing || host.width <= 0 || host.height <= 0) return false
                fromOpen = sheet.visibility == View.VISIBLE
                val web = if (fromOpen) sheet else page() ?: return false
                val location = IntArray(2)
                web.getLocationOnScreen(location)
                x0 = event.rawX
                y0 = event.rawY
                startX = x0 - location[0]
                val y = y0 - location[1]
                if (startX < 0f || startX >= web.width || y < 0f || y >= web.height) return false
                tracking = true
                checkTarget(web, startX / web.width, y / web.height, gestureId)
            }
            MotionEvent.ACTION_MOVE -> if (tracking) {
                val dx = event.rawX - x0
                val dy = event.rawY - y0
                if (!dragging) {
                    if (abs(dy) > slop && abs(dy) * .70f > abs(dx)) tracking = false
                    if (!tracking || !allowed || abs(dx) <= maxOf(slop.toFloat(), abs(dy) * .70f)) return false
                    val official = !fromOpen && dx > 0f
                    if (official && (account()?.providerId != "muse" || startOfficial() == null)) {
                        tracking = false
                        return false
                    }
                    if (fromOpen && dx < 0f) { tracking = false; return false }
                    cancelChild()
                    dragging = true
                    stopAnimation()
                    initialProgress = if (fromOpen) progress else 0f
                    if (official) {
                        direction = 1f
                        travel = minOf(dp(380).toFloat(), host.width * .86f)
                        drive("start")
                    } else {
                        direction = -1f
                        travel = if (fromOpen) width.toFloat() else host.width.toFloat()
                        if (!fromOpen) begin("accounts")
                    }
                }
                update(initialProgress + direction * dx / travel)
                return true
            }
            MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_UP -> {
                tracking = false
                if (dragging) {
                    dragging = false
                    val dx = direction * (event.rawX - x0)
                    val accepted = when {
                        event.actionMasked != MotionEvent.ACTION_UP -> fromOpen
                        probing -> dx >= maxOf(dp(36).toFloat(), minOf(dp(68).toFloat(), travel * .21f))
                        fromOpen -> initialProgress + dx / travel > .5f
                        else -> dx >= minOf(dp(76).toFloat(), host.width * .19f, maxOf(dp(24).toFloat(), startX * .45f))
                    }
                    settle(accepted)
                    return true
                }
            }
        }
        return false
    }
}
