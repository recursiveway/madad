package com.madad.app

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import androidx.compose.ui.unit.IntRect
import kotlin.math.hypot

internal data class PickerCandidate(val id: Int, val text: String, val tappable: Boolean, val box: IntRect)

/** Short UI chrome labels dropped from TextPicker on dense webpages/blogs so real paragraphs stand out cleanly. */
private val PICKER_NOISE = Regex(
    """^(?:share|subscribe|sign in|log in|login|signup|sign up|register|follow|following|like|comment|comments|bookmark|save|saved|""" +
        """skip to (?:main )?content|advertisement|sponsored|ad|menu|search|close|back|navigate up|home|more options|settings|""" +
        """open in app|get app|download app|accept all|reject all|cookies?|privacy|terms|next|previous|prev|read more|show more|""" +
        """trending|latest|live|top stories|for you|explore|profile|tabs?|new tab|refresh|reload|forward|""" +
        """\d+\s*(?:min|mins|hr|hrs|h|m|s|d)\s*(?:read|ago)?|\d{1,2}:\d{2}(?:\s*[ap]m)?|\d+)$""",
    RegexOption.IGNORE_CASE,
)

/**
 * Declutters text-picker boxes on dense webpages and news articles: when long prose blocks exist, hides
 * top/bottom browser chrome, short action buttons, and large wrapper containers that enclose multiple paragraphs.
 * Falls back to all valid non-empty labels if filtering would remove everything.
 */
internal fun declutterPickerCandidates(candidates: List<PickerCandidate>, screenHeight: Int): List<PickerCandidate> {
    val valid = candidates.filter { it.text.length >= 2 && it.box.width > 0 && it.box.height > 0 }
    if (valid.isEmpty()) return emptyList()

    val hasProse = valid.any { it.text.length >= 45 }
    val filtered = if (!hasProse) {
        valid
    } else {
        val topEdge = (screenHeight * 11) / 100
        val bottomEdge = (screenHeight * 91) / 100
        valid.filter { c ->
            if (screenHeight > 0 && c.tappable && c.text.length < 40 && (c.box.bottom <= topEdge || c.box.top >= bottomEdge)) return@filter false
            if (c.text.length < 40 && PICKER_NOISE.matches(c.text)) return@filter false
            if (c.tappable && c.text.length < 20 && ' ' !in c.text) return@filter false
            true
        }
    }

    // Drop big wrapper containers that completely enclose 2+ smaller candidates so amber frames don't double-stack.
    val withoutContainers = filtered.filter { outer ->
        val innerCount = filtered.count { inner ->
            inner.id != outer.id &&
                inner.box.left >= outer.box.left &&
                inner.box.top >= outer.box.top &&
                inner.box.right <= outer.box.right &&
                inner.box.bottom <= outer.box.bottom &&
                inner.box.width.toLong() * inner.box.height < outer.box.width.toLong() * outer.box.height
        }
        innerCount < 2
    }

    return withoutContainers.ifEmpty { filtered }.ifEmpty { valid }
}

/** Filters labels to readable text blocks (keeping their 1-based protocol indices), decluttered on dense articles. */
internal fun readableLabels(labels: List<Label>, screenHeight: Int = 0): List<Pair<Int, Label>> {
    val raw = labels.mapIndexedNotNull { index, label ->
        val content = (listOf(label.text) + label.more).joinToString(" ").replace(Regex("\\s+"), " ").trim()
        if (content.length >= 2 && !label.box.isEmpty) {
            PickerCandidate(
                id = index + 1,
                text = content,
                tappable = label.tappable,
                box = IntRect(label.box.left, label.box.top, label.box.right, label.box.bottom),
            )
        } else {
            null
        }
    }
    val keptIds = declutterPickerCandidates(raw, screenHeight).map { it.id }.toSet()
    return labels.mapIndexedNotNull { index, label ->
        val id = index + 1
        if (id in keptIds) id to label else null
    }
}

/**
 * Pure geometric hit-test for [TextPicker]: prefers the smallest box containing ([x], [y])
 * (so a caption inside a large container wins over the container), else the nearest box within [slopPx].
 */
internal fun pickBoxAt(x: Float, y: Float, boxes: List<Pair<Int, IntRect>>, slopPx: Float): Int? {
    val containing = boxes.filter { (_, box) ->
        x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
    }
    if (containing.isNotEmpty()) {
        return containing.minByOrNull { (_, box) -> box.width.toLong() * box.height }?.first
    }
    return boxes
        .map { (id, box) ->
            val dx = when {
                x < box.left -> box.left - x
                x > box.right -> x - box.right
                else -> 0f
            }
            val dy = when {
                y < box.top -> box.top - y
                y > box.bottom -> y - box.bottom
                else -> 0f
            }
            id to hypot(dx.toDouble(), dy.toDouble())
        }
        .filter { (_, dist) -> dist <= slopPx }
        .minByOrNull { (_, dist) -> dist }
        ?.first
}

/** Resolves a finger tap at ([x], [y]) to the best matching readable label. */
internal fun pickLabelAt(x: Float, y: Float, candidates: List<Pair<Int, Label>>, slopPx: Float): Pair<Int, Label>? {
    val targetId = pickBoxAt(x, y, candidates.map { (id, l) -> id to IntRect(l.box.left, l.box.top, l.box.right, l.box.bottom) }, slopPx)
        ?: return null
    return candidates.firstOrNull { (id, _) -> id == targetId }
}

/**
 * Interactive full-screen overlay that highlights every readable text block on screen and intercepts a single
 * tap so the user can point at the exact caption/post/paragraph they want Madad to read in Hindi — without
 * accidentally clicking links or buttons in the underlying app.
 */
class TextPicker(context: Context) {
    private val windows = context.getSystemService(WindowManager::class.java)
    private val density = context.resources.displayMetrics.density
    private val view = PickerView(context).apply { visibility = View.GONE }

    // Touchable (unlike Ring/EdgeGlow) so taps select text cleanly without leaking into links below.
    // Attached below Card and HelpButton so card actions ("पूरा पेज पढ़ें", "बंद करें") stay clickable.
    private val place = overlay(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)

    private var candidates: List<Pair<Int, Label>> = emptyList()
    private var onPick: ((target: Int, label: Label) -> Unit)? = null

    fun attach() = windows.addView(view, place)

    fun detach() {
        hide()
        if (view.isAttachedToWindow) windows.removeView(view)
    }

    fun show(labels: List<Label>, screenHeight: Int = 0, onPick: (target: Int, label: Label) -> Unit): Boolean {
        val found = readableLabels(labels, screenHeight)
        if (found.isEmpty()) return false
        candidates = found
        this.onPick = onPick
        view.visibility = View.VISIBLE
        view.invalidate()
        return true
    }

    fun hide() {
        candidates = emptyList()
        onPick = null
        view.visibility = View.GONE
    }

    fun veil(on: Boolean) {
        view.alpha = if (on) 0f else 1f
    }

    private inner class PickerView(context: Context) : View(context) {
        private val origin = IntArray(2)
        private val rect = RectF()
        private val scrim = Paint().apply { color = Color.argb(56, 8, 16, 36) }
        private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(38, 245, 158, 11) }
        private val border = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.argb(220, 245, 158, 11)
            strokeWidth = 2.5f * density
        }

        override fun onDraw(canvas: Canvas) {
            canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), scrim)
            getLocationOnScreen(origin)
            val radius = 10f * density
            for ((_, label) in candidates) {
                rect.set(label.box)
                rect.offset(-origin[0].toFloat(), -origin[1].toFloat())
                rect.inset(-2f * density, -2f * density)
                canvas.drawRoundRect(rect, radius, radius, fill)
                canvas.drawRoundRect(rect, radius, radius, border)
            }
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(event: MotionEvent): Boolean {
            if (event.actionMasked == MotionEvent.ACTION_UP) {
                val picked = pickLabelAt(event.rawX, event.rawY, candidates, slopPx = 32f * density)
                if (picked != null) {
                    val callback = onPick
                    hide()
                    callback?.invoke(picked.first, picked.second)
                }
            }
            return true
        }
    }
}
