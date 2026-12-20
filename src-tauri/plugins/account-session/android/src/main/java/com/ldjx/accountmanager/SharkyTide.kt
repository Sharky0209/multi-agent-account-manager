package com.ldjx.accountmanager

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.os.Build
import android.view.View
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.sin

/** Scrubbable, bounded particle strip. Draws only while the account sheet moves. */
internal class SharkyTide(context: Context) : View(context) {
    private val cell = 5f * resources.displayMetrics.density
    private val brush = Paint()
    private val palette = intArrayOf(0xff0b334a.toInt(), 0xff106684.toInt(), 0xff32c9df.toInt(),
        0xff8ff2e5.toInt(), 0xffffb85d.toInt())
    private val margin = cell * 16
    private var phase = 0
    private var steps = FloatArray(0)
    val contour = Path()

    init {
        visibility = GONE
        isClickable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun frame(progress: Float, w: Int, h: Int) {
        contour.rewind()
        if (progress <= 0f || progress >= 1f || w < 1 || h < 1 ||
            (Build.VERSION.SDK_INT >= 26 && !ValueAnimator.areAnimatorsEnabled())) {
            visibility = GONE
            return
        }
        visibility = VISIBLE
        translationX = (1f - progress) * w - margin
        phase = (progress * w / cell).toInt()
        alpha = minOf(1f, progress * 10f, (1f - progress) * 9f)
        val rows = ceil(h / cell).toInt()
        if (steps.size != rows) steps = FloatArray(rows)
        contour.moveTo(w.toFloat(), 0f)
        for (i in steps.indices) {
            val crest = 2.5f + 1.35f * sin(i * 0.14f + progress * 8f)
            val noise = ((i * 41 + i * i % 37 + phase / 3) % 7) * .5f
            steps[i] = floor((crest + noise) * alpha) * cell
            if (i > 0) contour.lineTo(steps[i - 1], i * cell)
            contour.lineTo(steps[i], i * cell)
        }
        contour.lineTo(steps.last(), h.toFloat())
        contour.lineTo(w.toFloat(), h.toFloat())
        contour.close()
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        fun pixel(x: Float, y: Float, size: Float, index: Int, opacity: Int) {
            brush.color = palette[index]
            brush.alpha = opacity
            canvas.drawRect(x, y, x + size, y + size, brush)
        }
        for ((i, dx) in steps.withIndex()) {
            val seed = i * 127 + i * i % 53
            val x = margin + dx
            val y = i * cell
            pixel(x, y, cell, 0, 235)
            pixel(x - cell, y, cell, if ((seed + phase / 2) % 6 == 0) 2 else 1, 224)
            if (seed % 3 != 0) pixel(x - cell*2, y, cell, 1, 140)
            if (seed % 5 == 1) pixel(x, y, cell*.6f, 3, 225)
            // Match the iOS trailing flecks using only swipe progress.
            if (seed % 3 == 1) {
                val lag = (seed + phase / 2) % 7
                val end = minOf(x + (lag + 1) * cell, width - cell)
                pixel(end, y, cell * (if (lag < 3) .6f else .4f),
                    if (seed % 11 == 0) 4 else 2, (8 - lag) * 255 / 20)
            }
            if (seed % 2 == 0) {
                val age = (seed + phase) % 17
                val tint = if (seed % 17 == 0) 4 else if (seed % 3 == 1) 3 else 2
                val px = x - cell * (age + 2)
                val lift = age * (16 - age) * (2 + i % 3) / 45
                val py = y - cell * lift
                val opacity = (17 - age) * 14
                pixel(px, py, cell * (if (age > 9) .4f else .8f), tint, opacity)
                if (seed % 29 == 0 && age < 10) {
                    val arm = cell * .6f
                    pixel(px - arm, py, arm, tint, opacity)
                    pixel(px + cell * .8f, py, arm, tint, opacity)
                    pixel(px, py - arm, arm, tint, opacity)
                    pixel(px, py + cell * .8f, arm, tint, opacity)
                }
            }
        }

        // Same two progress-driven fish as iOS. No extra views or timers.
        if (height < cell * 36) return
        val unit = cell / 5f
        fun fry(x: Float, y: Float, size: Float, beat: Int, opacity: Int) {
            fun tile(u: Int, v: Int, index: Int) {
                pixel(x + u * size, y + v * size, size, index, opacity)
            }
            for (u in 1..5) {
                tile(u, 1, if (u < 4) 3 else 2)
                tile(u, 2, if (u == 2) 0 else 2)
                tile(u, 3, 1)
            }
            tile(0, 2, 3)
            tile(3, 0, 2)
            tile(4, 0, 2)
            tile(6, 2, 2)
            val flick = (phase / 4 + beat) % 2
            tile(7, 1 + flick, 2)
            if (flick == 0) tile(7, 3, 2)
            tile(8, flick, 3)
            tile(8, 4 - flick, 1)
        }
        val depth = floor(height * .68f)
        val bob = kotlin.math.round(sin(phase * .18f) * 3f) * unit
        fry(18 * unit, depth + bob, 3 * unit, 0, 224)
        fry(52 * unit, depth - 12 * unit - bob, 2 * unit, 1, 173)
    }
}
