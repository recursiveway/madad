package com.madad.app

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityService.GestureResultCallback
import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.accessibilityservice.AccessibilityService.TakeScreenshotCallback
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Point
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Region
import android.graphics.RegionIterator
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.text.InputType
import android.util.Base64
import android.util.Log
import android.view.Display
import android.view.inputmethod.EditorInfo
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import android.view.accessibility.AccessibilityWindowInfo
import androidx.annotation.RequiresApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume

private val VALUE = Regex("[\\d.,%\\s]+")
private val PERCENT_TEXT = Regex("""(\d{1,3})\s*%""")

/** Parses a percentage (0..100) from slider state/label strings such as "46%" or "Brightness, 75%". */
internal fun parseSliderPercent(vararg texts: String): Int? = texts
    .firstNotNullOfOrNull { text -> PERCENT_TEXT.find(text)?.groupValues?.getOrNull(1)?.toIntOrNull() }
    ?.takeIf { it in 0..100 }

/** Computes the target value within [min]..[max] for a slider move by explicit [percent] (0..100) or +/- 25% step. */
internal fun computeSlideTarget(min: Float, max: Float, current: Float, direction: String, percent: Int?): Float {
    if (max <= min) return current
    val span = max - min
    return when {
        percent != null -> min + span * (percent.coerceIn(0, 100) / 100f)
        direction == "left" -> (current - span * 0.25f).coerceAtLeast(min)
        else -> (current + span * 0.25f).coerceAtMost(max)
    }.coerceIn(min, max)
}

/**
 * True if a thing that was called [was] is still the same one, now that it is called [now]. Some sliders have
 * their value in their name, and it changes under the finger, so for those the numbers do not count. A box to
 * write in is called by what is in it, so its name says nothing.
 */
internal fun isSameName(was: String, now: String, role: String): Boolean = when (role) {
    "input" -> true
    "slider" -> was.replace(VALUE, "") == now.replace(VALUE, "")
    else -> was == now
}

/** Text of any kind, but no password, number, phone number, date or e-mail address. */
internal fun isPlainText(inputType: Int): Boolean {
    val kind = inputType and InputType.TYPE_MASK_CLASS
    // Some apps leave it out, and then only the name of the box can tell.
    if (kind == InputType.TYPE_NULL) return true
    return kind == InputType.TYPE_CLASS_TEXT && (inputType and InputType.TYPE_MASK_VARIATION) !in listOf(
        InputType.TYPE_TEXT_VARIATION_PASSWORD, InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD, InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
        InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS, InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS,
    )
}

/**
 * Where the picture is between the bar at the top and the buttons at the bottom, from 0 to 1000 down the screen. [buttons]
 * are the tops and bottoms of what can be pressed. The clock and the date of a photo were taken for a part of the paper.
 */
internal fun betweenBars(buttons: List<IntRange>): Pair<Int, Int> =
    (buttons.map { it.last }.filter { it in 1..BAR }.maxOrNull() ?: 0) to
        (buttons.map { it.first }.filter { it in 1000 - BAR..999 }.minOrNull() ?: 1000)

private const val BAR = 150

/** [names] without those that are only what is written in the box, [content]. In a label, codes in it are hidden already. */
internal fun withoutContent(names: List<String>, content: String): List<String> {
    if (content.isBlank() || AppGuard.isPlaceholder(content)) return names
    val written = listOf(content, AppGuard.hideCodes(content))
    return names.filterNot { name -> name.isNotBlank() && written.any { it.contains(name.trim(), ignoreCase = true) } }
}

/**
 * True if the cursor is in the box that Madad touched, or in the one that this opened: a search page often has its real box
 * somewhere else than the bar that led there. A cursor that was elsewhere before the touch and still is there belongs to
 * another box. In a ride app only the place counts, because the box for where they are is right above the one for where they go.
 */
internal fun isRightCursor(isAtBox: Boolean, hasMoved: Boolean, isRideApp: Boolean): Boolean = isAtBox || (hasMoved && !isRideApp)

/**
 * Something to drag, going by its class name, whether it has a range, and what can be done with it. A loading
 * bar, a bar that shows the free storage and the stars of a rating have a range too, but nobody drags those.
 */
internal fun isDraggable(type: String, hasRange: Boolean, canSet: Boolean, canStep: Boolean): Boolean =
    "SeekBar" in type || "Slider" in type || canSet || (hasRange && canStep && "Bar" !in type)

/**
 * Reads what is on screen, and takes its picture. It presses nothing. The only thing that it ever changes in an app
 * is the text of a search or place box, in [write], after they allowed it.
 * [deviceState] says how the phone is set at that moment.
 * [veil] takes Madad's own card and ring off the screen for a moment, and puts them back.
 */
/** Exact identity of a risky UI element the user approved under the orange ring. */
data class ApprovedRisky(val app: String, val text: String, val role: String, val box: Rect) {
    /** True when the candidate on screen is still the exact same app and control that was approved. */
    fun matches(app: String, text: String, role: String, box: Rect): Boolean {
        if (this.app != app || this.text != text || this.role != role) return false
        if (this.text.isNotEmpty()) return true
        return kotlin.math.abs(this.box.left - box.left) < 60 &&
            kotlin.math.abs(this.box.top - box.top) < 60 &&
            kotlin.math.abs(this.box.right - box.right) < 60 &&
            kotlin.math.abs(this.box.bottom - box.bottom) < 60
    }
}

/** Short same-app window after approving a non-hard-risky commit (e.g. ride booking / call) so follow-up steps aren't blocked. */
data class ApprovedCommit(val app: String, val expiresAt: Long) {
    fun matches(app: String, now: Long): Boolean = this.app == app && now < expiresAt
}

class ScreenReader(
    private val service: AccessibilityService,
    private val deviceState: () -> DeviceState,
    private val veil: (on: Boolean) -> Unit,
    /** Lets Madad's own gestures through its windows. True if one of these has caught a gesture since the last call. */
    private val passTouches: (on: Boolean) -> Boolean = { false },
) {
    private val settingsApps by lazy { SettingDestination.settingsApps(service) }
    private val keyguard by lazy { service.getSystemService(KeyguardManager::class.java) }

    /** Timestamp of the last system screenshot call so we avoid hitting Android's ~1s rate-limit error. */
    @Volatile
    private var lastCaptureAt = 0L

    /** True while the lock screen / PIN keypad is active. Madad never reads, screenshots, or swipes it. */
    fun isLocked(): Boolean = keyguard?.isKeyguardLocked == true

    /**
     * Lightweight window guard (~1-2ms): checks lock screen and banking/UPI windows without clearing
     * the accessibility cache or walking the node tree.
     */
    suspend fun isBlockedWindow(): Boolean = withContext(Dispatchers.Default) {
        if (isLocked()) return@withContext true
        for (window in appWindows()) {
            val app = window.root?.packageName?.toString().orEmpty()
            if (AppGuard.isMoneyApp(app, appName(app))) return@withContext true
        }
        false
    }

    /** The screen, or null when we must not look: while locked, at a banking/UPI app, or at a sensitive settings page. */
    suspend fun read(includeDeviceState: Boolean = true): Screen? = withContext(Dispatchers.Default) {
        if (isLocked()) return@withContext null
        // Check every window, because in split screen a banking app can sit beside the one in use.
        for (window in appWindows()) {
            val app = window.root?.packageName?.toString().orEmpty()
            if (AppGuard.isMoneyApp(app, appName(app))) return@withContext null
        }

        val size = service.displaySize()
        val window = windowInUse()
        val root = window?.let(::freshRoot)
            ?: return@withContext Screen(app = "", appName = "", title = "", size.x, size.y, labels = emptyList())

        val app = root.packageName?.toString().orEmpty()
        val page = Collector(size, app).apply { collect(root, row = null, tappable = false) }
        val popups = popupsOver(window).mapNotNull(::freshRoot)
            .flatMap { popup -> Collector(size, app).apply { collect(popup, row = null, tappable = false) }.labels }
        val labels = page.labels + popups
        if (AppGuard.isUpiPinPage(labels)) return@withContext null

        val title = window.title?.toString().orEmpty()
        // A row that only leads to such a page can be pressed, so it is no heading, and the list that it is in stays readable.
        val headings = labels.filterNot { it.tappable }.map { it.text } + title
        if (AppGuard.isSensitiveSettingsPage(app, headings, settingsApps)) return@withContext null

        val inSettings = AppGuard.isSettingsApp(app, settingsApps)
        Screen(
            app = app,
            appName = appName(app),
            title = AppGuard.hideCodes(title),
            width = size.x,
            height = size.y,
            labels = labels,
            canScrollDown = page.canScrollDown,
            canScrollUp = page.canScrollUp,
            isSettings = inSettings,
            deviceState = if (includeDeviceState || inSettings || app == "com.android.systemui") deviceState() else null,
        )
    }

    /**
     * Reads the screen, captures its picture, and verifies the screen did not move during capture so the
     * drawn number tags stay aligned with the labels. Checks UPI PIN / sensitive pages before capturing.
     */
    suspend fun readWithPicture(includeDeviceState: Boolean = true): Screen? {
        val before = read(includeDeviceState = false) ?: return null
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return if (includeDeviceState && before.deviceState == null) read(includeDeviceState = true) else before
        }
        return captureAligned(before, includeDeviceState)
    }

    /**
     * With a picture in which small print can be read, such as that of a photo in the gallery, and nothing drawn on it.
     * [read] refuses the same screens as always, before and after the picture is taken.
     */
    suspend fun readWithSharpPicture(): Screen? {
        val before = read(includeDeviceState = false) ?: return null
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return before
        val picture = capture() ?: return before
        try {
            if (read(includeDeviceState = false) == null) return null
            return withContext(Dispatchers.Default) {
                val (top, bottom) = betweenBars(before.labels.filter { it.tappable }.map { it.box.top * 1000 / before.height.coerceAtLeast(1)..it.box.bottom * 1000 / before.height.coerceAtLeast(1) })
                val y = picture.height * top / 1000
                val middle = Bitmap.createBitmap(picture, 0, y, picture.width, picture.height * bottom / 1000 - y)
                before.copy(screenshot = jpeg(middle, SHARP_QUALITY), isSharp = true, screenshotHalves = halvesOf(middle))
            }
        } finally {
            picture.recycle()
        }
    }

    /** Document AI read the small print of a full page much better in two halves, twice as large. A line in the middle is in both. */
    private fun halvesOf(picture: Bitmap): List<String> {
        val (middle, overlap) = picture.height / 2 to picture.height / 30
        val larger = Matrix().apply { setScale(2f, 2f) }
        return listOf(0 to middle + overlap, middle - overlap to picture.height).map { (from, to) ->
            val half = Bitmap.createBitmap(picture, 0, from, picture.width, to - from, larger, true)
            jpeg(half, HALF_QUALITY).also { half.recycle() }
        }
    }

    private fun jpeg(picture: Bitmap, quality: Int): String = Base64.encodeToString(
        ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray(), Base64.NO_WRAP,
    )

    /**
     * Adds the picture to a screen that was just read (e.g. after a digest check), verifying that the
     * screen stayed still during capture so boxes and labels match.
     */
    suspend fun withPicture(screen: Screen): Screen? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return screen
        return captureAligned(screen, includeDeviceState = screen.isSettings || screen.deviceState != null)
    }

    private suspend fun captureAligned(initial: Screen, includeDeviceState: Boolean): Screen? {
        var before = initial
        repeat(LOOKS) { look ->
            val picture = capture()
            val after = read(includeDeviceState = includeDeviceState) ?: run {
                picture?.recycle()
                return null
            }
            if (picture == null) return after
            if (after.digest == before.digest || look == LOOKS - 1) {
                return try {
                    after.copy(screenshot = numbered(picture, after))
                } finally {
                    picture.recycle()
                }
            }
            // The screen moved while capturing; discard the misaligned bitmap and let it settle before retrying once.
            picture.recycle()
            before = after
            delay(SETTLE_RETRY_MS)
        }
        return before
    }

    /** Where to draw the ring for [label] right now, or null if it is not on screen any more. */
    suspend fun locate(label: Label): Rect? = withContext(Dispatchers.Default) {
        // Lists reuse their rows, so the same node may hold another name after scrolling.
        if (!label.node.refresh() || !isSameName(label.text, textOf(label.node), label.role)) return@withContext null
        if (!label.press.refresh() || (!label.press.isVisibleToUser && knobOf(label.press) == null)) return@withContext null
        val window = windowInUse() ?: return@withContext null
        if (label.press.windowId != window.id && popupsOver(window).none { it.id == label.press.windowId }) return@withContext null
        Rect().also(label.press::getBoundsInScreen).takeUnless { it.isEmpty }
    }

    /**
     * Puts [text] into the box [label], and returns whether it really is there. It does not press search or send:
     * they do that. The caller makes sure that they allowed exactly this text. Everything else is checked here
     * again, because the box may have changed since the screen was read.
     */
    suspend fun write(label: Label, text: String): Boolean = withContext(Dispatchers.Default) {
        if (!AppGuard.isWritable(text) || read() == null) return@withContext false
        val box = label.press
        if (!box.refresh() || !box.isVisibleToUser || windowInUse()?.id != box.windowId) return@withContext false
        if (!mayWriteIn(box, box.packageName?.toString().orEmpty())) return@withContext false

        // Many apps look for places only while the cursor is in the box.
        if (!box.isFocused) box.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val words = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }
        if (!box.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, words)) return@withContext false
        repeat(WRITE_LOOKS) {
            delay(WRITING)
            if (box.refresh() && box.text?.contains(text) == true) return@withContext true
        }
        false
    }

    /** True for standard EditText nodes as well as custom/Compose inputs that accept ACTION_SET_TEXT. */
    private fun isEditableInput(node: AccessibilityNodeInfo): Boolean =
        !node.isPassword && (node.isEditable || AccessibilityAction.ACTION_SET_TEXT in node.actionList)

    /**
     * What a box is called. [extra] is what stands on the screen there. What they or Madad wrote in the box is no name of
     * it: an address with "PIN 364001" does not make it a box for a PIN.
     */
    private fun boxNames(node: AccessibilityNodeInfo, extra: List<String> = emptyList()): List<String> {
        // Without a hint of its own, an app may put the hint in as a text.
        val hint = if (node.isShowingHintText) node.text else node.hintText
        val content = if (node.isShowingHintText) "" else node.text?.toString().orEmpty()
        val placeholder = content.takeIf(AppGuard::isPlaceholder)
        return (listOfNotNull(hint, placeholder, node.contentDescription, node.viewIdResourceName).map { it.toString() } + withoutContent(extra, content))
            .filter { it.isNotBlank() }
    }

    private fun mayWriteIn(node: AccessibilityNodeInfo, app: String): Boolean {
        if (!isEditableInput(node) || !node.isEnabled) return false
        return AppGuard.mayWriteIn(app, appName(app), boxNames(node), isPlainText(node.inputType), settingsApps)
    }

    private fun mayWriteAutonomous(
        node: AccessibilityNodeInfo,
        app: String,
        allowChat: Boolean,
        isSearchAction: Boolean = false,
        extraNames: List<String> = emptyList(),
    ): Boolean {
        if (!isEditableInput(node) || !node.isEnabled) return false
        return AppGuard.mayWriteAutonomous(app, appName(app), boxNames(node, extraNames), isPlainText(node.inputType), settingsApps, allowChat, isSearchAction)
    }

    private fun maySubmitAutonomous(
        node: AccessibilityNodeInfo,
        app: String,
        isSearchAction: Boolean = false,
        extraNames: List<String> = emptyList(),
    ): Boolean {
        if (!isEditableInput(node) || !node.isEnabled) return false
        return AppGuard.maySubmitBox(app, appName(app), boxNames(node, extraNames), isPlainText(node.inputType), settingsApps, isSearchAction)
    }

    /** Finds an enabled editable node starting from [root] (self or nested EditText inside a clickable search wrapper). */
    private fun findEditableNode(root: AccessibilityNodeInfo?, maxDepth: Int = 4, maxVisited: Int = 40): AccessibilityNodeInfo? =
        findEditableNodes(root, maxDepth, maxVisited, most = 1).firstOrNull()

    private fun findEditableNodes(root: AccessibilityNodeInfo?, maxDepth: Int, maxVisited: Int, most: Int): List<AccessibilityNodeInfo> {
        val found = ArrayList<AccessibilityNodeInfo>()
        if (root == null) return found
        val queue = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        queue.add(root to 0)
        var visited = 0
        while (queue.isNotEmpty() && visited < maxVisited) {
            val (node, depth) = queue.removeFirst()
            visited++
            if (isEditableInput(node) && node.isEnabled && node.isVisibleToUser) {
                found += node
                if (found.size >= most) return found
                continue
            }
            if (depth >= maxDepth) continue
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { queue.add(it to depth + 1) }
            }
        }
        return found
    }

    private fun boundsOf(node: AccessibilityNodeInfo) = Rect().also(node::getBoundsInScreen).toIntRect()

    /**
     * Polls briefly for a newly mounted/focused editable search box after tapping an animated search pill (e.g. IG Explore, X).
     * [exclude] is a box that is known to be another one. Of several boxes, only the one at [at] is right: in a ride app
     * the box for where they are stands right above the one for where they go.
     */
    private suspend fun waitForSpawnedEditBox(
        at: Rect,
        attempts: Int = 10,
        stepMs: Long = 110L,
        exclude: AccessibilityNodeInfo? = null,
    ): AccessibilityNodeInfo? {
        for (attempt in 0 until attempts) {
            delay(stepMs)
            if (isBlockedWindow()) return null
            val root = windowInUse()?.let(::freshRoot) ?: continue
            val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                ?.takeIf { isEditableInput(it) && it.isEnabled && (exclude == null || it != exclude) }
            if (focused != null) return focused
            val boxes = findEditableNodes(root, maxDepth = 16, maxVisited = 250, most = 6)
            val found = boxes.firstOrNull { it != exclude && isSameBox(boundsOf(it), at.toIntRect()) } ?: boxes.singleOrNull()?.takeIf { it != exclude }
            if (found != null) return found
            // The keyboard is open, and still there is no box: this app does not tell about it, so more waiting is no use.
            if (attempt >= 3 && boxes.isEmpty() && isKeyboardConnected()) return null
        }
        return null
    }

    /**
     * Taps [label] autonomously (using ACTION_CLICK when clickable, or a synthetic gesture at its bounding box).
     * Enforces all client-side safety checks: never acts while locked, in money/sensitive apps, on message links,
     * on Madad's accessibility toggle, or on risky buttons unless [approvedRisky] matches this exact element.
     */
    suspend fun tap(
        label: Label,
        approvedRisky: ApprovedRisky? = null,
        approvedCommit: ApprovedCommit? = null,
        expectRiskyMatch: Boolean = false,
        lastScreen: Screen? = null,
    ): Boolean = press(
        label,
        longPress = false,
        approvedRisky = approvedRisky,
        approvedCommit = approvedCommit,
        expectRiskyMatch = expectRiskyMatch,
        lastScreen = lastScreen,
    )

    /** Long-presses [label] autonomously, with the same client-side safety checks as [tap]. */
    suspend fun hold(
        label: Label,
        approvedRisky: ApprovedRisky? = null,
        approvedCommit: ApprovedCommit? = null,
        expectRiskyMatch: Boolean = false,
        lastScreen: Screen? = null,
    ): Boolean = press(
        label,
        longPress = true,
        approvedRisky = approvedRisky,
        approvedCommit = approvedCommit,
        expectRiskyMatch = expectRiskyMatch,
        lastScreen = lastScreen,
    )

    private suspend fun press(
        label: Label,
        longPress: Boolean,
        approvedRisky: ApprovedRisky?,
        approvedCommit: ApprovedCommit?,
        expectRiskyMatch: Boolean,
        lastScreen: Screen?,
    ): Boolean = withContext(Dispatchers.Default) {
        if (isBlockedWindow()) return@withContext false
        val target = label.press
        if (!target.refresh() || !target.isVisibleToUser) return@withContext false
        val window = windowInUse() ?: return@withContext false
        if (target.windowId != window.id && popupsOver(window).none { it.id == target.windowId }) return@withContext false

        val app = target.packageName?.toString().orEmpty()
        val liveText = textOf(target)
        val labelText = label.text.ifBlank { liveText }
        val box = Rect().also(target::getBoundsInScreen)
        if (box.isEmpty) return@withContext false

        if (AppGuard.isLinkTarget(labelText, app) || AppGuard.isMadadInSettings(app, labelText, settingsApps)) {
            Log.w(TAG, "Refused unsafe target: $labelText")
            return@withContext false
        }

        // Only do a full accessibility tree re-read when the foreground app changed or in Settings (to check sensitive headings).
        val current = if (lastScreen != null && lastScreen.app == app && !AppGuard.isSettingsApp(app, settingsApps)) {
            lastScreen
        } else {
            read(includeDeviceState = false) ?: return@withContext false
        }
        // In a list of chats, "Video call" under a name is only the last message.
        val more = if (AppGuard.isChatRow(app, labelText, label.more)) emptyList() else label.more
        val isUnnamedRisky = isUnnamedRiskyIcon(labelText, more, box, current)
        val isHardRisky = AppGuard.isHardRiskyTarget(labelText, more) || isUnnamedRisky
        val isRisky = isHardRisky || AppGuard.isRiskyTarget(labelText, more)
        // Hard-risky targets or explicit risky-approval acts ALWAYS verify the exact single-use approvedRisky node.
        // Non-hard-risky continuations (e.g. a second "Book Cab" after adjusting pickup) may proceed under a live ApprovedCommit.
        if (isRisky || expectRiskyMatch) {
            val verifiedText = if (label.text.isNotEmpty() && liveText.isNotEmpty()) liveText else labelText
            val exactMatch = approvedRisky != null && approvedRisky.matches(app, verifiedText, label.role, box)
            val commitContinuation =
                !isHardRisky && !expectRiskyMatch && approvedCommit != null && approvedCommit.matches(app, SystemClock.elapsedRealtime())
            if (!exactMatch && !commitContinuation) {
                val because = (listOf(labelText) + more).firstOrNull { AppGuard.isRiskyTarget(it) }?.take(40) ?: "it has no name, or the server called it risky"
                Log.w(TAG, "Refused risky target without matching approval: app=$app text=$verifiedText because of: $because")
                return@withContext false
            }
        }

        val action = if (longPress) AccessibilityNodeInfo.ACTION_LONG_CLICK else AccessibilityNodeInfo.ACTION_CLICK
        val nativeOk = if (longPress) target.isLongClickable && target.performAction(action)
        else target.isClickable && target.performAction(action)
        if (nativeOk) return@withContext true

        dispatchTap(box.centerX().toFloat(), box.centerY().toFloat(), durationMs = if (longPress) 600L else 50L)
    }

    private fun isUnnamedRiskyIcon(text: String, more: List<String>, box: Rect, screen: Screen): Boolean {
        val hasBottomCompose = screen.labels.any { other ->
            other.role == "input" && other.box.top * 1000 / screen.height.coerceAtLeast(1) > 650 &&
                !Regex("search|find|खोज|सर्च|ढूंढ", RegexOption.IGNORE_CASE).containsMatchIn(other.text)
        }
        val topPm = box.top * 1000 / screen.height.coerceAtLeast(1)
        val leftPm = box.left * 1000 / screen.width.coerceAtLeast(1)
        return AppGuard.isUnnamedRiskyIcon(text, more, topPm, leftPm, hasBottomCompose)
    }

    /** Touches the middle of the screen, so that the hidden buttons of a video call come back. Does nothing anywhere else. */
    suspend fun showCallButtons(lastScreen: Screen?): Boolean {
        if (lastScreen == null || isBlockedWindow() || !AppGuard.mayBeVideoCall(lastScreen.app, lastScreen.labels.map { it.role })) return false
        if (windowInUse()?.root?.packageName?.toString() != lastScreen.app) return false
        val size = service.displaySize()
        return dispatchTap(size.x / 2f, size.y / 2f, durationMs = 50L)
    }

    /**
     * Writes [text] into [label] during an approved autonomous task, optionally submitting via IME Enter
     * ONLY in search boxes (never in chat compose boxes). Every app builds its search bar in its own way, so this does what
     * a person does: touch the bar, wait until something can be written in, and write. The words go straight into the box
     * if Android knows it, and otherwise the way that a keyboard writes them.
     * Null if the words are in the box, or else why not, in a few words for the log.
     */
    suspend fun writeAutonomous(
        label: Label,
        text: String,
        submit: Boolean,
        allowChat: Boolean,
        lastScreen: Screen? = null,
    ): String? = withContext(Dispatchers.Default) {
        val problem = tryToWrite(label, text, submit, allowChat, lastScreen)
        if (problem != null) Log.w(TAG, "Could not write: $problem")
        problem
    }

    private suspend fun tryToWrite(label: Label, text: String, submit: Boolean, allowChat: Boolean, lastScreen: Screen?): String? {
        if (!AppGuard.isWritable(text)) return "these words may not be written"
        if (isBlockedWindow()) return "locked or a money app"
        val target = label.press
        if (!target.refresh() || !target.isVisibleToUser) return "the box is gone"
        val activeWindow = windowInUse() ?: return "no window"
        if (activeWindow.id != target.windowId && popupsOver(activeWindow).none { it.id == target.windowId }) return "the box is in another window"

        val app = target.packageName?.toString().orEmpty()
        if (AppGuard.isMoneyApp(app, appName(app)) || AppGuard.isSettingsApp(app, settingsApps)) return "a money or settings app"

        val names = listOfNotNull(label.text.takeIf { it.isNotBlank() }) + label.more
        val at = Rect().also(target::getBoundsInScreen)

        // 1) Look for an editable node directly on label.press, label.node, a child inside a clickable wrapper,
        // or the already-focused FOCUS_INPUT node if the blinking cursor is already inside this target box.
        val cursorBefore = freshRoot(activeWindow)?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        val focused = cursorBefore?.takeIf { isEditableInput(it) && it.isEnabled }
        val focusedHere = focused?.takeIf { isSameBox(boundsOf(it), at.toIntRect()) }
        var box = findEditableNode(target, maxDepth = 8, maxVisited = 80)
            ?: (if (label.node !== target && label.node.refresh()) findEditableNode(label.node, maxDepth = 8, maxVisited = 80) else null)
            ?: focusedHere
        val mayTouch = !AppGuard.isRiskyTarget(label.text, label.more) && !AppGuard.isLinkTarget(label.text, app) &&
            (lastScreen == null || !isUnnamedRiskyIcon(label.text, label.more, at, lastScreen))
        val known = box

        // 2) A bar that only looks like a box opens the real one when it is touched (Instagram, Launcher, X, Blinkit).
        if (box == null) {
            if (!mayTouch) return "no box, and touching this is not safe"
            box = openBox(target, at, except = focused)
        } else {
            refusal(box, submit, allowChat, names)?.let { return it }
            if (writeIntoEditableNode(box, text, submit, allowChat, names)) return null
            // 3) Some search bars (e.g. Instagram Explore #1) expose a placeholder EditText that opens a new Search
            // screen with a fresh EditText when clicked, and that click was just done.
            if (mayTouch) {
                box = waitForSpawnedEditBox(at, attempts = 6, stepMs = 110L, exclude = known)
                    ?: if (isTyping()) null else openBox(target, at, except = known, isClicked = true)
            }
        }
        if (box != null && box != known) {
            refusal(box, submit, allowChat, names)?.let { return it }
            if (writeIntoEditableNode(box, text, submit, allowChat, names)) return null
        }

        // 4) Whatever the app tells about its boxes, it must take words from a keyboard.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return if (box == null) "no box appeared" else "the box did not take the words"
        }
        Log.i(TAG, if (box == null) "This app tells about no box, so writing like a keyboard" else "The box did not take the words, so writing like a keyboard")
        return writeLikeKeyboard(app, at, cursorBefore, text, submit, allowChat, names)
    }

    /**
     * Touches the bar at [at] and waits for the box that it opens. Many apps say that a click was done although nothing came
     * of it, so what counts is what happens on the screen. If nothing does, it is touched once more, like with a finger.
     * That second touch is only for boxes: another button could buy or send something twice.
     */
    private suspend fun openBox(
        target: AccessibilityNodeInfo,
        at: Rect,
        except: AccessibilityNodeInfo?,
        isClicked: Boolean = false,
    ): AccessibilityNodeInfo? {
        if (isClicked || (target.isClickable && target.performAction(AccessibilityNodeInfo.ACTION_CLICK))) {
            waitForSpawnedEditBox(at, attempts = 6, stepMs = 110L, exclude = except)?.let { return it }
            if (isTyping() || !isStillThere(target, at)) return waitForSpawnedEditBox(at, attempts = 14, stepMs = 110L, exclude = except)
            Log.i(TAG, "The click opened nothing, so touching it like a finger")
        }
        if (at.isEmpty || isBlockedWindow() || !dispatchTap(at.exactCenterX(), at.exactCenterY(), durationMs = 50L)) return null
        return waitForSpawnedEditBox(at, attempts = 18, stepMs = 110L, exclude = except)
    }

    /** True if [node] is where it was, in the window in use. Otherwise a finger would touch something else there. */
    private fun isStillThere(node: AccessibilityNodeInfo, at: Rect): Boolean =
        node.refresh() && node.isVisibleToUser && Rect().also(node::getBoundsInScreen) == at && windowInUse()?.id == node.windowId

    private fun isTyping() = isKeyboardConnected() || openKeyboard() != null

    /** Why Madad may not write in [box], or null if it may. */
    private fun refusal(box: AccessibilityNodeInfo, submit: Boolean, allowChat: Boolean, names: List<String>): String? {
        val app = box.packageName?.toString().orEmpty()
        if (mayWriteAutonomous(box, app, allowChat, isSearchAction = submit, extraNames = names)) return null
        Log.w(TAG, "Refused the box ${box.viewIdResourceName}, called ${boxNames(box, names)}, type ${box.inputType}")
        return "not allowed in this box"
    }

    /** True while a box has the keyboard, also in an app that does not tell about its boxes. */
    private fun isKeyboardConnected() =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && service.inputMethod?.currentInputStarted == true

    /**
     * Writes [text] into the box that has the keyboard, in place of what is in it. Rapido's box for the place takes words
     * from a keyboard, but Android's list of what is on the screen does not have it. All the checks are the same as for
     * other boxes, and the cursor must not be known to be in a wrong box: see [isRightCursor]. [cursorBefore] is where it
     * was before Madad touched the box at [at]. Null if the words are there, or else why not.
     */
    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private suspend fun writeLikeKeyboard(
        app: String, at: Rect, cursorBefore: AccessibilityNodeInfo?, text: String, submit: Boolean, allowChat: Boolean, extraNames: List<String>,
    ): String? {
        val method = service.inputMethod
        val editor = method?.currentInputEditorInfo
        val connection = method?.currentInputConnection
        if (method?.currentInputStarted != true || editor == null || connection == null) return "no box has the keyboard"
        val window = windowInUse()
        if (isBlockedWindow() || editor.packageName != app || window?.root?.packageName?.toString() != app) return "the keyboard belongs to another app"
        val cursor = freshRoot(window)?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (cursor != null) {
            if (cursor.isPassword) return "the cursor is in a password box"
            val isAtBox = isSameBox(boundsOf(cursor), at.toIntRect())
            if (!isRightCursor(isAtBox, hasMoved = cursor != cursorBefore, isRideApp = AppGuard.isRideApp(app))) {
                Log.w(TAG, "The cursor is at ${boundsOf(cursor)} in ${cursor.className}, and the box at $at")
                return "the cursor is in another box"
            }
        }

        val before = connection.getSurroundingText(MOST_WRITTEN, MOST_WRITTEN, 0)
        val names = listOfNotNull(editor.hintText, editor.label, editor.fieldName).map { it.toString() } +
            cursor?.takeIf(::isEditableInput)?.let { boxNames(it) }.orEmpty() +
            withoutContent(extraNames, before?.text?.toString().orEmpty())
        // Without a type it is no box for text, so here that is not taken for plain text.
        val isPlain = editor.inputType != InputType.TYPE_NULL && isPlainText(editor.inputType)
        if (!AppGuard.mayWriteAutonomous(app, appName(app), names, isPlain, settingsApps, allowChat, isSearchAction = submit)) {
            Log.w(TAG, "Refused the box with the keyboard, called $names, type ${editor.inputType}")
            return "not allowed in this box"
        }

        if (before != null) {
            val start = minOf(before.selectionStart, before.selectionEnd)
            val end = maxOf(before.selectionStart, before.selectionEnd)
            connection.deleteSurroundingText(start, before.text.length - end)
        } else {
            connection.performContextMenuAction(android.R.id.selectAll) // It does not tell what is in it.
        }
        connection.commitText(text, 1, null) // What is selected is replaced too.
        var isThere = false
        for (look in 0 until WRITE_LOOKS) {
            delay(AUTO_WRITING)
            // Some boxes never tell what is in them. The picture of the next screen shows it.
            val now = connection.getSurroundingText(MOST_WRITTEN, MOST_WRITTEN, 0) ?: return null
            isThere = now.text.contains(text, ignoreCase = true)
            if (isThere) break
        }
        if (isThere && submit && AppGuard.maySubmitBox(app, appName(app), names, isPlain, settingsApps, isSearchAction = true)) {
            connection.performEditorAction(editor.imeOptions and EditorInfo.IME_MASK_ACTION)
        }
        return if (isThere) null else "the box did not take the words from the keyboard"
    }

    private suspend fun writeIntoEditableNode(
        editBox: AccessibilityNodeInfo,
        text: String,
        submit: Boolean,
        allowChat: Boolean,
        extraNames: List<String> = emptyList(),
    ): Boolean {
        val app = editBox.packageName?.toString().orEmpty()
        if (!mayWriteAutonomous(editBox, app, allowChat, isSearchAction = submit, extraNames = extraNames)) {
            Log.w(TAG, "Refused autonomous write in box: ${editBox.viewIdResourceName}")
            return false
        }

        if (!editBox.isFocused) {
            editBox.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            editBox.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            delay(40)
        }
        val words = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }
        if (!editBox.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, words)) return false
        // Most EditText views update synchronously; check immediately before polling.
        var verified = editBox.refresh() && editBox.text?.contains(text, ignoreCase = true) == true
        if (!verified) {
            for (look in 0 until WRITE_LOOKS) {
                delay(AUTO_WRITING)
                verified = editBox.refresh() && editBox.text?.contains(text, ignoreCase = true) == true
                if (verified) break
            }
        }
        val allowSubmit = submit && maySubmitAutonomous(editBox, app, isSearchAction = submit, extraNames = extraNames)
        if (submit && !allowSubmit) Log.w(TAG, "Blocked IME Enter in non-search box: ${editBox.viewIdResourceName}")
        if (verified && allowSubmit && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            delay(60)
            editBox.performAction(AccessibilityAction.ACTION_IME_ENTER.id)
        }
        return verified
    }

    /**
     * Moves a slider autonomously: tries native ACTION_SET_PROGRESS first (verifying that the value actually moved),
     * then falls back to a horizontal touch drag across the slider track (which works on SystemUI / OEM brightness
     * sliders that ignore ACTION_SET_PROGRESS), and finally discrete scroll-forward/backward steps.
     */
    suspend fun slide(label: Label, direction: String, percent: Int?): Boolean = withContext(Dispatchers.Default) {
        if (isBlockedWindow()) return@withContext false
        val raw = label.press
        if (!raw.refresh()) return@withContext false
        val knob = knobOf(raw)
        val slider = when {
            knob != null -> knob
            raw.isVisibleToUser -> raw
            label.node.refresh() && label.node.isVisibleToUser -> label.node
            else -> return@withContext false
        }
        val window = windowInUse() ?: return@withContext false
        if (slider.windowId != window.id && popupsOver(window).none { it.id == slider.windowId }) return@withContext false

        val app = slider.packageName?.toString().orEmpty()
        if (AppGuard.isMadadInSettings(app, label.text, settingsApps)) return@withContext false
        if (AppGuard.isSettingsApp(app, settingsApps) && read(includeDeviceState = false) == null) return@withContext false

        val box = Rect().also(slider::getBoundsInScreen)
        if (box.isEmpty) return@withContext false

        val range = rangeOf(slider) ?: label.range
        val desired = range?.let { computeSlideTarget(it.min, it.max, it.current, direction, percent) }
        val span = range?.let { (it.max - it.min).coerceAtLeast(1e-4f) }

        // 1) Native ACTION_SET_PROGRESS (fast and exact on standard SeekBars and Material Sliders).
        if (range != null && desired != null && span != null && AccessibilityAction.ACTION_SET_PROGRESS in slider.actionList) {
            val args = Bundle().apply { putFloat(AccessibilityNodeInfo.ACTION_ARGUMENT_PROGRESS_VALUE, desired) }
            if (slider.performAction(AccessibilityAction.ACTION_SET_PROGRESS.id, args)) {
                delay(80)
                val updated = if (slider.refresh()) rangeOf(slider)?.current else null
                if (updated != null && (kotlin.math.abs(updated - desired) <= span * 0.08f || kotlin.math.abs(updated - range.current) >= span * 0.03f)) {
                    return@withContext true
                }
            }
        }

        // 2) Smooth horizontal drag along the slider's exact bounding box (handles SystemUI / OEM Brightness sliders).
        val curFrac = when {
            range != null && span != null -> ((range.current - range.min) / span).coerceIn(0f, 1f)
            else -> parseSliderPercent(label.state, label.text, stateOf(slider), textOf(slider))?.let { it / 100f } ?: 0.5f
        }
        val targetFrac = when {
            percent != null -> (percent.coerceIn(0, 100) / 100f)
            direction == "left" -> (curFrac - 0.30f).coerceAtLeast(0f)
            else -> (curFrac + 0.30f).coerceAtMost(1f)
        }
        val inset = (box.width() * 0.04f).coerceAtMost(24f)
        val leftX = box.left + inset
        val rightX = (box.right - inset).coerceAtLeast(leftX + 1f)
        val track = rightX - leftX
        var startX = leftX + curFrac * track
        var endX = leftX + targetFrac * track
        // For extreme min/max requests, sweep clearly across to the track edge so touch-based sliders reach 0% / 100%.
        if (percent != null && percent >= 95) {
            startX = minOf(startX, box.exactCenterX())
            endX = (box.right - 4f).coerceAtLeast(startX + 10f)
        } else if (percent != null && percent <= 5) {
            startX = maxOf(startX, box.exactCenterX())
            endX = (box.left + 4f).coerceAtMost(startX - 10f)
        }
        val cy = box.exactCenterY()
        val path = Path().apply {
            moveTo(startX, cy)
            lineTo(endX, cy)
        }
        if (dispatchStroke(path, durationMs = 320L)) return@withContext true

        // 3) Discrete stepped fallback for sliders that only respond to scroll forward/backward actions.
        val stepAction = if (direction == "left") AccessibilityAction.ACTION_SCROLL_BACKWARD else AccessibilityAction.ACTION_SCROLL_FORWARD
        if (stepAction in slider.actionList) {
            val steps = if (percent != null && (percent >= 95 || percent <= 5)) 4 else 1
            var any = false
            repeat(steps) { if (slider.performAction(stepAction.id)) any = true }
            return@withContext any
        }
        false
    }

    /** Swipes in [direction] ("up", "down", "left", "right") via accessibility gesture. Never swipes the lock screen. */
    suspend fun swipe(direction: String, readScroll: Boolean = false): Boolean {
        if (isBlockedWindow()) return false
        val size = service.displaySize()
        val app = windowInUse()?.root?.packageName?.toString().orEmpty()
        // A quick swipe flings a list past what is looked for. In the feeds of other apps it is what turns the page.
        val isSlow = !readScroll && direction in listOf("up", "down") && (AppGuard.isSettingsApp(app, settingsApps) || AppGuard.isClockApp(app))
        val line = swipeLine(direction, size.x, size.y, openKeyboard()?.top, readScroll, isSlow)
            // Closing the keyboard can close the suggestions with it, so only if it leaves no room.
            ?: if (closeKeyboard()) swipeLine(direction, size.x, size.y, null, readScroll, isSlow) else null
        val (x1, y1, x2, y2) = line ?: return false
        val path = Path().apply {
            moveTo(x1, y1)
            lineTo(x2, y2)
        }
        return dispatchStroke(path, durationMs = if (isSlow) SLOW_SWIPE else 250L)
    }

    /** Closes the keyboard, which may cover a button such as "Save". False if it is still open. */
    suspend fun closeKeyboard(): Boolean {
        if (openKeyboard() == null) return true
        goBack() // While the keyboard is open, this only closes it.
        return withTimeoutOrNull(KEYBOARD_CLOSES) { while (openKeyboard() != null) delay(50) } != null
    }

    /** Some phones keep a thin strip at the bottom when the keyboard is closed. "Back" would then leave the page. */
    private fun openKeyboard(): Rect? = keyboard()?.takeIf { it.height() > service.displaySize().y / 6 }

    fun goBack(): Boolean = service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)

    fun goHome(): Boolean = service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME)

    private suspend fun dispatchTap(x: Float, y: Float, durationMs: Long): Boolean {
        val path = Path().apply { moveTo(x, y) }
        return dispatchStroke(path, durationMs)
    }

    /**
     * Touches the screen, through Madad's own windows. If one of these still caught it, the app got nothing, so it is done
     * once more. By then Android surely knows that the windows let touches through.
     */
    private suspend fun dispatchStroke(path: Path, durationMs: Long): Boolean = withContext(Dispatchers.Main) {
        passTouches(true)
        try {
            delay(LET_THROUGH)
            repeat(2) {
                val isDone = stroke(path, durationMs)
                delay(LET_THROUGH) // The last of it may still be on its way to our windows.
                if (!passTouches(true)) return@withContext isDone
                Log.w(TAG, "A window of Madad caught its own gesture")
            }
            false
        } finally {
            passTouches(false)
        }
    }

    private suspend fun stroke(path: Path, durationMs: Long): Boolean {
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0L, durationMs))
            .build()
        return suspendCancellableCoroutine { cont ->
            val dispatched = service.dispatchGesture(
                gesture,
                object : GestureResultCallback() {
                    override fun onCompleted(gestureDescription: GestureDescription?) {
                        if (cont.isActive) cont.resume(true)
                    }

                    override fun onCancelled(gestureDescription: GestureDescription?) {
                        if (cont.isActive) cont.resume(false)
                    }
                },
                null,
            )
            if (!dispatched && cont.isActive) cont.resume(false)
        }
    }

    /** The box that they are writing in, or null. It must stay free. */
    suspend fun writingIn(): Rect? = withContext(Dispatchers.Default) {
        if (keyboard() == null) return@withContext null
        val box = windowInUse()?.root?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return@withContext null
        Rect().also(box::getBoundsInScreen).takeIf { isEditableInput(box) && !it.isEmpty }
    }

    // --- Windows ---

    private fun appWindows() = service.windows.filter {
        it.type == AccessibilityWindowInfo.TYPE_APPLICATION || it.type == AccessibilityWindowInfo.TYPE_SYSTEM
    }

    /**
     * Our own button never takes focus, so the focused window is the one the person is using. Only the preview of a
     * screenshot, and other small things of the phone that go by themselves, take the focus from the app under them.
     */
    private fun windowInUse(): AccessibilityWindowInfo? {
        val windows = appWindows()
        return windows.firstOrNull { it.isFocused && !isPassing(it) }
            ?: windows.firstOrNull {
                it.type == AccessibilityWindowInfo.TYPE_APPLICATION && !it.isInPictureInPictureMode
            }
    }

    /** Such a preview lies over the whole screen, but the finger goes through most of it. The notifications take all of it. */
    private fun isPassing(window: AccessibilityWindowInfo): Boolean {
        if (window.type != AccessibilityWindowInfo.TYPE_SYSTEM || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return false
        val size = service.displaySize()
        val parts = RegionIterator(Region().also(window::getRegionInScreen))
        val part = Rect()
        var touchable = 0L
        while (parts.next(part)) touchable += area(part)
        return touchable * 2 < size.x.toLong() * size.y
    }

    /** What floats over [window] without taking the focus, such as the bubble with "Paste" over a text box. */
    private fun popupsOver(window: AccessibilityWindowInfo) = service.windows.filter {
        it.type == AccessibilityWindowInfo.TYPE_APPLICATION && !it.isFocused && it.parent?.id == window.id
    }

    /**
     * Android keeps a copy of the page for whoever reads it. When a menu opened over a chat, that copy stayed as it
     * was, so the menu was not seen and the ring was lost. So the copy is thrown away before each reading.
     */
    private fun freshRoot(window: AccessibilityWindowInfo): AccessibilityNodeInfo? {
        val kept = window.root ?: return null
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return kept
        service.clearCachedSubtree(kept)
        return window.root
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
    private inner class Collector(private val size: Point, private val app: String) {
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
            val isEditable = isEditableInput(node) && node.isEnabled
            // Half the screen is not a button, even if the app says so. Then its texts stay separate.
            val isRow = !box.isEmpty && (isSlider || (node.isClickable && isSmall(box)))
            val mine = if (isRow) Row(node, box, inside = row, knob, app = app, canWrite = mayWriteIn(node, app)) else row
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
            } else if ((text.isNotEmpty() || isEditable) && !box.isEmpty) {
                labels += Label(text, emptyList(), roleOf(node), tappable || node.isClickable || isEditable, box, node, node, stateOf(node), canWrite = mayWriteIn(node, app))
            }
            // The knob is the slider itself once more.
            if (knob == null) for (i in 0 until node.childCount) {
                node.getChild(i)?.let { collect(it, mine, tappable || node.isClickable) }
            }

            // A row without any text is an icon. The picture still shows what it is, so it gets a number
            // too, unless it only wraps buttons of its own.
            if (isRow && (isSlider || mine!!.name != null || mine.hasEditable || labels.size == start)) labels.add(start, mine!!.label())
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
        private val app: String,
        private var canWrite: Boolean,
    ) {
        var name: Pair<AccessibilityNodeInfo, String>? = null
            private set
        private var editableNode: AccessibilityNodeInfo? = null
        val hasEditable get() = editableNode != null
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
            if (editableNode == null && isEditableInput(part) && part.isEnabled) {
                editableNode = part
                canWrite = canWrite || mayWriteIn(part, app)
            }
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
            val role = if (editableNode != null) "input" else roleOf(node).let { if (it == "text" || it == "image") "button" else it }
            // The name of a slider is often only in the row around it.
            val name = name ?: inside?.name?.takeIf { role == "slider" }
            val press = editableNode ?: node
            return Label(name?.second.orEmpty(), more.toList(), role, tappable = true, box, name?.first ?: press, press, state, range, canWrite)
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
            isEditableInput(node) -> "input"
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
            textSize = maxOf(small.width, small.height) / 62f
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

        val jpeg = ByteArrayOutputStream().also { small.compress(Bitmap.CompressFormat.JPEG, SCREENSHOT_QUALITY, it) }
        small.recycle()
        Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP)
    }

    /** The whole screen without Madad's card and ring, or null if the app forbids it. */
    @RequiresApi(Build.VERSION_CODES.R)
    private suspend fun capture(): Bitmap? {
        // From Android 14 the app's own window can be pictured, without anything that floats over it.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val size = service.displaySize()
            val window = windowInUse()?.takeIf {
                Rect().also(it::getBoundsInScreen) == Rect(0, 0, size.x, size.y) && popupsOver(it).isEmpty()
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
            val since = SystemClock.elapsedRealtime() - lastCaptureAt
            if (lastCaptureAt > 0L && since < MIN_SCREENSHOT_GAP_MS) {
                delay(MIN_SCREENSHOT_GAP_MS - since)
            }
            val (picture, error) = takeOnce(ask)
            lastCaptureAt = SystemClock.elapsedRealtime()
            if (error != AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) return picture
            delay(350) // Android allows only so many pictures per second.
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
        const val MAX_SCREENSHOT_SIDE = 960
        const val SCREENSHOT_QUALITY = 60
        const val SHARP_QUALITY = 85
        const val HALF_QUALITY = 75
        const val LOOKS = 2
        const val SETTLE_RETRY_MS = 220L
        const val MIN_SCREENSHOT_GAP_MS = 400L
        const val WRITING = 150L
        const val AUTO_WRITING = 60L
        const val WRITE_LOOKS = 6
        const val KEYBOARD_CLOSES = 800L // It slides away in about 0.3 seconds.
        const val SLOW_SWIPE = 900L // The list hardly rolls on after it, so about a third of the page stays in sight.
        const val LET_THROUGH = 48L // A few frames, until Android sends touches past our windows.
        const val MOST_WRITTEN = 400 // More than fits in any box that Madad writes in.
        const val VEILED = 60L // Until the card and the ring are really off the screen.
    }
}

/**
 * Where the finger goes in a swipe: x and y of the start, then of the end. "up" shows what is further down.
 * With a keyboard it stays above [keyboardTop], because a swipe over the keys writes words into the box. Null if there is
 * too little room for that. A swipe that [isSlow] is longer, because the list does not roll on by itself.
 */
internal fun swipeLine(
    direction: String,
    width: Int,
    height: Int,
    keyboardTop: Int?,
    readScroll: Boolean = false,
    isSlow: Boolean = false,
): List<Float>? {
    val middle = width / 2f
    // Right above the keyboard is often the box itself.
    val lowest = if (keyboardTop == null) height.toFloat() else keyboardTop - height * 0.08f
    val highest = if (keyboardTop == null) 0f else height * 0.18f
    if (lowest - highest < height * 0.2f) return null
    // An article goes a little further, past the picture at its top.
    val low = minOf(height * (if (readScroll || isSlow) 0.78f else 0.75f), lowest)
    val high = if (keyboardTop != null) highest else height * (if (readScroll && direction == "up") 0.18f else if (isSlow) 0.20f else 0.25f)
    val across = (minOf(lowest, height.toFloat()) + highest) / 2f
    return when (direction) {
        "down" -> listOf(middle, high, middle, low)
        "left" -> listOf(width * 0.80f, across, width * 0.20f, across)
        "right" -> listOf(width * 0.20f, across, width * 0.80f, across)
        else -> listOf(middle, low, middle, high)
    }
}
