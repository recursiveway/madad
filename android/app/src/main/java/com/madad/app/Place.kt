package com.madad.app

import android.content.Context
import android.graphics.PixelFormat
import android.graphics.Point
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.os.Build
import android.view.Display
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.widget.LinearLayout
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import kotlin.math.abs

fun Rect.toIntRect() = IntRect(left, top, right, bottom)

/** The whole display with its system bars. The positions of everything on it are measured from its top left corner. */
fun Context.displaySize(): Point {
    val display = getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)
    @Suppress("DEPRECATION") // The replacement needs Android 11.
    return Point().also(display::getRealSize)
}

/**
 * With swiping, Android takes a finger that starts at the edge for "back". This keeps the drag of [view] for the view itself.
 * Android allows it only for a small part of each edge.
 */
fun keepEdgeSwipesFor(view: View) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    view.addOnLayoutChangeListener { _, left, top, right, bottom, _, _, _, _ ->
        view.systemGestureExclusionRects = listOf(Rect(0, 0, right - left, bottom - top))
    }
}

/** The part of the display that no system bar or camera hole covers. */
fun Context.safeArea(): IntRect {
    val size = displaySize()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val bars = getSystemService(WindowManager::class.java).maximumWindowMetrics.windowInsets
            .getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
        return IntRect(bars.left, bars.top, size.x - bars.right, size.y - bars.bottom)
    }
    val density = resources.displayMetrics.density
    return IntRect(0, (28 * density).toInt(), size.x, size.y - (48 * density).toInt())
}

/**
 * The root of a window of ours with something to press in it. While Madad itself touches the screen, the window lets
 * touches through to the app. Android needs a moment for that, and a tap that came too early landed on "रोकें" and ended
 * the task. So a touch that starts here meanwhile is thrown away, and [takeCaught] tells that the app never got it.
 */
open class OverlayRoot(context: Context) : LinearLayout(context) {
    var letsThrough = false
    private var caught = false
    private var dropping = false

    /** True if a touch was thrown away since this was asked last. */
    fun takeCaught(): Boolean = caught.also { caught = false }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            dropping = letsThrough
            if (dropping) caught = true
        }
        return dropping || super.dispatchTouchEvent(event)
    }
}

/** True if [a] and [b] are one thing, such as a box and the words in it. The box under it is another one, however near. */
fun isSameBox(a: IntRect, b: IntRect): Boolean {
    if (a.isEmpty || b.isEmpty || !a.overlaps(b)) return false
    val shared = a.intersect(b)
    val smaller = minOf(a.width.toLong() * a.height, b.width.toLong() * b.height)
    return shared.width.toLong() * shared.height * 2 >= smaller
}

/** A window over all apps, placed from the top left corner of the display, as [displaySize] measures it. */
fun overlay(width: Int, height: Int, flags: Int = 0) = LayoutParams(
    width,
    height,
    LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
    LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_LAYOUT_IN_SCREEN or LayoutParams.FLAG_LAYOUT_NO_LIMITS or flags,
    PixelFormat.TRANSLUCENT,
).apply {
    gravity = Gravity.TOP or Gravity.START
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        layoutInDisplayCutoutMode = LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        fitInsetsTypes = 0
    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        layoutInDisplayCutoutMode = LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
    }
}

/**
 * Where to put something that should be at [wanted], so that it covers nothing in [taken]: right there
 * if it can be, or else as near as possible, above or below what is in the way. With [bothSides] it may
 * also go to the other side of the screen. If there is no free place, the first of [taken] matters most.
 */
fun clearSpot(wanted: IntRect, area: IntRect, taken: List<IntRect>, gap: Int, bothSides: Boolean = false): IntOffset {
    val columns = if (bothSides) listOf(wanted.left, area.left + area.right - wanted.right) else listOf(wanted.left)
    val rows = listOf(wanted.top) + taken.flatMap { listOf(it.top - gap - wanted.height, it.bottom + gap) }
    val spots = columns.flatMap { x -> rows.map { y -> IntOffset(x, y) } }
        .filter { it.y >= area.top && it.y + wanted.height <= area.bottom }
        // The other side is a bigger surprise than a small move up or down.
        .sortedBy { abs(it.y - wanted.top) + 2 * abs(it.x - wanted.left) }

    for (count in taken.size downTo 1) {
        val spot = spots.firstOrNull { spot ->
            taken.take(count).none { it.overlaps(IntRect(spot.x, spot.y, spot.x + wanted.width, spot.y + wanted.height)) }
        }
        if (spot != null) return spot
    }
    return wanted.topLeft
}
