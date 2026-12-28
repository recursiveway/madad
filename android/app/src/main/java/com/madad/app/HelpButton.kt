package com.madad.app

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.view.animation.DecelerateInterpolator
import android.widget.LinearLayout
import android.widget.TextView
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import kotlin.math.hypot

/**
 * The big button that floats over every app. Between tasks it has a small "छिपाएँ" under it, which
 * leaves only a slim tab at the edge of the screen. The tab brings the button back, so it cannot get lost.
 * These are plain views because Compose needs an activity's lifecycle, which a service window lacks.
 */
class HelpButton(
    private val context: Context,
    private val settings: Settings,
    private val onPress: () -> Unit,
) {
    enum class Look(val text: String, val color: Int) {
        READY("मदद", R.color.madad_blue),
        LISTENING("बोलिए", R.color.madad_listening),
        THINKING("रुकिए", R.color.madad_thinking),
        SPEAKING("सुनिए", R.color.madad_blue),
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
        elevation = dp(4).toFloat()
        setOnClickListener { onPress() }
    }

    /** The finger gets the whole 48 dp, and the eye only a small label. */
    private val hide = LinearLayout(context).apply {
        gravity = Gravity.CENTER
        contentDescription = "छिपाएँ"
        setOnClickListener { settings.buttonHidden = true }
        addView(TextView(context).apply {
            text = "छिपाएँ"
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_DIP, 16f)
            setPadding(dp(14), dp(4), dp(14), dp(4))
            background = GradientDrawable().apply {
                cornerRadius = dp(16).toFloat()
                setColor(Color.argb(0xD9, 0x2B, 0x2F, 0x36))
            }
        })
    }

    /** All that is left while the button is hidden. */
    private val tab = TextView(context).apply {
        text = "मदद"
        gravity = Gravity.CENTER
        setTextColor(Color.WHITE)
        setTextSize(TypedValue.COMPLEX_UNIT_DIP, 16f)
        typeface = Typeface.DEFAULT_BOLD
        elevation = dp(4).toFloat()
        contentDescription = "मदद का बटन दिखाएँ"
        setOnClickListener { settings.buttonHidden = false }
    }

    private val root = OverlayRoot(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        clipToPadding = false
        addView(circle, LinearLayout.LayoutParams(dp(SIZE), dp(SIZE)))
        addView(hide, LinearLayout.LayoutParams(dp(SIZE), dp(48)))
        addView(tab, LinearLayout.LayoutParams(dp(TAB_WIDTH), dp(TAB_HEIGHT)))
    }

    private val place = overlay(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)

    /** What the button must not cover. */
    private var taken = emptyList<IntRect>()

    private var atRest = true
    private var dragging = false
    private var goal = IntOffset.Zero
    private var move: ValueAnimator? = null

    private val pulse = ObjectAnimator.ofFloat(circle, View.ALPHA, 1f, 0.6f).apply {
        duration = 600
        repeatCount = ValueAnimator.INFINITE
        repeatMode = ValueAnimator.REVERSE
    }

    fun attach() {
        for (part in listOf(circle, hide, tab)) makeDraggable(part)
        keepEdgeSwipesFor(root)
        show(Look.READY, atRest = true)
        windows.addView(root, place)
    }

    fun detach() {
        pulse.cancel()
        move?.cancel()
        if (root.isAttachedToWindow) windows.removeView(root)
    }

    /** [atRest] is true between tasks. Only then the button can be hidden. */
    fun show(look: Look, atRest: Boolean) {
        this.atRest = atRest
        circle.text = look.text
        circle.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(context.getColor(look.color))
            setStroke(dp(3), Color.WHITE)
        }
        if (look == Look.LISTENING) {
            if (!pulse.isStarted) pulse.start()
        } else {
            pulse.cancel()
            circle.alpha = 1f
        }

        val hidden = settings.buttonHidden
        circle.visibility = if (hidden) View.GONE else View.VISIBLE
        hide.visibility = if (!hidden && atRest) View.VISIBLE else View.GONE
        tab.visibility = if (hidden) View.VISIBLE else View.GONE
        val pad = if (hidden) 0 else dp(GAP)
        root.setPadding(pad, pad, pad, if (hide.visibility == View.VISIBLE) 0 else pad)
        settle(glide = false)
    }

    /** Moves aside when it would cover something in [taken], and goes back home when it no longer does. */
    fun keepClearOf(taken: List<IntRect>) {
        this.taken = taken
        settle(glide = true)
    }

    /** Puts the button back at its place after the phone is turned. */
    fun keepOnScreen() = settle(glide = false)

    /** Lets Madad's own gestures through to the app. True if the button has caught one since the last call. See [OverlayRoot]. */
    fun passTouches(on: Boolean): Boolean {
        root.letsThrough = on
        val next = if (on) place.flags or LayoutParams.FLAG_NOT_TOUCHABLE else place.flags and LayoutParams.FLAG_NOT_TOUCHABLE.inv()
        if (next != place.flags) {
            place.flags = next
            if (root.isAttachedToWindow) windows.updateViewLayout(root, place)
        }
        return root.takeCaught()
    }

    private fun settle(glide: Boolean) {
        if (dragging) return
        val safe = context.safeArea()
        root.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED)
        val width = root.measuredWidth
        val height = root.measuredHeight
        val hidden = settings.buttonHidden
        val (across, down) = settings.buttonPlace
        val atRight = across > 0.5f
        val free = room(safe)
        val x = when {
            !hidden -> safe.left + (across * free.x).toInt()
            atRight -> safe.right - width
            else -> safe.left
        }
        val y = (safe.top + (down * free.y).toInt()).coerceAtMost(maxOf(safe.top, safe.bottom - height))
        if (hidden) shapeTab(atRight)

        val spot = clearSpot(IntRect(x, y, x + width, y + height), safe, taken, dp(GAP), bothSides = !hidden)
        val isOnItsWay = move?.isRunning == true && spot == goal
        if (glide && (isOnItsWay || spot == IntOffset(place.x, place.y))) return
        goal = spot
        if (glide && ValueAnimator.areAnimatorsEnabled()) glideTo(spot) else put(spot)
    }

    /** How far the button can move inside [safe]. */
    private fun room(safe: IntRect): IntOffset {
        val size = dp(SIZE + 2 * GAP)
        return IntOffset(maxOf(1, safe.width - size), maxOf(1, safe.height - size))
    }

    private fun shapeTab(atRight: Boolean) {
        val round = dp(18).toFloat()
        val left = if (atRight) round else 0f
        val right = if (atRight) 0f else round
        tab.background = GradientDrawable().apply {
            setColor(context.getColor(R.color.madad_blue))
            setStroke(dp(2), Color.WHITE)
            cornerRadii = floatArrayOf(left, left, right, right, right, right, left, left)
        }
    }

    private fun put(spot: IntOffset) {
        move?.cancel()
        place.x = spot.x
        place.y = spot.y
        if (root.isAttachedToWindow) windows.updateViewLayout(root, place)
    }

    private fun glideTo(spot: IntOffset) {
        move?.cancel()
        val from = IntOffset(place.x, place.y)
        move = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 240
            interpolator = DecelerateInterpolator(2f)
            addUpdateListener {
                val part = it.animatedValue as Float
                place.x = from.x + ((spot.x - from.x) * part).toInt()
                place.y = from.y + ((spot.y - from.y) * part).toInt()
                if (root.isAttachedToWindow) windows.updateViewLayout(root, place)
            }
            start()
        }
    }

    @SuppressLint("ClickableViewAccessibility") // A tap still ends in performClick.
    private fun makeDraggable(part: View) {
        // Shaky fingers slide while tapping, so only a clear movement counts as a drag.
        val slop = dp(24)
        var fromX = 0f
        var fromY = 0f
        var start = IntOffset.Zero

        part.setOnTouchListener { view, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    fromX = event.rawX
                    fromY = event.rawY
                    start = IntOffset(place.x, place.y)
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - fromX
                    val dy = event.rawY - fromY
                    if (!dragging && hypot(dx, dy) > slop) dragging = true
                    if (dragging) {
                        val safe = context.safeArea()
                        val x = (start.x + dx.toInt()).coerceIn(safe.left, maxOf(safe.left, safe.right - root.width))
                        val y = (start.y + dy.toInt()).coerceIn(safe.top, maxOf(safe.top, safe.bottom - root.height))
                        put(IntOffset(x, y))
                    }
                }
                MotionEvent.ACTION_UP -> if (dragging) dropped() else view.performClick()
                MotionEvent.ACTION_CANCEL -> if (dragging) dropped()
            }
            true
        }
    }

    private fun dropped() {
        dragging = false
        val safe = context.safeArea()
        val free = room(safe)
        val across = when {
            !settings.buttonHidden -> (place.x - safe.left) / free.x.toFloat()
            // The tab always sticks to one of the two edges.
            place.x + root.width / 2 > safe.left + safe.width / 2 -> 1f
            else -> 0f
        }
        val down = (place.y - safe.top) / free.y.toFloat()
        settings.buttonPlace = across.coerceIn(0f, 1f) to down.coerceIn(0f, 1f)
        settle(glide = true)
    }

    private companion object {
        const val SIZE = 88
        const val GAP = 8
        const val TAB_WIDTH = 60
        const val TAB_HEIGHT = 56
    }
}
