package com.madad.app

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.hypot

/**
 * The big button that floats over every app, with a small stop button under it during a task.
 * These are plain views because Compose needs an activity's lifecycle, which a service window lacks.
 */
class HelpButton(
    private val context: Context,
    private val settings: Settings,
    private val onPress: () -> Unit,
    private val onStop: () -> Unit,
) {
    enum class Look(val text: String, val color: Int) {
        READY("मदद", Color.rgb(0x1A, 0x4F, 0xBF)),
        LISTENING("बोलिए", Color.rgb(0xC6, 0x28, 0x28)),
        THINKING("रुकिए", Color.rgb(0x45, 0x4F, 0x5E)),
        SPEAKING("सुनिए", Color.rgb(0x1A, 0x4F, 0xBF)),
    }

    private val windows = context.getSystemService(WindowManager::class.java)
    private val density = context.resources.displayMetrics.density
    private fun dp(value: Int) = (value * density).toInt()

    private val circle = TextView(context).apply {
        gravity = Gravity.CENTER
        setTextColor(Color.WHITE)
        // In dp, so that a large font setting does not cut the word off inside the circle.
        setTextSize(TypedValue.COMPLEX_UNIT_DIP, 26f)
        typeface = Typeface.DEFAULT_BOLD
        maxLines = 1
        elevation = dp(6).toFloat()
        setOnClickListener { onPress() }
    }

    private val stop = TextView(context).apply {
        text = "बंद करें"
        gravity = Gravity.CENTER
        setTextColor(Color.WHITE)
        textSize = 18f
        minHeight = dp(48)
        setPadding(dp(16), 0, dp(16), 0)
        background = GradientDrawable().apply {
            cornerRadius = dp(24).toFloat()
            setColor(Color.rgb(0x2B, 0x2F, 0x36))
        }
        setOnClickListener { onStop() }
    }

    private val root = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        clipToPadding = false
        setPadding(dp(8), dp(8), dp(8), dp(8))
        addView(circle, LinearLayout.LayoutParams(dp(SIZE), dp(SIZE)))
        addView(stop, LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(8)
        })
    }

    private val place = LayoutParams(
        LayoutParams.WRAP_CONTENT,
        LayoutParams.WRAP_CONTENT,
        LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        LayoutParams.FLAG_NOT_FOCUSABLE,
        PixelFormat.TRANSLUCENT,
    ).apply { gravity = Gravity.TOP or Gravity.START }

    private val pulse = ObjectAnimator.ofFloat(circle, View.ALPHA, 1f, 0.6f).apply {
        duration = 600
        repeatCount = ValueAnimator.INFINITE
        repeatMode = ValueAnimator.REVERSE
    }

    fun attach() {
        val screen = context.resources.displayMetrics
        val (x, y) = settings.buttonPosition
            ?: ((screen.widthPixels - dp(SIZE + 16)) to (screen.heightPixels / 2))
        makeDraggable()
        show(Look.READY, taskRunning = false)
        moveTo(x, y)
        windows.addView(root, place)
    }

    fun detach() {
        pulse.cancel()
        if (root.isAttachedToWindow) windows.removeView(root)
    }

    fun show(look: Look, taskRunning: Boolean) {
        circle.text = look.text
        circle.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(look.color)
            setStroke(dp(3), Color.WHITE)
        }
        stop.visibility = if (taskRunning) View.VISIBLE else View.GONE

        if (look == Look.LISTENING) {
            if (!pulse.isStarted) pulse.start()
        } else {
            pulse.cancel()
            circle.alpha = 1f
        }
    }

    /** Keeps the button on screen after the phone is turned sideways. */
    fun keepOnScreen() {
        moveTo(place.x, place.y)
        if (root.isAttachedToWindow) windows.updateViewLayout(root, place)
    }

    private fun moveTo(x: Int, y: Int) {
        val screen = context.resources.displayMetrics
        place.x = x.coerceIn(0, (screen.widthPixels - dp(SIZE + 16)).coerceAtLeast(0))
        place.y = y.coerceIn(0, (screen.heightPixels - dp(SIZE + 16)).coerceAtLeast(0))
    }

    @SuppressLint("ClickableViewAccessibility") // A tap still ends in performClick.
    private fun makeDraggable() {
        // Shaky fingers slide while tapping, so only a clear movement counts as a drag.
        val slop = dp(24)
        var fromX = 0f
        var fromY = 0f
        var startX = 0
        var startY = 0
        var dragging = false

        circle.setOnTouchListener { view, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    fromX = event.rawX
                    fromY = event.rawY
                    startX = place.x
                    startY = place.y
                    dragging = false
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - fromX
                    val dy = event.rawY - fromY
                    if (!dragging && hypot(dx, dy) > slop) dragging = true
                    if (dragging) {
                        moveTo(startX + dx.toInt(), startY + dy.toInt())
                        windows.updateViewLayout(root, place)
                    }
                }
                MotionEvent.ACTION_UP ->
                    if (dragging) settings.buttonPosition = place.x to place.y else view.performClick()
            }
            true
        }
    }

    private companion object {
        const val SIZE = 88
    }
}
