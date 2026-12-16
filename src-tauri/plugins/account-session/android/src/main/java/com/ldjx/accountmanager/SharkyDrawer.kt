package com.ldjx.accountmanager

import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.util.Base64
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.*
import org.json.JSONObject
import kotlin.math.abs

internal class SharkyDrawer(
    private val host: FrameLayout,
    private val account: () -> AndroidAccountSessionSpec?,
    private val navigate: (String?, String) -> Unit,
) {
    private val context = host.context
    val pixelFont = runCatching { Typeface.createFromAsset(context.assets, "zpix.ttf") }.getOrDefault(Typeface.DEFAULT_BOLD)
    private val scale = context.resources.displayMetrics.density
    private fun dp(v: Int) = (v * scale).toInt()
    private val shade = View(context)
    private val sheet = LinearLayout(context)
    private val title = TextView(context)
    private val notice = TextView(context)
    private val rows = LinearLayout(context)
    private val scroll = ScrollView(context)
    private var mode = ""
    private var request = 0L
    private var width = dp(320)
    private var x0 = 0f
    private var y0 = 0f
    private var tracking = false
    private var dragging = false
    private var fromOpen = false
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private val sea = Color.parseColor("#081423")
    private val cyan = Color.parseColor("#6fe7ee")
    private val orange = Color.parseColor("#ffb95d")
    private val tile = Color.parseColor("#102b43")

    init {
        shade.setBackgroundColor(Color.argb(155, 0, 0, 0))
        shade.setOnClickListener { close() }
        shade.contentDescription = "关闭抽屉"
        sheet.orientation = LinearLayout.VERTICAL
        sheet.background = GradientDrawable().apply { setColor(sea); setStroke(dp(1), cyan) }
        sheet.isClickable = true
        sheet.setPadding(dp(10), dp(12), dp(10), dp(8))
        val bar = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL }
        title.setTextColor(cyan)
        title.textSize = 18f
        title.typeface = pixelFont
        bar.addView(title, LinearLayout.LayoutParams(0, -2, 1f))
        bar.addView(Button(context).apply {
            text = "刷新"
            pixelButton(this)
            setOnClickListener { fetch() }
        })
        bar.addView(Button(context).apply {
            text = "关闭"
            pixelButton(this)
            setOnClickListener { close() }
        }, LinearLayout.LayoutParams(-2, -2).apply { leftMargin = dp(8) })
        sheet.addView(bar)
        notice.setTextColor(orange)
        notice.setPadding(dp(4), dp(8), dp(4), dp(6))
        sheet.addView(notice)
        rows.orientation = LinearLayout.VERTICAL
        scroll.addView(rows)
        sheet.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        host.addView(shade, FrameLayout.LayoutParams(-1, -1))
        host.addView(sheet, FrameLayout.LayoutParams(width, -1))
        shade.visibility = View.GONE
        sheet.visibility = View.GONE
        host.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
            val newWidth = minOf(dp(380), (host.width * 0.86f).toInt())
            if (newWidth > 0 && width != newWidth) {
                width = newWidth
                sheet.layoutParams = FrameLayout.LayoutParams(width, -1)
            }
            edgeExclusion()
        }
    }

    private fun edgeExclusion() {
        if (Build.VERSION.SDK_INT >= 29) {
            val mid = host.height / 2
            host.systemGestureExclusionRects = if (account()?.providerId == "muse")
                listOf(Rect(0, maxOf(0, mid - dp(100)), dp(20), mid + dp(100))) else emptyList()
        }
    }

    fun pixelButton(button: Button, accent: Boolean = false) {
        button.apply {
            setTextColor(if (accent) sea else cyan)
            typeface = pixelFont
            isAllCaps = false
            minimumWidth = dp(53)
            minWidth = dp(53)
            minimumHeight = dp(38)
            minHeight = dp(38)
            setPadding(dp(8), dp(4), dp(8), dp(4))
            backgroundTintList = null
            background = GradientDrawable().apply {
                setColor(if (accent) orange else tile)
                setStroke(dp(1), if (accent) Color.parseColor("#c8641e") else cyan)
            }
            elevation = dp(3).toFloat()
        }
    }

    fun reset() {
        request++
        mode = ""
        rows.removeAllViews()
        sheet.animate().cancel()
        shade.animate().cancel()
        sheet.visibility = View.GONE
        shade.visibility = View.GONE
        tracking = false
        dragging = false
        edgeExclusion()
    }

    fun close(): Boolean {
        if (sheet.visibility != View.VISIBLE) return false
        settle(false)
        return true
    }

    private fun begin(panel: String) {
        mode = panel
        title.text = if (panel == "accounts") "切号" else "对话"
        shade.visibility = View.VISIBLE
        sheet.visibility = View.VISIBLE
        shade.bringToFront()
        sheet.bringToFront()
        sheet.translationX = -width.toFloat()
        shade.alpha = 0f
        fetch()
    }

    fun showAccounts() {
        begin("accounts")
        settle(true)
    }

    private fun fetch() {
        val spec = account() ?: return
        request++
        notice.text = "正在读取…"
        rows.removeAllViews()
        AccountSessionCoordinator.requestPanel(spec, mode, request)
    }

    private fun settle(open: Boolean) {
        shade.animate().alpha(if (open) 1f else 0f).setDuration(180).start()
        sheet.animate().translationX(if (open) 0f else -width.toFloat()).setDuration(180).withEndAction {
            if (!open) reset()
        }.start()
    }

    // The activity forwards an ACTION_CANCEL to WebView once a horizontal
    // edge pan wins. Touch sequences starting in content are never stolen.
    fun touch(event: MotionEvent, cancelChild: () -> Unit): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                fromOpen = sheet.visibility == View.VISIBLE
                x0 = event.rawX
                y0 = event.rawY
                val location = IntArray(2)
                host.getLocationOnScreen(location)
                tracking = y0 >= location[1] && (fromOpen || (account()?.providerId == "muse" &&
                    x0 - location[0] in 0f..dp(20).toFloat()))
                dragging = false
            }
            MotionEvent.ACTION_MOVE -> if (tracking) {
                val dx = event.rawX - x0
                val dy = event.rawY - y0
                if (!dragging && abs(dy) > slop && abs(dy) >= abs(dx)) tracking = false
                if (!dragging && tracking && (if (fromOpen) -dx else dx) > slop) {
                    cancelChild()
                    dragging = true
                    if (!fromOpen) begin("sessions")
                    sheet.animate().cancel()
                    shade.animate().cancel()
                }
                if (dragging) {
                    val p = ((if (fromOpen) 1f else 0f) + dx / width).coerceIn(0f, 1f)
                    sheet.translationX = (p - 1f) * width
                    shade.alpha = p
                    return true
                }
            }
            MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_UP -> {
                tracking = false
                if (dragging) {
                    dragging = false
                    val speed = (event.rawX - x0) / maxOf(1L, event.eventTime - event.downTime).toFloat() / scale
                    settle(if (event.actionMasked == MotionEvent.ACTION_CANCEL) fromOpen
                        else speed > 0.45f || (speed > -0.45f && shade.alpha >= 0.45f))
                    return true
                }
            }
        }
        return false
    }

    fun receive(panel: String, body: JSONObject) {
        if (mode != panel || body.optLong("requestId") != request) return
        val items = body.optJSONArray("items")
        rows.removeAllViews()
        scroll.scrollTo(0, 0)
        notice.text = body.optString("error", if (items == null || items.length() == 0) "暂无可选项" else "")
        if (items == null) return
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            val label = item.optString("title")
            val row = LinearLayout(context).apply {
                gravity = Gravity.CENTER_VERTICAL
                setBackgroundColor(tile)
                setPadding(dp(10), dp(10), dp(10), dp(10))
            }
            if (mode == "accounts") {
                val raw = item.optString("avatar")
                val bitmap = if (raw.startsWith("data:image/") && raw.length < 480000) runCatching {
                    val bytes = Base64.decode(raw.substringAfter(','), Base64.DEFAULT)
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                }.getOrNull() else null
                val photo = if (bitmap != null) ImageView(context).apply { setImageBitmap(bitmap) }
                    else TextView(context).apply { text = label.take(1); gravity = Gravity.CENTER; setTextColor(cyan) }
                row.addView(photo, LinearLayout.LayoutParams(dp(36), dp(36)).apply { rightMargin = dp(8) })
            }
            val textColumn = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
            textColumn.addView(TextView(context).apply {
                text = label; maxLines = 2; textSize = 15f; setTextColor(Color.WHITE)
            })
            textColumn.addView(TextView(context).apply {
                text = (if (item.optBoolean("pinned")) "置顶 · " else "") + item.optString("detail")
                textSize = 12f
                setTextColor(cyan)
            })
            row.addView(textColumn, LinearLayout.LayoutParams(0, -2, 1f))
            if (item.optBoolean("unread")) row.addView(View(context).apply {
                setBackgroundColor(orange)
                contentDescription = "未读"
            }, LinearLayout.LayoutParams(dp(9), dp(9)))
            row.setOnClickListener {
                val spec = account() ?: return@setOnClickListener
                if (mode == "accounts") {
                    AccountSessionCoordinator.requestSwitch(spec, item.getString("providerId"), item.getString("id"))
                } else if (spec.providerId == "muse") {
                    val link = item.optString("link").takeIf {
                        val uri = Uri.parse(it)
                        uri.scheme == "https" && uri.host in setOf("muse.ai", "www.muse.ai")
                    }
                    navigate(link, body.optString("jump").replace("__SHARKY_SESSION__", item.toString()))
                }
                close()
            }
            rows.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(3) })
        }
    }
}
