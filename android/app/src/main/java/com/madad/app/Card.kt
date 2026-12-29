package com.madad.app

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.view.animation.DecelerateInterpolator
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.compose.ui.unit.IntRect
import kotlin.math.abs

/**
 * Shows what Madad says, in large letters, with the few things they can press during a task. It keeps out
 * of the way of whatever they should press in the app, and they can drag it somewhere else.
 */
class Card(private val context: Context) {
    /** Something to press. A [big] one has a line of its own, or shares it with others of its [group]. */
    class Action(
        val text: String,
        val icon: Int?,
        val big: Boolean = false,
        val group: Group? = null,
        val spoken: String = text,
        val onPress: () -> Unit,
    )

    /** Big buttons that stand side by side, to save room when there are many. */
    enum class Group { PEOPLE, READING }

    private val windows = context.getSystemService(WindowManager::class.java)
    private val density = context.resources.displayMetrics.density
    private fun dp(value: Int) = (value * density).toInt()

    private val words = TextView(context).apply {
        setTextColor(Color.WHITE)
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        setLineSpacing(0f, 1.1f)
    }

    /** The room that the buttons leave for the words. */
    private var roomForWords = Int.MAX_VALUE

    // Only a long message, such as an explained SMS, needs to scroll.
    private val scroll = object : ScrollView(context) {
        override fun onMeasure(widthSpec: Int, heightSpec: Int) {
            val most = minOf((context.displaySize().y * 0.36f).toInt(), roomForWords)
            super.onMeasure(widthSpec, MeasureSpec.makeMeasureSpec(most, MeasureSpec.AT_MOST))
        }
    }.apply { addView(words) }

    private val buttons = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }

    /** The small bar at the top, as on other things that can be dragged. */
    private val grip = View(context).apply {
        background = GradientDrawable().apply {
            cornerRadius = dp(3).toFloat()
            setColor(Color.argb(0x99, 0xFF, 0xFF, 0xFF))
        }
    }

    private val panel = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(20), dp(10), dp(20), dp(16))
        background = GradientDrawable().apply {
            cornerRadius = dp(28).toFloat()
            setColor(context.getColor(R.color.madad_deep_blue))
            setStroke(dp(2), Color.WHITE) // Sets it apart from a dark app too.
        }
        elevation = dp(8).toFloat()
        addView(grip, LinearLayout.LayoutParams(dp(44), dp(5)).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            bottomMargin = dp(8)
        })
        addView(scroll)
        addView(buttons)
    }

    private val root = object : OverlayRoot(context) {
        override fun onInterceptTouchEvent(event: MotionEvent) = drag(event)

        /** The scroll view asks for the finger even when there is nothing to scroll. */
        override fun requestDisallowInterceptTouchEvent(disallow: Boolean) {
            if (!canDrag) super.requestDisallowInterceptTouchEvent(disallow)
        }

        @SuppressLint("ClickableViewAccessibility") // The card itself has nothing to press.
        override fun onTouchEvent(event: MotionEvent): Boolean {
            drag(event)
            return true
        }
    }.apply {
        clipToPadding = false
        setPadding(dp(MARGIN), dp(MARGIN), dp(MARGIN), dp(MARGIN))
        addView(panel, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        visibility = View.GONE
    }

    private val place = overlay(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    private var shown: List<Any> = emptyList()

    /** Where they dragged it, from the top of the screen. It stays there until the card goes. */
    private var byHand: Int? = null
    private var dragging = false
    private var canDrag = false
    private var fingerFrom = 0f
    private var cardFrom = 0

    fun attach() = windows.addView(root, place)

    fun detach() {
        if (root.isAttachedToWindow) windows.removeView(root)
    }

    /** What the card covers right now, or null when it is not there. */
    val area: IntRect?
        get() = if (root.visibility == View.GONE) null else IntRect(place.x, place.y, place.x + place.width, place.y + place.height)

    /** It starts at the bottom, near the thumb. [atTop] is for when they want to use the app again. */
    fun show(text: String, actions: List<Action>, atTop: Boolean = false) {
        val next = listOf(text, atTop) + actions.map { it.text }
        val isNew = root.visibility == View.GONE
        if (!isNew && next == shown) return
        shown = next

        words.text = text
        // The phone's font size counts too, up to where the card would cover too much.
        val scale = context.resources.configuration.fontScale.coerceIn(1f, 1.25f)
        words.setTextSize(TypedValue.COMPLEX_UNIT_DIP, (if (text.length > LONG) 21f else 25f) * scale)
        scroll.scrollTo(0, 0)

        val safe = context.safeArea()
        place.width = minOf(safe.width, dp(560))
        fill(actions, inOneLine = if (place.width >= dp(WIDE)) 3 else 2)
        // With many buttons the words scroll in less room. So the last button stays on the screen, and the help
        // button finds a place that covers none of them.
        roomForWords = (safe.height - spaceButtons() - dp(AROUND_WORDS + HELP_BUTTON)).coerceAtLeast(dp(LEAST_WORDS))
        scroll.requestLayout()
        root.measure(
            View.MeasureSpec.makeMeasureSpec(place.width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(safe.height, View.MeasureSpec.AT_MOST),
        )
        val stoodAtTop = !isNew && place.y == safe.top // A change of words does not make it jump.
        place.height = root.measuredHeight
        place.x = safe.left + (safe.width - place.width) / 2
        place.y = byHand?.let { inside(it, safe) } ?: if (atTop || stoodAtTop) safe.top else safe.bottom - place.height
        // Keep the display awake while a task card is visible so the phone doesn't lock mid-task.
        place.flags = place.flags or LayoutParams.FLAG_KEEP_SCREEN_ON
        root.visibility = View.VISIBLE
        windows.updateViewLayout(root, place)
        if (isNew) appear()
    }

    fun hide() {
        root.visibility = View.GONE
        shown = emptyList()
        byHand = null
        dragging = false
        val cleared = place.flags and LayoutParams.FLAG_KEEP_SCREEN_ON.inv()
        if (cleared != place.flags) {
            place.flags = cleared
            if (root.isAttachedToWindow) windows.updateViewLayout(root, place)
        }
    }

    private fun inside(top: Int, safe: IntRect) = top.coerceIn(safe.top, maxOf(safe.top, safe.bottom - place.height))

    /**
     * Moves the card with the finger, and returns true from the moment that this is a drag and no press. It can be
     * held anywhere. Only where a long text scrolls, the finger scrolls it.
     */
    private fun drag(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                fingerFrom = event.rawY
                cardFrom = place.y
                dragging = false
                val scrolls = scroll.canScrollVertically(1) || scroll.canScrollVertically(-1)
                canDrag = !scrolls || event.y !in panel.top + scroll.top.toFloat()..panel.top + scroll.bottom.toFloat()
            }
            MotionEvent.ACTION_MOVE -> {
                val way = event.rawY - fingerFrom
                // Shaky fingers slide while tapping, so only a clear movement counts.
                if (canDrag && !dragging && abs(way) > dp(SLOP)) dragging = true
                if (dragging) {
                    val y = inside(cardFrom + way.toInt(), context.safeArea())
                    byHand = y
                    moveTo(y)
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> dragging = false
        }
        return dragging
    }

    private fun moveTo(y: Int) {
        if (y == place.y) return
        place.y = y
        windows.updateViewLayout(root, place)
    }

    /** Takes the card out of a picture of the screen, and puts it back. */
    fun veil(on: Boolean) {
        if (root.visibility != View.GONE) root.visibility = if (on) View.INVISIBLE else View.VISIBLE
    }

    /** Lets Madad's own gestures through to the app. True if the card has caught one since the last call. See [OverlayRoot]. */
    fun passTouches(on: Boolean): Boolean {
        root.letsThrough = on
        val next = if (on) place.flags or LayoutParams.FLAG_NOT_TOUCHABLE else place.flags and LayoutParams.FLAG_NOT_TOUCHABLE.inv()
        if (next != place.flags) {
            place.flags = next
            if (root.isAttachedToWindow) windows.updateViewLayout(root, place)
        }
        return root.takeCaught()
    }

    /**
     * Stays where it is, unless it covers something in [taken]. Then it goes to the other end of the screen. If they
     * dragged it, it makes way only as far as it must, and comes back to their place as soon as that is free.
     */
    fun keepClearOf(taken: List<IntRect>) {
        val now = area ?: return
        if (dragging) return
        byHand?.let { wanted ->
            val safe = context.safeArea()
            val y = inside(wanted, safe)
            return moveTo(clearSpot(now.copy(top = y, bottom = y + place.height), safe, taken, gap = 0).y)
        }
        if (taken.none(now::overlaps)) return
        val safe = context.safeArea()
        val y = listOf(safe.bottom - place.height, safe.top)
            .map { now.copy(top = it, bottom = it + place.height) }
            .firstOrNull { spot -> taken.none(spot::overlaps) }?.top
            ?: clearSpot(now, safe, taken, gap = 0).y
        moveTo(y)
    }

    private fun fill(actions: List<Action>, inOneLine: Int) {
        buttons.removeAllViews()
        for (group in Group.entries) {
            for (some in actions.filter { it.group == group }.chunked(inOneLine)) buttons.addView(row(some), line())
        }
        for (action in actions.filter { it.big && it.group == null }) buttons.addView(button(action), line())
        val small = actions.filter { !it.big }
        if (small.isNotEmpty()) buttons.addView(row(small), line())
    }

    /** Side by side, all of the same width. */
    private fun row(actions: List<Action>) = LinearLayout(context).apply {
        actions.forEachIndexed { i, action ->
            addView(button(action), LinearLayout.LayoutParams(0, dp(BUTTON), 1f).apply {
                if (i > 0) marginStart = dp(10)
            })
        }
    }

    /**
     * Sets the gaps, and returns the height of all the lines. Many lines stand a little closer together, which on a
     * small phone is just the room that the help button needs.
     */
    private fun spaceButtons(): Int {
        val gap = dp(if (buttons.childCount >= MANY_LINES) SMALL_GAP else LINE_GAP)
        for (i in 0 until buttons.childCount) (buttons.getChildAt(i).layoutParams as LinearLayout.LayoutParams).topMargin = gap
        return buttons.childCount * (dp(BUTTON) + gap)
    }

    private fun line() = LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, dp(BUTTON)).apply { topMargin = dp(LINE_GAP) }

    private fun button(action: Action) = LinearLayout(context).apply {
        gravity = Gravity.CENTER
        val front = if (action.big) context.getColor(R.color.madad_deep_blue) else Color.WHITE
        val shape = GradientDrawable().apply {
            cornerRadius = dp(BUTTON / 2).toFloat()
            setColor(if (action.big) Color.WHITE else Color.argb(0x2E, 0xFF, 0xFF, 0xFF))
        }
        background = RippleDrawable(ColorStateList.valueOf(Color.argb(0x55, 0x80, 0xA0, 0xE0)), shape, null)
        contentDescription = action.spoken
        if (action.group != null) setPadding(dp(12), 0, dp(12), 0)
        setOnClickListener { action.onPress() }
        if (action.icon != null) addView(View(context).apply {
            background = context.getDrawable(action.icon)?.mutate()?.apply { setTint(front) }
        }, LinearLayout.LayoutParams(dp(24), dp(24)).apply { marginEnd = dp(8) })
        addView(TextView(context).apply {
            text = action.text
            setTextColor(front)
            setTextSize(TypedValue.COMPLEX_UNIT_DIP, if (action.group != null) 17f else 19f)
            typeface = Typeface.DEFAULT_BOLD
            maxLines = if (action.group != null) 2 else 1 // A name with a surname needs both lines in half the width.
            if (action.group != null) includeFontPadding = false
            ellipsize = TextUtils.TruncateAt.END
        })
    }

    private fun appear() {
        if (!ValueAnimator.areAnimatorsEnabled()) return
        panel.alpha = 0f
        panel.translationY = dp(12).toFloat()
        panel.animate().alpha(1f).translationY(0f).setDuration(200).setInterpolator(DecelerateInterpolator(2f)).start()
    }

    private companion object {
        const val MARGIN = 10
        const val BUTTON = 56
        const val LINE_GAP = 12
        const val SMALL_GAP = 8
        const val MANY_LINES = 5
        const val AROUND_WORDS = 60 // The margins, the padding and the grip.
        const val HELP_BUTTON = 112 // With the gaps around it.
        const val LEAST_WORDS = 72 // About two lines.
        const val WIDE = 480
        const val LONG = 90
        const val SLOP = 16
    }
}
