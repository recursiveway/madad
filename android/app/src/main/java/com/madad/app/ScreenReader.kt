package com.madad.app

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.accessibilityservice.AccessibilityService.TakeScreenshotCallback
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Point
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.util.Base64
import android.util.Log
import android.view.Display
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import android.view.accessibility.AccessibilityWindowInfo
import androidx.annotation.RequiresApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume

private val VALUE = Regex("[\\d.,%\\s]+")

/**
 * True if a thing that was called [was] is still the same one, now that it is called [now]. Some sliders have
 * their value in their name, and it changes under the finger, so for those the numbers do not count.
 */
internal fun isSameName(was: String, now: String, role: String): Boolean =
    if (role == "slider") was.replace(VALUE, "") == now.replace(VALUE, "") else was == now

/**
 * Something to drag, going by its class name, whether it has a range, and what can be done with it. A loading
 * bar, a bar that shows the free storage and the stars of a rating have a range too, but nobody drags those.
 */
internal fun isDraggable(type: String, hasRange: Boolean, canSet: Boolean, canStep: Boolean): Boolean =
    "SeekBar" in type || "Slider" in type || canSet || (hasRange && canStep && "Bar" !in type)

/**
 * Reads what is on screen, and takes its picture. It never performs an action on anything.
 * [deviceState] says how the phone is set at that moment.
 * [veil] takes Madad's own card and ring off the screen for a moment, and puts them back.
 */
class ScreenReader(
    private val service: AccessibilityService,
    private val deviceState: () -> DeviceState,
    private val veil: (on: Boolean) -> Unit,
) {
    private val settingsApps by lazy { SettingDestination.settingsApps(service) }

    /** The screen, or null when we must not look: at a banking or UPI app, or at a page about the phone's lock. */
    suspend fun read(): Screen? = withContext(Dispatchers.Default) {
        // Check every window, because in split screen a banking app can sit beside the one in use.
        for (window in appWindows()) {
            val app = window.root?.packageName?.toString().orEmpty()
            if (AppGuard.isMoneyApp(app, appName(app))) return@withContext null
        }

        val size = service.displaySize()
        val window = windowInUse()
        val root = window?.root
            ?: return@withContext Screen(app = "", appName = "", title = "", size.x, size.y, labels = emptyList())

        val page = Collector(size).apply { collect(root, row = null, tappable = false) }
        if (AppGuard.isUpiPinPage(page.labels)) return@withContext null

        val app = root.packageName?.toString().orEmpty()
        val title = window.title?.toString().orEmpty()
        // A row that only leads to such a page can be pressed, so it is no heading, and the list that it is in stays readable.
        val headings = page.labels.filterNot { it.tappable }.map { it.text } + title
        if (AppGuard.isSensitiveSettingsPage(app, headings, settingsApps)) return@withContext null

        Screen(
            app = app,
            appName = appName(app),
            title = AppGuard.hideCodes(title),
            width = size.x,
            height = size.y,
            labels = page.labels,
            canScrollDown = page.canScrollDown,
            canScrollUp = page.canScrollUp,
            isSettings = AppGuard.isSettingsApp(app, settingsApps),
            deviceState = deviceState(),
        )
    }

    /**
     * Adds the picture to a screen that was just read. If the screen moved while the picture was
     * being taken, it is read again, so that the numbers on the picture match the labels.
     * Null when something that we must not look at opened meanwhile.
     */
    suspend fun withPicture(screen: Screen): Screen? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return screen

        var before = screen
        repeat(LOOKS) { look ->
            val picture = capture()
            val after = read() ?: return null
            if (picture == null) return after
            if (after.digest == before.digest || look == LOOKS - 1) {
                return after.copy(screenshot = numbered(picture, after))
            }
            before = after
        }
        return before
    }

    /** Where to draw the ring for [label] right now, or null if it is not on screen any more. */
    suspend fun locate(label: Label): Rect? = withContext(Dispatchers.Default) {
        // Lists reuse their rows, so the same node may hold another name after scrolling.
        if (!label.node.refresh() || !isSameName(label.text, textOf(label.node), label.role)) return@withContext null
        if (!label.press.refresh() || (!label.press.isVisibleToUser && knobOf(label.press) == null)) return@withContext null
        if (windowInUse()?.id != label.press.windowId) return@withContext null
        Rect().also(label.press::getBoundsInScreen).takeUnless { it.isEmpty }
    }

    // --- Windows ---

    private fun appWindows() = service.windows.filter {
        it.type == AccessibilityWindowInfo.TYPE_APPLICATION || it.type == AccessibilityWindowInfo.TYPE_SYSTEM
    }

    /** Our own button never takes focus, so the focused window is the one the person is using. */
    private fun windowInUse(): AccessibilityWindowInfo? {
        val windows = appWindows()
        return windows.firstOrNull { it.isFocused }
            ?: windows.firstOrNull {
                it.type == AccessibilityWindowInfo.TYPE_APPLICATION && !it.isInPictureInPictureMode
            }
    }

    /** Where the keyboard is, or null when it is closed. */
    fun keyboard(): Rect? = service.windows
        .firstOrNull { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
        ?.let { Rect().also(it::getBoundsInScreen) }
        ?.takeUnless { it.isEmpty }

    private fun appName(packageName: String): String = runCatching {
        val packages = service.packageManager
        packages.getApplicationLabel(packages.getApplicationInfo(packageName, 0)).toString()
    }.getOrDefault("")

    // --- Labels ---

    /**
     * Everything that is pressed as one thing becomes one label. A chat row is the chat's name with
     * the last message in [Label.more], so that a name in the message is not taken for the chat.
     */
    private inner class Collector(private val size: Point) {
        val labels = ArrayList<Label>()

        /** What scrolls up and down. What is inside of something comes after it. */
        private val lists = ArrayList<ScrollList>()
        val canScrollDown get() = lists.filterIndexed(::isMain).any { it.down }
        val canScrollUp get() = lists.filterIndexed(::isMain).any { it.up }

        /** [row] is the nearest row or button around [node], and [tappable] is true inside anything that can be tapped. */
        fun collect(node: AccessibilityNodeInfo, row: Row?, tappable: Boolean) {
            val knob = knobOf(node)
            if ((!node.isVisibleToUser && knob == null) || labels.size >= MAX_LABELS) return

            val box = Rect().also(node::getBoundsInScreen)
            // A slider is dragged and not pressed, so many apps do not call it clickable. It is a thing of its own.
            val isSlider = isSlider(node)
            // Half the screen is not a button, even if the app says so. Then its texts stay separate.
            val isRow = !box.isEmpty && (isSlider || (node.isClickable && isSmall(box)))
            val mine = if (isRow) Row(node, box, inside = row, knob) else row
            val start = labels.size
            if (!isSlider && node.isScrollable && !isSideways(node)) {
                val actions = node.actionList
                lists += ScrollList(
                    box,
                    down = AccessibilityAction.ACTION_SCROLL_FORWARD in actions,
                    up = AccessibilityAction.ACTION_SCROLL_BACKWARD in actions,
                )
            }

            val text = textOf(node)
            if (mine != null) {
                mine.add(node, text)
                if (knob != null) mine.addKnob(knob)
            } else if (text.isNotEmpty() && !box.isEmpty) {
                labels += Label(text, emptyList(), roleOf(node), tappable || node.isClickable, box, node, node, stateOf(node))
            }
            // The knob is the slider itself once more.
            if (knob == null) for (i in 0 until node.childCount) {
                node.getChild(i)?.let { collect(it, mine, tappable || node.isClickable) }
            }

            // A row without any text is an icon. The picture still shows what it is, so it gets a number
            // too, unless it only wraps buttons of its own.
            if (isRow && (isSlider || mine!!.name != null || labels.size == start)) labels.add(start, mine!!.label())
        }

        /**
         * False for something that mostly holds another list. In the settings that only folds the title away,
         * and says that it can go up although the list is at its top.
         */
        private fun isMain(index: Int, list: ScrollList) = lists.drop(index + 1).none {
            list.box.contains(it.box) && area(it.box) * 2 > area(list.box)
        }

        /** Tabs and rows of pictures scroll forward too, but to the right. */
        private fun isSideways(node: AccessibilityNodeInfo): Boolean {
            val actions = node.actionList
            if (AccessibilityAction.ACTION_SCROLL_DOWN in actions || AccessibilityAction.ACTION_SCROLL_UP in actions) return false
            val type = typeOf(node)
            return AccessibilityAction.ACTION_SCROLL_RIGHT in actions || AccessibilityAction.ACTION_SCROLL_LEFT in actions ||
                "Pager" in type || "Horizontal" in type ||
                node.collectionInfo?.let { it.rowCount == 1 && it.columnCount > 1 } == true
        }

        private fun isSmall(box: Rect) = area(box) < size.x.toLong() * size.y / 4
    }

    private class ScrollList(val box: Rect, val down: Boolean, val up: Boolean)

    private fun area(box: Rect) = box.width().toLong() * box.height()

    /** Gathers the texts of one thing that can be pressed or dragged. The first one is its name. [inside] is the row around it. */
    private inner class Row(
        private val node: AccessibilityNodeInfo,
        private val box: Rect,
        private val inside: Row?,
        knob: AccessibilityNodeInfo?,
    ) {
        var name: Pair<AccessibilityNodeInfo, String>? = null
            private set
        private val more = LinkedHashSet<String>()
        private var state = ""
        private var range: ValueRange? = null

        init {
            if (isSlider(node)) {
                range = rangeOf(knob ?: node)
                inside?.range = inside?.range ?: range
            }
        }

        fun add(part: AccessibilityNodeInfo, text: String) {
            when {
                text.isEmpty() -> Unit
                name == null -> name = part to text
                text != name?.second -> more += text // Many buttons repeat their name on the text inside.
            }
            // A tick or a switch inside the row often has no text of its own.
            @Suppress("DEPRECATION") // The replacement needs Android 16.
            if (part !== node && part.isCheckable && text.isEmpty()) more += if (part.isChecked) "on" else "off"
            if (part.isSelected) more += "selected"
            // The row's own words come first, because it is the first part. Then those of a switch inside it.
            if (state.isEmpty()) state = stateOf(part)
        }

        /** The slider usually says all of it itself. What it leaves out may be on its knob. */
        fun addKnob(knob: AccessibilityNodeInfo) {
            if (name == null) name = textOf(knob).takeIf { it.isNotEmpty() }?.let { knob to it }
            if (state.isEmpty()) state = stateOf(knob)
        }

        fun label(): Label {
            val role = roleOf(node).let { if (it == "text" || it == "image") "button" else it }
            // The name of a slider is often only in the row around it.
            val name = name ?: inside?.name?.takeIf { role == "slider" }
            return Label(name?.second.orEmpty(), more.toList(), role, tappable = true, box, name?.first ?: node, node, state, range)
        }
    }

    private fun textOf(node: AccessibilityNodeInfo): String {
        if (node.isPassword) return ""
        val raw = node.text?.takeIf { it.isNotBlank() }
            ?: node.contentDescription?.takeIf { it.isNotBlank() }
            ?: node.hintText
            ?: return ""
        val text = AppGuard.hideCodes(raw.toString().trim().take(MAX_TEXT))
        @Suppress("DEPRECATION") // The replacement needs Android 16.
        return if (node.isCheckable) "$text (${if (node.isChecked) "on" else "off"})" else text
    }

    /** What the app says about how it is set, such as "On", "50%" or "Large". */
    private fun stateOf(node: AccessibilityNodeInfo): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || node.isPassword) return ""
        return AppGuard.hideCodes(node.stateDescription?.toString().orEmpty().trim().take(MAX_TEXT))
    }

    /** Null if the app gives no real numbers, for example while something loads. */
    private fun rangeOf(node: AccessibilityNodeInfo): ValueRange? = node.rangeInfo
        ?.let { ValueRange(it.min, it.max, it.current) }
        ?.takeIf { it.min.isFinite() && it.max.isFinite() && it.current.isFinite() && it.max > it.min }

    private fun isSlider(node: AccessibilityNodeInfo): Boolean {
        val actions = node.actionList
        return isDraggable(
            typeOf(node),
            hasRange = node.rangeInfo != null,
            canSet = AccessibilityAction.ACTION_SET_PROGRESS in actions,
            canStep = AccessibilityAction.ACTION_SCROLL_FORWARD in actions || AccessibilityAction.ACTION_SCROLL_BACKWARD in actions,
        )
    }

    /**
     * The newer sliders from Google say that they cannot be seen, and that only the knob on them can. The
     * knob knows the numbers. The slider is the better thing to point at, because the knob moves along it.
     */
    private fun knobOf(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (node.isVisibleToUser || !isSlider(node)) return null
        return (0 until node.childCount).firstNotNullOfOrNull { i ->
            node.getChild(i)?.takeIf { it.isVisibleToUser && isSlider(it) }
        }
    }

    private fun typeOf(node: AccessibilityNodeInfo) = node.className?.toString().orEmpty().substringAfterLast('.')

    private fun roleOf(node: AccessibilityNodeInfo): String {
        val type = typeOf(node)
        return when {
            node.isEditable -> "input"
            isSlider(node) -> "slider"
            node.isCheckable -> "switch"
            "Button" in type -> "button"
            "Image" in type -> if (node.isClickable) "button" else "image"
            else -> "text"
        }
    }

    // --- Picture ---

    /**
     * A smaller base64 JPEG with a box and a number on each tappable label, for the model to point with.
     * The box matters. With only a number, the model took the next icon's number for the video icon's.
     */
    private suspend fun numbered(full: Bitmap, screen: Screen): String = withContext(Dispatchers.Default) {
        val factor = minOf(1f, MAX_SCREENSHOT_SIDE / maxOf(full.width, full.height).toFloat())
        val small = Bitmap.createBitmap(
            (full.width * factor).toInt(), (full.height * factor).toInt(), Bitmap.Config.ARGB_8888,
        )
        val canvas = Canvas(small)
        val whole = RectF(0f, 0f, small.width.toFloat(), small.height.toFloat())
        canvas.drawBitmap(full, null, whole, Paint(Paint.FILTER_BITMAP_FLAG))

        val letters = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            typeface = Typeface.DEFAULT_BOLD
            textSize = maxOf(small.width, small.height) / 72f
        }
        val fill = Paint().apply { color = Color.YELLOW }
        val edge = Paint().apply { style = Paint.Style.STROKE }
        val outline = Paint().apply {
            style = Paint.Style.STROKE
            color = Color.MAGENTA
            strokeWidth = 2f
        }
        val pad = letters.textSize / 4
        val height = letters.textSize + pad

        screen.labels.forEachIndexed { index, label ->
            if (!label.tappable) return@forEachIndexed
            val box = RectF(
                label.box.left * whole.right / screen.width, label.box.top * whole.bottom / screen.height,
                label.box.right * whole.right / screen.width, label.box.bottom * whole.bottom / screen.height,
            )
            box.inset(1f, 1f) // So that two items side by side keep separate lines.
            canvas.drawRect(box, outline)

            val number = "${index + 1}"
            val width = letters.measureText(number) + 2 * pad
            val x = box.left.coerceIn(0f, whole.right - width)
            val y = (box.top - height / 2).coerceIn(0f, whole.bottom - height)
            canvas.drawRect(x, y, x + width, y + height, fill)
            canvas.drawRect(x, y, x + width, y + height, edge)
            canvas.drawText(number, x + pad, y + letters.textSize, letters)
        }

        val jpeg = ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, 70, it) }
        Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP)
    }

    /** The whole screen without Madad's card and ring, or null if the app forbids it. */
    @RequiresApi(Build.VERSION_CODES.R)
    private suspend fun capture(): Bitmap? {
        // From Android 14 the app's own window can be pictured, without anything that floats over it.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val size = service.displaySize()
            val window = windowInUse()?.takeIf {
                Rect().also(it::getBoundsInScreen) == Rect(0, 0, size.x, size.y)
            }
            if (window != null) take { service.takeScreenshotOfWindow(window.id, service.mainExecutor, it) }?.let { return it }
        }
        veil(true)
        try {
            delay(VEILED)
            return take { service.takeScreenshot(Display.DEFAULT_DISPLAY, service.mainExecutor, it) }
        } finally {
            veil(false)
        }
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private suspend fun take(ask: (TakeScreenshotCallback) -> Unit): Bitmap? {
        repeat(3) {
            val (picture, error) = takeOnce(ask)
            if (error != AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) return picture
            delay(400) // Android allows only so many pictures per second.
        }
        return null
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private suspend fun takeOnce(ask: (TakeScreenshotCallback) -> Unit): Pair<Bitmap?, Int> =
        suspendCancellableCoroutine { waiting ->
            ask(object : TakeScreenshotCallback {
                override fun onSuccess(result: ScreenshotResult) {
                    val bitmap = result.hardwareBuffer.use { buffer ->
                        Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false)
                    }
                    waiting.resume(bitmap to 0)
                }

                override fun onFailure(errorCode: Int) {
                    Log.w(TAG, "Screenshot failed with code $errorCode")
                    waiting.resume(null to errorCode)
                }
            })
        }

    private companion object {
        const val MAX_LABELS = 150
        const val MAX_TEXT = 1200 // A long bank SMS fits.
        const val MAX_SCREENSHOT_SIDE = 1280
        const val LOOKS = 2
        const val VEILED = 80L // Until the card and the ring are really off the screen.
    }
}
