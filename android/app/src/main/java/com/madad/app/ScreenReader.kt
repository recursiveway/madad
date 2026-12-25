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
import android.hardware.display.DisplayManager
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

/** Reads what is on screen, and takes its picture. It never performs an action on anything. */
class ScreenReader(private val service: AccessibilityService) {

    /** The screen, or null when a banking or UPI app is open and we must not look. */
    suspend fun read(): Screen? = withContext(Dispatchers.Default) {
        // Check every window, because in split screen a banking app can sit beside the one in use.
        for (window in appWindows()) {
            val app = window.root?.packageName?.toString().orEmpty()
            if (AppGuard.isMoneyApp(app, appName(app))) return@withContext null
        }

        val size = displaySize()
        val window = windowInUse()
        val root = window?.root
            ?: return@withContext Screen(app = "", appName = "", title = "", size.x, size.y, labels = emptyList())

        val labels = Collector(size).apply { collect(root, press = null, parentText = "") }.labels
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

    /** The whole display with its system bars, which is what node positions are measured on. */
    private fun displaySize(): Point {
        val display = service.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)
        @Suppress("DEPRECATION") // The replacement needs Android 11.
        return Point().also(display::getRealSize)
    }

    private fun appName(packageName: String): String = runCatching {
        val packages = service.packageManager
        packages.getApplicationLabel(packages.getApplicationInfo(packageName, 0)).toString()
    }.getOrDefault("")

    // --- Labels ---

    private inner class Collector(private val size: Point) {
        val labels = ArrayList<Label>()

        /** [press] is the nearest row or button around [node] that can be tapped. */
        fun collect(node: AccessibilityNodeInfo, press: AccessibilityNodeInfo?, parentText: String) {
            if (!node.isVisibleToUser || labels.size >= MAX_LABELS) return

            val box = Rect().also(node::getBoundsInScreen)
            val tappable = press != null || node.isClickable
            // A ring around half the screen points at nothing, so then the item itself gets it.
            val target = if (node.isClickable && isSmall(box)) node else press?.takeIf { isSmall(boxOf(it)) } ?: node
            val text = textOf(node)
            // Many buttons repeat their own name on the text inside them.
            if (text.isNotEmpty() && text != parentText && !box.isEmpty) {
                labels += Label(text, roleOf(node), tappable, box, node, target)
            }

            val before = labels.size
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let {
                    collect(it, if (node.isClickable) node else press, text.ifEmpty { parentText })
                }
            }
            // Nothing in it has a name. The picture still shows what it is, so give it a number.
            if (node.isClickable && text.isEmpty() && labels.size == before && isSmall(box) && !box.isEmpty) {
                val role = roleOf(node).let { if (it == "text" || it == "image") "button" else it }
                labels += Label("", role, tappable = true, box, node, node)
            }
        }

        private fun boxOf(node: AccessibilityNodeInfo) = Rect().also(node::getBoundsInScreen)

        private fun isSmall(box: Rect) =
            box.width().toLong() * box.height() < size.x.toLong() * size.y / 4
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

    /** The whole screen, or null if the app forbids it. */
    @RequiresApi(Build.VERSION_CODES.R)
    private suspend fun capture(): Bitmap? {
        repeat(3) {
            val (picture, error) = captureOnce()
            if (error != AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) return picture
            delay(400) // Android allows only so many pictures per second.
        }
        return null
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private suspend fun captureOnce(): Pair<Bitmap?, Int> = suspendCancellableCoroutine { waiting ->
        service.takeScreenshot(
            Display.DEFAULT_DISPLAY,
            service.mainExecutor,
            object : TakeScreenshotCallback {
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
            },
        )
    }

    private companion object {
        const val MAX_LABELS = 150
        const val MAX_TEXT = 1200 // A long bank SMS fits.
        const val MAX_SCREENSHOT_SIDE = 1280
        const val LOOKS = 2
    }
}
