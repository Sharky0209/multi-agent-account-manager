package com.ldjx.accountmanager

import android.content.Context
import android.content.MutableContextWrapper
import android.net.Uri
import android.os.Build
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat

/** Main-thread cache. Capacity, recency and pinned exceptions are owned by Rust.
 * WebView's proxy override is process-wide, so no parked page can use the
 * network while another account's proxy is active. */
internal object RecentAccountPages {
    private data class Entry(val view: WebView, val spec: AndroidAccountSessionSpec, var loading: Boolean)
    private val pages = mutableMapOf<String, Entry>()
    private var revision = 0L
    private var keep = emptySet<String>()

    fun update(version: Long, keys: Collection<String>) {
        if (version < revision) return
        revision = version
        keep = keys.toSet()
        pages.keys.filterNot { it in keep }.forEach { discardProfile(it, false) }
    }

    private val parkedClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val entry = pages.values.firstOrNull { it.view === view } ?: return true
            return !entry.loading || !AccountSessionCoordinator.hostMatchesAllowed(request.url, entry.spec.allowedHosts)
        }

        override fun onPageFinished(view: WebView, url: String?) {
            val entry = pages.values.firstOrNull { it.view === view } ?: return
            if (entry.loading) {
                entry.loading = false
                suspendPage(view)
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            val key = pages.entries.firstOrNull { it.value.view === view }?.key
            if (key != null) discardProfile(key)
            return true
        }
    }

    private fun suspendPage(view: WebView) {
        view.settings.blockNetworkLoads = true
        view.setNetworkAvailable(false)
        view.onPause()
    }

    fun prewarm(context: Context, spec: AndroidAccountSessionSpec) {
        if (spec.uuid !in keep || pages.containsKey(spec.uuid) ||
            AccountSessionCoordinator.currentActiveSpec()?.uuid == spec.uuid) return
        // A speculative load must never change the foreground proxy, or load
        // through a route belonging to another account.
        if (!spec.proxyUrl.isNullOrBlank() || !AccountSessionCoordinator.currentActiveSpec()?.proxyUrl.isNullOrBlank()) {
            AccountSessionCoordinator.emitReleased(spec.uuid, revision)
            return
        }
        val view = WebView(MutableContextWrapper(context.applicationContext))
        try {
            WebViewCompat.setProfile(view, spec.uuid)
            check(WebViewCompat.getProfile(view).name == spec.uuid)
            AccountWebActivity.applyInitialSettings(view, spec, true, false)
            view.webViewClient = parkedClient
            pages[spec.uuid] = Entry(view, spec, true)
            view.loadUrl(spec.entryUrl)
        } catch (failure: Throwable) {
            pages.remove(spec.uuid)
            view.destroy()
            throw failure
        }
    }

    fun forPortrait(uuid: String): WebView? = pages[uuid]?.view

    fun beforeRouteChange() {
        SharkyPortrait.cancel()
        pages.values.filter { it.loading }.forEach {
            suspendPage(it.view)
        }
    }

    fun take(spec: AndroidAccountSessionSpec): WebView? {
        val (view, previous, loading) = pages.remove(spec.uuid) ?: return null
        val safeLocation = view.url?.let { AccountSessionCoordinator.hostMatchesAllowed(Uri.parse(it), spec.allowedHosts) } ?: loading
        if (spec.isColdStart || !safeLocation || previous.providerId != spec.providerId ||
            previous.proxyUrl != spec.proxyUrl || previous.timezone != spec.timezone ||
            previous.timezoneInitScript != spec.timezoneInitScript || previous.allowedHosts != spec.allowedHosts ||
            previous.desktopBridgeScript != spec.desktopBridgeScript ||
            !runCatching { WebViewCompat.getProfile(view).name == spec.uuid }.getOrDefault(false)) {
            view.destroy()
            return null
        }
        return view
    }

    fun park(view: WebView, spec: AndroidAccountSessionSpec) {
        if (spec.uuid !in keep || !AccountSessionCoordinator.hostMatchesAllowed(view.url?.let(Uri::parse), spec.allowedHosts)) {
            view.destroy()
            if (spec.uuid in keep) AccountSessionCoordinator.emitReleased(spec.uuid, revision)
            return
        }
        view.webViewClient = parkedClient
        suspendPage(view)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_BOUND, false)
        }
        val context = view.context as MutableContextWrapper
        context.baseContext = context.applicationContext
        pages.remove(spec.uuid)?.view?.destroy()
        pages[spec.uuid] = Entry(view, spec, false)
    }

    fun discardProfile(uuid: String, notify: Boolean = true) {
        val entry = pages.remove(uuid) ?: return
        entry.view.destroy()
        if (notify) AccountSessionCoordinator.emitReleased(uuid, revision)
    }

    fun discardAll() = pages.keys.toList().forEach { discardProfile(it) }
}
