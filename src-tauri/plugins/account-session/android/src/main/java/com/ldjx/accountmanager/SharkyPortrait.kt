package com.ldjx.accountmanager

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONTokener

/** All calls run on the UI thread. A lookup never displaces the foreground
 * account, never changes the process proxy and never attaches a JS bridge. */
internal class SharkyPortrait private constructor(
    private val args: PortraitArgs,
    private val done: (String) -> Unit,
) : WebViewClient() {
    private val handler = Handler(Looper.getMainLooper())
    private var page: WebView? = null
    private var owned = false
    private val origin = Uri.parse(args.entryUrl).host.orEmpty()

    companion object {
        private var active: SharkyPortrait? = null
        fun cancel(uuid: String? = null) {
            active?.takeIf { uuid == null || it.args.uuid == uuid }?.finish("")
        }
        fun read(context: Context, args: PortraitArgs, done: (String) -> Unit) {
            cancel()
            val job = SharkyPortrait(args, done)
            active = job
            runCatching { job.start(context.applicationContext) }.onFailure { job.finish("") }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun start(context: Context) {
        check(args.entryUrl in listOf("https://muse.ai/", "https://app.hark.com/"))
        check(WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE))
        check(args.uuid in ProfileStore.getInstance().allProfileNames)
        val front = AccountSessionCoordinator.currentActiveSpec()
        val existing = front?.takeIf { it.uuid == args.uuid }?.let {
            AccountSessionCoordinator.currentActivityIfMatching(it.switchSeq)?.pageForPortrait(it)
        } ?: RecentAccountPages.forPortrait(args.uuid)
        handler.postDelayed({ finish("") }, 12_000)
        if (existing != null) {
            check(WebViewCompat.getProfile(existing).name == args.uuid)
            page = existing
            sample()
            return
        }
        // Cold fallback is allowed only with a matching network route.
        // No global override is ever installed here.
        check(args.proxyUrl.isNullOrBlank() && front?.proxyUrl.isNullOrBlank() && AccountWebActivity.directPortraitAllowed())
        val wv = WebView(context)
        owned = true
        page = wv
        WebViewCompat.setProfile(wv, args.uuid)
        check(WebViewCompat.getProfile(wv).name == args.uuid)
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = true
            javaScriptCanOpenWindowsAutomatically = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        args.timezoneInitScript?.takeIf { it.isNotBlank() }?.let { tz ->
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                WebViewCompat.addDocumentStartJavaScript(wv, tz, setOf("*"))
            }
        }
        wv.webViewClient = this
        val factor = context.resources.displayMetrics.density
        wv.layout(0, 0, (390 * factor).toInt(), (780 * factor).toInt())
        wv.loadUrl(args.entryUrl)
        sample()
    }

    private fun allowed(uri: Uri) = uri.scheme == "https" && uri.userInfo == null &&
        (uri.port == -1 || uri.port == 443) &&
        (uri.host == origin || uri.host?.endsWith(".$origin") == true)

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
        request.isForMainFrame && !allowed(request.url)

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        finish("")
        return true
    }

    private fun sample() {
        val wv = page ?: return
        if (active !== this) return
        runCatching {
            if (!allowed(Uri.parse(wv.url.orEmpty()))) {
                handler.postDelayed({ sample() }, 650)
                return
            }
            check(WebViewCompat.getProfile(wv).name == args.uuid)
            val scope = wv.url
            wv.evaluateJavascript(args.script) { value ->
                if (active !== this) return@evaluateJavascript
                if (wv.url != scope) { finish(""); return@evaluateJavascript }
                val data = runCatching { JSONTokener(value).nextValue() as? String }.getOrNull()
                if (data != null && data.length in 1..479_999) finish(data)
                else handler.postDelayed({ sample() }, 650)
            }
        }.onFailure { finish("") }
    }

    private fun finish(data: String) {
        if (active !== this) return
        active = null
        handler.removeCallbacksAndMessages(null)
        if (owned) page?.let { wv ->
            runCatching { wv.settings.blockNetworkLoads = true; wv.stopLoading() }
            runCatching { wv.destroy() }
        }
        page = null
        done(data)
    }
}
