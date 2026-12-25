package com.madad.app

import android.animation.ValueAnimator
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.view.animation.DecelerateInterpolator
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.compose.ui.unit.IntRect

/**
 * Shows what Madad says, in large letters, with the few things they can press during a task. It keeps out
 * of the way of whatever they should press in the app.
 */
class Card(private val context: Context) {
    /** Something to press. A [big] one has a line of its own. */
    class Action(val text: String, val icon: Int, val big: Boolean = false, val onPress: () -> Unit)

    private val windows = context.getSystemService(WindowManager::class.java)
    private val density = context.resources.displayMetrics.density
    private fun dp(value: Int) = (value * density).toInt()

    private val words = TextView(context).apply {
        setTextColor(Color.WHITE)
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        setLineSpacing(0f, 1.1f)
    }

    // Only a long message, such as an explained SMS, needs to scroll.
    private val scroll = object : ScrollView(context) {
        override fun onMeasure(widthSpec: Int, heightSpec: Int) {
            val most = (context.displaySize().y * 0.36f).toInt()
            super.onMeasure(widthSpec, MeasureSpec.makeMeasureSpec(most, MeasureSpec.AT_MOST))
        }
    }.apply { addView(words) }

    private val buttons = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }

    private val panel = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(20), dp(18), dp(20), dp(16))
        background = GradientDrawable().apply {
            cornerRadius = dp(28).toFloat()
            setColor(context.getColor(R.color.madad_deep_blue))
            setStroke(dp(2), Color.WHITE) // Sets it apart from a dark app too.
        }
        elevation = dp(8).toFloat()
        addView(scroll)
        addView(buttons)
    }

    private val root = LinearLayout(context).apply {
        clipToPadding = false
        setPadding(dp(MARGIN), dp(MARGIN), dp(MARGIN), dp(MARGIN))
        addView(panel, LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        visibility = View.GONE
    }

    private val place = overlay(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    private var shown: List<Any> = emptyList()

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
        fill(actions)

        val safe = context.safeArea()
        place.width = minOf(safe.width, dp(560))
        root.measure(
            View.MeasureSpec.makeMeasureSpec(place.width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(safe.height, View.MeasureSpec.AT_MOST),
        )
        val stoodAtTop = !isNew && place.y == safe.top // A change of words does not make it jump.
        place.height = root.measuredHeight
        place.x = safe.left + (safe.width - place.width) / 2
        place.y = if (atTop || stoodAtTop) safe.top else safe.bottom - place.height
        root.visibility = View.VISIBLE
        windows.updateViewLayout(root, place)
        if (isNew) appear()
    }

    fun hide() {
        root.visibility = View.GONE
        shown = emptyList()
    }

    /** Takes the card out of a picture of the screen, and puts it back. */
    fun veil(on: Boolean) {
        if (root.visibility != View.GONE) root.visibility = if (on) View.INVISIBLE else View.VISIBLE
    }

    /** Stays where it is, unless it covers something in [taken]. Then it goes to the other end of the screen. */
    fun keepClearOf(taken: List<IntRect>) {
        val now = area ?: return
        if (taken.none(now::overlaps)) return
        val safe = context.safeArea()
        val y = listOf(safe.bottom - place.height, safe.top)
            .map { now.copy(top = it, bottom = it + place.height) }
            .firstOrNull { spot -> taken.none(spot::overlaps) }?.top
            ?: clearSpot(now, safe, taken, gap = 0).y
        if (y == place.y) return
        place.y = y
        windows.updateViewLayout(root, place)
    }

    private fun fill(actions: List<Action>) {
        buttons.removeAllViews()
        for (action in actions.filter { it.big }) buttons.addView(button(action), line())
        val small = actions.filter { !it.big }
        if (small.isEmpty()) return
        buttons.addView(LinearLayout(context).apply {
            small.forEachIndexed { i, action ->
                addView(button(action), LinearLayout.LayoutParams(0, dp(BUTTON), 1f).apply {
                    if (i > 0) marginStart = dp(10)
                })
            }
        }, line())
    }

    private fun line() = LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, dp(BUTTON)).apply { topMargin = dp(12) }

    private fun button(action: Action) = LinearLayout(context).apply {
        gravity = Gravity.CENTER
        val front = if (action.big) context.getColor(R.color.madad_deep_blue) else Color.WHITE
        val shape = GradientDrawable().apply {
            cornerRadius = dp(BUTTON / 2).toFloat()
            setColor(if (action.big) Color.WHITE else Color.argb(0x2E, 0xFF, 0xFF, 0xFF))
        }
        background = RippleDrawable(ColorStateList.valueOf(Color.argb(0x55, 0x80, 0xA0, 0xE0)), shape, null)
        contentDescription = action.text
        setOnClickListener { action.onPress() }
        addView(View(context).apply {
            background = context.getDrawable(action.icon)?.mutate()?.apply { setTint(front) }
        }, LinearLayout.LayoutParams(dp(24), dp(24)).apply { marginEnd = dp(8) })
        addView(TextView(context).apply {
            text = action.text
            setTextColor(front)
            setTextSize(TypedValue.COMPLEX_UNIT_DIP, 19f)
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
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
        const val LONG = 90
    }
}
