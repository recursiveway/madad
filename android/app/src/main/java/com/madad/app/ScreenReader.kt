package com.madad.app

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.accessibilityservice.AccessibilityService.TakeScreenshotCallback
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.util.Base64
import android.util.Log
import android.view.Display
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import androidx.annotation.RequiresApi
import androidx.core.graphics.scale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume

/** Reads the text and button names on screen. It never performs an action on them. */
class ScreenReader(private val service: AccessibilityService) {

    /** The screen, or null when a banking or UPI app is open and we must not look. */
    suspend fun read(): Screen? = withContext(Dispatchers.Default) {
        val windows = service.windows.filter {
            it.type == AccessibilityWindowInfo.TYPE_APPLICATION || it.type == AccessibilityWindowInfo.TYPE_SYSTEM
        }
        val roots = windows.mapNotNull { window -> window.root?.let { window to it } }

        // Check every window, because in split screen a banking app can sit beside the one in use.
        for ((_, root) in roots) {
            val app = root.packageName?.toString().orEmpty()
            if (AppGuard.isMoneyApp(app, appName(app))) return@withContext null
        }

        // Our own button never takes focus, so the focused window is the one the person is using.
        val (window, root) = roots.firstOrNull { (window, _) -> window.isFocused }
            ?: roots.firstOrNull { (window, _) ->
                window.type == AccessibilityWindowInfo.TYPE_APPLICATION && !window.isInPictureInPictureMode
            }
            ?: return@withContext Screen(app = "", appName = "", title = "", labels = emptyList())

        val labels = LinkedHashSet<Label>()
        collect(root, parentTappable = false, labels)
        if (AppGuard.isUpiPinPage(labels.toList())) return@withContext null

        val app = root.packageName?.toString().orEmpty()
        Screen(
            app = app,
            appName = appName(app),
            title = AppGuard.hideCodes(window.title?.toString().orEmpty()),
            labels = labels.toList(),
        )
    }

    private fun collect(node: AccessibilityNodeInfo, parentTappable: Boolean, into: MutableSet<Label>) {
        if (!node.isVisibleToUser || into.size >= MAX_LABELS) return

        val tappable = parentTappable || node.isClickable
        val text = textOf(node)
        if (text.isNotEmpty()) {
            val bounds = Rect().also(node::getBoundsInScreen)
            if (!bounds.isEmpty) into += Label(text, roleOf(node), placeOf(bounds), tappable)
        }
        for (i in 0 until node.childCount) {
            node.getChild(i)?.let { collect(it, tappable, into) }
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

    private fun placeOf(bounds: Rect): String {
        val screen = service.resources.displayMetrics
        val row = when (bounds.centerY() * 3 / screen.heightPixels.coerceAtLeast(1)) {
            0 -> "top"
            1 -> "middle"
            else -> "bottom"
        }
        val column = when (bounds.centerX() * 3 / screen.widthPixels.coerceAtLeast(1)) {
            0 -> "left"
            1 -> "centre"
            else -> "right"
        }
        return "$row $column"
    }

    private fun appName(packageName: String): String = runCatching {
        val packages = service.packageManager
        packages.getApplicationLabel(packages.getApplicationInfo(packageName, 0)).toString()
    }.getOrDefault("")

    /** A base64 JPEG of the screen, or null if the phone is too old or the app forbids it. */
    suspend fun screenshot(): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        val full = capture() ?: return null
        // The screen may have changed to a banking app while the picture was being taken.
        if (read() == null) return null

        return withContext(Dispatchers.Default) {
            val factor = minOf(1f, MAX_SCREENSHOT_SIDE / maxOf(full.width, full.height).toFloat())
            val small = full.scale((full.width * factor).toInt(), (full.height * factor).toInt())
            val jpeg = ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, 75, it) }
            Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP)
        }
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private suspend fun capture(): Bitmap? = suspendCancellableCoroutine { waiting ->
        service.takeScreenshot(
            Display.DEFAULT_DISPLAY,
            service.mainExecutor,
            object : TakeScreenshotCallback {
                override fun onSuccess(result: ScreenshotResult) {
                    val bitmap = result.hardwareBuffer.use { buffer ->
                        Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false)
                    }
                    waiting.resume(bitmap)
                }

                override fun onFailure(errorCode: Int) {
                    Log.w(TAG, "Screenshot failed with code $errorCode")
                    waiting.resume(null)
                }
            },
        )
    }

    private companion object {
        const val MAX_LABELS = 150
        const val MAX_TEXT = 1200 // A long bank SMS fits.
        const val MAX_SCREENSHOT_SIDE = 1280
    }
}
