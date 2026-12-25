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
import android.view.accessibility.AccessibilityWindowInfo
import androidx.annotation.RequiresApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume

/**
 * Reads what is on screen, and takes its picture. It never performs an action on anything.
 * [veil] takes Madad's own card and ring off the screen for a moment, and puts them back.
 */
class ScreenReader(private val service: AccessibilityService, private val veil: (on: Boolean) -> Unit) {

    /** The screen, or null when a banking or UPI app is open and we must not look. */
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

        val labels = Collector(size).apply { collect(root, row = null, tappable = false) }.labels
        if (AppGuard.isUpiPinPage(labels)) return@withContext null

        val app = root.packageName?.toString().orEmpty()
        Screen(
            app = app,
            appName = appName(app),
            title = AppGuard.hideCodes(window.title?.toString().orEmpty()),
            width = size.x,
            height = size.y,
            labels = labels,
        )
    }

    /**
     * Adds the picture to a screen that was just read. If the screen moved while the picture was
     * being taken, it is read again, so that the numbers on the picture match the labels.
     * Null when a banking or UPI app opened meanwhile.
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
        if (!label.node.refresh() || textOf(label.node) != label.text) return@withContext null
        if (!label.press.refresh() || !label.press.isVisibleToUser) return@withContext null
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

        /** [row] is the nearest row or button around [node], and [tappable] is true inside anything that can be tapped. */
        fun collect(node: AccessibilityNodeInfo, row: Row?, tappable: Boolean) {
            if (!node.isVisibleToUser || labels.size >= MAX_LABELS) return

            val box = Rect().also(node::getBoundsInScreen)
            // Half the screen is not a button, even if the app says so. Then its texts stay separate.
            val isRow = node.isClickable && isSmall(box) && !box.isEmpty
            val mine = if (isRow) Row(node, box) else row
            val start = labels.size

            val text = textOf(node)
            if (mine != null) {
                mine.add(node, text)
            } else if (text.isNotEmpty() && !box.isEmpty) {
                labels += Label(text, emptyList(), roleOf(node), tappable || node.isClickable, box, node, node)
            }
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { collect(it, mine, tappable || node.isClickable) }
            }

            // A row without any text is an icon. The picture still shows what it is, so it gets a number
            // too, unless it only wraps buttons of its own.
            if (isRow && (mine!!.name != null || labels.size == start)) labels.add(start, mine.label())
        }

        private fun isSmall(box: Rect) =
            box.width().toLong() * box.height() < size.x.toLong() * size.y / 4
    }

    /** Gathers the texts of one thing that can be pressed. The first one is its name. */
    private inner class Row(private val node: AccessibilityNodeInfo, private val box: Rect) {
        var name: Pair<AccessibilityNodeInfo, String>? = null
            private set
        private val more = LinkedHashSet<String>()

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
        }

        fun label(): Label {
            val role = roleOf(node).let { if (it == "text" || it == "image") "button" else it }
            return Label(name?.second.orEmpty(), more.toList(), role, tappable = true, box, name?.first ?: node, node)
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

    private fun roleOf(node: AccessibilityNodeInfo): String {
        val type = node.className?.toString().orEmpty().substringAfterLast('.')
        return when {
            node.isEditable -> "input"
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
