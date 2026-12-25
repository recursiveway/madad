package com.madad.app

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams

/**
 * A pulsing ring around the one thing to press. It only draws. Touches go straight through it to
 * the app below, so the person presses the real button.
 */
class Ring(context: Context) {
    private val windows = context.getSystemService(WindowManager::class.java)
    private val density = context.resources.displayMetrics.density
    private val view = RingView(context).apply { visibility = View.GONE }

    // The window covers the whole display, so that positions on it are positions on the screen.
    private val place = LayoutParams(
        LayoutParams.MATCH_PARENT,
        LayoutParams.MATCH_PARENT,
        LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        LayoutParams.FLAG_NOT_TOUCHABLE or LayoutParams.FLAG_NOT_FOCUSABLE or
            LayoutParams.FLAG_LAYOUT_IN_SCREEN or LayoutParams.FLAG_LAYOUT_NO_LIMITS,
        PixelFormat.TRANSLUCENT,
    ).apply {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            layoutInDisplayCutoutMode = LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            fitInsetsTypes = 0
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            layoutInDisplayCutoutMode = LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
    }

    private val pulse = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 700
        repeatCount = ValueAnimator.INFINITE
        repeatMode = ValueAnimator.REVERSE
        addUpdateListener { view.invalidate() }
    }

    /** Call it before the help button is attached. The later window is on top, and that must be the button. */
    fun attach() = windows.addView(view, place)

    fun detach() {
        pulse.cancel()
        if (view.isAttachedToWindow) windows.removeView(view)
    }

    fun show(box: Rect) {
        if (view.visibility == View.VISIBLE && box == view.box) return
        view.box = Rect(box)
        view.visibility = View.VISIBLE
        view.invalidate()
        if (!pulse.isStarted) pulse.start()
    }

    /** Returns true if the ring was on screen. */
    fun hide(): Boolean {
        if (view.visibility == View.GONE) return false
        pulse.cancel()
        view.visibility = View.GONE
        return true
    }

    private inner class RingView(context: Context) : View(context) {
        var box = Rect()
        private val shape = RectF()
        private val origin = IntArray(2)

        // Two colours, so that the ring stands out on light apps and on dark video calls.
        private val outside = line(Color.WHITE, 12f)
        private val inside = line(Color.rgb(0xF5, 0x7C, 0x00), 7f)

        private fun line(color: Int, dp: Float) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            this.color = color
            strokeWidth = dp * density
        }

        override fun onDraw(canvas: Canvas) {
            getLocationOnScreen(origin)
            shape.set(box)
            shape.offset(-origin[0].toFloat(), -origin[1].toFloat())
            val grow = (4 + 6 * pulse.animatedValue as Float) * density
            shape.inset(-grow, -grow)
            // Keep all of the ring visible around things at the edge of the screen.
            val edge = outside.strokeWidth / 2
            shape.intersect(edge, edge, width - edge, height - edge)

            val corner = minOf(shape.width(), shape.height(), 64 * density) / 2
            canvas.drawRoundRect(shape, corner, corner, outside)
            canvas.drawRoundRect(shape, corner, corner, inside)
        }
    }
}
