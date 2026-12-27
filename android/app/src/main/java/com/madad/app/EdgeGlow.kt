package com.madad.app

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.SweepGradient
import android.os.Build
import android.view.RoundedCorner
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.view.animation.DecelerateInterpolator
import android.view.animation.LinearInterpolator
import kotlin.math.sin

/**
 * Pure visibility rule for the autonomous control border glow: shown only while Madad is actively
 * operating the phone (not while paused on a confirmation/question, idle, locked, or in a blocked app).
 */
internal fun isControllingScreen(
    taskApproved: Boolean,
    inMoneyApp: Boolean,
    deviceLocked: Boolean,
    hasPendingOffer: Boolean,
    isActiveWorkMode: Boolean,
): Boolean = taskApproved && !inMoneyApp && !deviceLocked && !hasPendingOffer && isActiveWorkMode

/**
 * A luminous animated glow hugging all four edges of the screen while Madad is autonomously controlling
 * the phone. Touches pass straight through it, and [veil] hides it during screenshot capture.
 */
class EdgeGlow(context: Context) {
    private val windows = context.getSystemService(WindowManager::class.java)
    private val density = context.resources.displayMetrics.density
    private val view = GlowView(context).apply {
        visibility = View.GONE
        alpha = 0f
    }

    private val place = overlay(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, LayoutParams.FLAG_NOT_TOUCHABLE)

    private var showing = false
    private var veiled = false
    private var fadeAlpha = 0f

    // Single frame tick drives both rotation and gentle breathing to avoid double UI-thread invalidations.
    private val sweep = ValueAnimator.ofFloat(0f, 360f).apply {
        duration = 3_600L
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            val angle = it.animatedValue as Float
            view.angle = angle
            view.pulse = (0.5 + 0.5 * sin(Math.toRadians(angle * 2.0))).toFloat()
            view.invalidate()
        }
    }

    private var fade: ValueAnimator? = null

    /** Attach BEFORE Ring, Card, and HelpButton so the edge glow stays behind Madad's own UI controls. */
    fun attach() = windows.addView(view, place)

    fun detach() {
        stopMotion()
        fade?.cancel()
        if (view.isAttachedToWindow) windows.removeView(view)
    }

    fun show() {
        if (showing) return
        showing = true
        view.visibility = View.VISIBLE
        if (ValueAnimator.areAnimatorsEnabled()) {
            if (!sweep.isStarted) sweep.start()
            animateFade(to = 1f, durationMs = 220L)
        } else {
            fade?.cancel()
            fadeAlpha = 1f
            applyAlpha()
            view.invalidate()
        }
    }

    fun hide(immediate: Boolean = false) {
        if (!showing && view.visibility == View.GONE) return
        showing = false
        if (immediate || !ValueAnimator.areAnimatorsEnabled()) {
            fade?.cancel()
            stopMotion()
            fadeAlpha = 0f
            applyAlpha()
            view.visibility = View.GONE
            return
        }
        animateFade(to = 0f, durationMs = 260L) {
            if (!showing) {
                stopMotion()
                view.visibility = View.GONE
            }
        }
    }

    /** Hides the glow while a display screenshot is captured so the vision model never sees it. */
    fun veil(on: Boolean) {
        veiled = on
        applyAlpha()
    }

    private fun animateFade(to: Float, durationMs: Long, onDone: (() -> Unit)? = null) {
        fade?.cancel()
        fade = ValueAnimator.ofFloat(fadeAlpha, to).apply {
            duration = durationMs
            interpolator = DecelerateInterpolator()
            addUpdateListener {
                fadeAlpha = it.animatedValue as Float
                applyAlpha()
            }
            if (onDone != null) {
                addListener(object : AnimatorListenerAdapter() {
                    override fun onAnimationEnd(animation: Animator) = onDone()
                })
            }
            start()
        }
    }

    private fun applyAlpha() {
        view.alpha = if (veiled) 0f else fadeAlpha
    }

    private fun stopMotion() {
        sweep.cancel()
    }

    private inner class GlowView(context: Context) : View(context) {
        var angle = 0f
        var pulse = 0.5f

        private val bounds = RectF()
        private val matrix = Matrix()
        private var shader: SweepGradient? = null

        // Concentric bezel-hugging layers create a soft GPU-accelerated halo without software BlurMaskFilter overhead.
        private val layers = listOf(
            Layer(widthDp = 34f, baseAlpha = 42, pulseAlpha = 18, insetDp = 0f),
            Layer(widthDp = 22f, baseAlpha = 68, pulseAlpha = 26, insetDp = 0f),
            Layer(widthDp = 13f, baseAlpha = 112, pulseAlpha = 36, insetDp = 0.5f),
            Layer(widthDp = 6.5f, baseAlpha = 180, pulseAlpha = 40, insetDp = 1.2f),
            Layer(widthDp = 2.6f, baseAlpha = 235, pulseAlpha = 20, insetDp = 1.5f),
        )

        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
        }

        private val rimPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.argb(120, 255, 255, 255)
        }

        override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
            super.onSizeChanged(w, h, oldw, oldh)
            if (w <= 0 || h <= 0) return
            // Flowing sapphire -> electric cyan -> indigo -> warm saffron accent (matching Madad's brand & ring).
            shader = SweepGradient(
                w / 2f,
                h / 2f,
                intArrayOf(
                    Color.rgb(0x1A, 0x4F, 0xBF), // Madad sapphire blue
                    Color.rgb(0x38, 0xBD, 0xF8), // Luminous sky cyan
                    Color.rgb(0x63, 0x66, 0xF1), // Soft indigo violet
                    Color.rgb(0xF5, 0x9E, 0x0B), // Warm amber/saffron highlight
                    Color.rgb(0x38, 0xBD, 0xF8), // Luminous sky cyan
                    Color.rgb(0x1A, 0x4F, 0xBF), // Seamless wrap
                ),
                floatArrayOf(0f, 0.22f, 0.45f, 0.65f, 0.84f, 1f),
            )
            paint.shader = shader
        }

        private fun displayCornerRadius(): Float {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val corner = rootWindowInsets?.getRoundedCorner(RoundedCorner.POSITION_TOP_LEFT)?.radius
                if (corner != null && corner > 0) return corner.toFloat()
            }
            return 30f * density
        }

        override fun onDraw(canvas: Canvas) {
            val activeShader = shader ?: return
            if (width <= 0 || height <= 0) return

            matrix.setRotate(angle, width / 2f, height / 2f)
            activeShader.setLocalMatrix(matrix)

            val corner = displayCornerRadius()
            val widthBoost = 1f + 0.14f * pulse

            for (layer in layers) {
                val inset = layer.insetDp * density
                bounds.set(inset, inset, width - inset, height - inset)
                paint.strokeWidth = layer.widthDp * density * widthBoost
                paint.alpha = (layer.baseAlpha + (layer.pulseAlpha * pulse).toInt()).coerceIn(0, 255)
                val r = (corner - inset).coerceAtLeast(0f)
                canvas.drawRoundRect(bounds, r, r, paint)
            }

            // Subtle white inner specular edge keeps the border legible against both light and dark apps.
            val rimInset = 1.2f * density
            bounds.set(rimInset, rimInset, width - rimInset, height - rimInset)
            rimPaint.strokeWidth = 1.2f * density
            rimPaint.alpha = (85 + (45 * pulse).toInt()).coerceIn(0, 255)
            val rimRadius = (corner - rimInset).coerceAtLeast(0f)
            canvas.drawRoundRect(bounds, rimRadius, rimRadius, rimPaint)
        }
    }

    private class Layer(
        val widthDp: Float,
        val baseAlpha: Int,
        val pulseAlpha: Int,
        val insetDp: Float,
    )
}
