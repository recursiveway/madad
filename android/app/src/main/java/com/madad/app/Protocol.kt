package com.madad.app

import android.graphics.Rect
import android.util.Base64
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

// The messages the phone and the server exchange over the WebSocket, as JSON text.
// The TypeScript copy is server/src/protocol.ts. Change both together.

/** How far a slider goes, and where it is now. */
data class ValueRange(val min: Float, val max: Float, val current: Float)

class Label(
    /** Its name, such as the chat's name in a row. Empty for an icon that the app gave no name. */
    val text: String,
    /** The other texts in the same row or button, such as the last message and the time. */
    val more: List<String>,
    /** button, input, switch, slider, image or text. */
    val role: String,
    /** True for a slider too, although they drag it. */
    val tappable: Boolean,
    /** Where it is, in screen pixels. */
    val box: Rect,
    /** What holds [text], and what the finger should land on. Often the same. These stay on the phone. */
    val node: AccessibilityNodeInfo,
    val press: AccessibilityNodeInfo,
    /** How it is set, in the phone's own words, such as "On" or "50%". Empty if the app does not say, or before Android 11. */
    val state: String = "",
    /** For a slider, and for the row that holds one. */
    val range: ValueRange? = null,
    /** True for a box in which Madad may write if they allow it. See [AppGuard.mayWriteIn]. */
    val canWrite: Boolean = false,
)

/** Something they asked for before. Kept for a while, and only in memory, so that "वहाँ" or "थोड़ा और" makes sense. */
class Earlier(val at: Long, val asked: String, val appName: String, var answer: String = "") {
    companion object {
        const val MOST = 20
        const val KEEP_MS = 60 * 60_000L
        const val LONGEST_ANSWER = 200

        /** The ones that are not too old, and no more than [MOST]. */
        fun recent(all: List<Earlier>, now: Long): List<Earlier> = all.filter { now - it.at <= KEEP_MS }.takeLast(MOST)
    }
}

/** Madad asks whether it may do something itself. [write] has the exact words that it would write, or is empty. */
class Offer(val yes: String, val write: String, val kind: String = "", val needsScreen: Boolean = true)

/** Times of day and running timers, such as 01:23, 1:02:03 and 12:45 PM. */
private val CLOCK = Regex("""\b\d{1,2}:\d{2}(:\d{2})?([\s\u00A0\u202F]?[ap]\.?m\b)?""", RegexOption.IGNORE_CASE)
private val DIGITS = Regex("\\d+")

/**
 * [text] without what changes by itself. With [keepNumbers] that is only the time, because "30 seconds" and
 * "2 minutes", or 30% and 80%, are different settings. Elsewhere all digits go. A countdown, a download or a
 * number of new messages would otherwise send the screen to the server every few seconds.
 */
internal fun normalizeForDigest(text: String, keepNumbers: Boolean = true): String =
    text.replace(if (keepNumbers) CLOCK else DIGITS, "")

/** What of one label counts as a change of the screen. The place of a slider counts only in the settings, because a video has one that moves by itself. */
internal fun digestOf(name: String, more: List<String>, state: String, range: ValueRange?, inSettings: Boolean): String {
    val words = (listOf(name) + more + state).joinToString("/") { normalizeForDigest(it, keepNumbers = inSettings) }
    return if (inSettings && range != null) "$words@${(range.current * 10).roundToInt()}" else words
}

data class Screen(
    val app: String,
    val appName: String,
    val title: String,
    val width: Int,
    val height: Int,
    /** The server calls these by number, starting at 1. */
    val labels: List<Label>,
    val screenshot: String? = null,
    /** True if the screenshot has its full size and no numbers on it. */
    val isSharp: Boolean = false,
    /** Only with [isSharp]: the upper and the lower half of [screenshot], enlarged. */
    val screenshotHalves: List<String> = emptyList(),
    /** Whether something on it can still be scrolled down, or up. Sideways does not count. */
    val canScrollDown: Boolean = false,
    val canScrollUp: Boolean = false,
    /** True in the phone's settings, where numbers matter. */
    val isSettings: Boolean = false,
    /** How the phone was set when the screen was read. */
    val deviceState: DeviceState? = null,
) {
    /**
     * Changes only when the screen or a setting of the phone really changes. A call timer or a clock does
     * not count, and neither does text being typed. Icons without a name count by rough place, so that a
     * screen with only icons is noticed too.
     */
    val digest: Int by lazy {
        buildString {
            append(app).append('|').append(normalizeForDigest(title, keepNumbers = isSettings))
            for (label in labels) {
                if (label.role == "input") continue
                append('|').append(digestOf(nameOf(label), label.more, label.state, label.range, isSettings))
            }
            append('|').append(canScrollDown).append(canScrollUp)
            append(deviceState?.stateDigest(inQuickSettings = app == "com.android.systemui"))
        }.hashCode()
    }

    /** True when most of what was here still is, for example when only a message arrived. */
    fun isSamePageAs(other: Screen): Boolean {
        if (app != other.app) return false
        val here = labels.map(::nameOf).toSet()
        val there = other.labels.map(other::nameOf).toSet()
        return here.intersect(there).size * 2 >= maxOf(here.size, there.size)
    }

    private fun nameOf(label: Label) = label.text.ifEmpty { roughPlace(label.box) }

    /** Letters, because the digest mostly ignores digits. */
    private fun roughPlace(box: Rect): String {
        val column = 'a' + box.centerX() * 10 / width.coerceAtLeast(1)
        val row = 'a' + box.centerY() * 20 / height.coerceAtLeast(1)
        return "#$column$row"
    }

    fun toJson(): JSONObject = JSONObject()
        .put("app", app)
        .put("appName", appName)
        .put("title", title)
        .put("labels", JSONArray(labels.map {
            JSONObject()
                .put("text", it.text)
                .put("more", it.more.joinToString(" | "))
                .put("role", it.role)
                .put("box", JSONArray(listOf(
                    perMille(it.box.left, width), perMille(it.box.top, height),
                    perMille(it.box.right, width), perMille(it.box.bottom, height),
                )))
                .put("tappable", it.tappable)
                .apply {
                    if (it.state.isNotEmpty()) put("state", it.state)
                    if (it.canWrite) put("canWrite", true)
                    it.range?.run { put("range", JSONArray(listOf(min.toDouble(), max.toDouble(), current.toDouble()))) }
                }
        }))
        .put("canScrollDown", canScrollDown)
        .put("canScrollUp", canScrollUp)
        .apply { if (screenshot != null) put("screenshot", screenshot) }
        .apply { if (screenshot != null && isSharp) put("isSharp", true) }
        .apply { if (screenshot != null && screenshotHalves.isNotEmpty()) put("screenshotHalves", JSONArray(screenshotHalves)) }

    private fun perMille(pixels: Int, of: Int) = (pixels * 1000 / of.coerceAtLeast(1)).coerceIn(0, 1000)
}

object Outgoing {
    fun speak(
        wav: ByteArray,
        people: List<Person>,
        device: DeviceContext,
        earlier: List<Earlier>,
        now: Long,
        screen: Screen,
        autonomous: Boolean = false,
        findsContacts: Boolean = false,
        contactNames: List<String> = emptyList(),
    ): JSONObject = JSONObject()
        .put("type", "speak")
        .put("audio", Base64.encodeToString(wav, Base64.NO_WRAP))
        .put("names", JSONArray(people.map { it.name }))
        .put("openable", JSONArray(people.filter { it.canOpen }.map { it.name }))
        .put("alsoCalled", JSONObject(people.associate { it.name to JSONArray(it.otherNames) }))
        .put(
            "device",
            JSONObject()
                .put("info", device.info.toJson())
                .put("state", screen.deviceState?.toJson())
                .put("availableSettings", JSONArray(device.availableSettings))
                .put("installedApps", device.installedApps.toJson()),
        )
        .put("earlier", JSONArray(earlier.map {
            JSONObject()
                .put("secondsAgo", (now - it.at) / 1000)
                .put("asked", it.asked)
                .put("appName", it.appName)
                .put("answer", it.answer.take(Earlier.LONGEST_ANSWER))
        }))
        .apply { if (autonomous) put("autonomous", true) }
        .apply { if (findsContacts) put("findsContacts", true) }
        .apply { if (contactNames.isNotEmpty()) put("contactNames", JSONArray(contactNames)) }
        .put("screen", screen.toJson())

    /** Why a screen is sent during a task. See protocol.ts for what each one means. */
    enum class Why { CHANGED, INTERRUPTED, STUCK }

    /** [written] is given after a [Incoming.Fill]; [acted] is given after an autonomous [Incoming.Act], and [problem] if it could not write. */
    fun screen(screen: Screen, why: Why, written: Boolean? = null, acted: Boolean? = null, problem: String? = null): JSONObject = JSONObject()
        .put("type", "screen")
        .put("why", why.name.lowercase())
        .put("deviceState", screen.deviceState?.toJson())
        .put("written", written)
        .put("acted", acted)
        .put("problem", problem)
        .put("screen", screen.toJson())

    /**
     * Whom the phone found for an [Incoming.FindContact], or the one they pressed. Only the names, and at most three.
     * [names] are the names of all contacts, to listen to their words once more.
     */
    fun contacts(found: List<String>, sure: Boolean, more: Boolean, screen: Screen, names: List<String>? = null): JSONObject = JSONObject()
        .put("type", "contacts")
        .put("found", JSONArray(found))
        .put("sure", sure)
        .put("more", more)
        .put("names", names?.let(::JSONArray))
        .put("screen", screen.toJson())

    /** They pressed one of the two buttons under an [Offer]. */
    fun permission(allowed: Boolean, screen: Screen): JSONObject = JSONObject()
        .put("type", "permission")
        .put("allowed", allowed)
        .put("deviceState", screen.deviceState?.toJson())
        .put("screen", screen.toJson())

    /**
     * Sends a screen-reading request: `mode = "block"` for a user-tapped label (`target > 0`),
     * `mode = "page"` for the whole visible article/page (`target = 0`), or `mode = "more"` after scrolling down.
     */
    fun pick(target: Int, screen: Screen, mode: String = if (target > 0) "block" else "page"): JSONObject = JSONObject()
        .put("type", "pick")
        .put("target", target)
        .put("mode", mode)
        .put("screen", screen.toJson())

    fun photo(jpeg: ByteArray): JSONObject = JSONObject()
        .put("type", "photo")
        .put("photo", Base64.encodeToString(jpeg, Base64.NO_WRAP))

    fun stop(): String = JSONObject().put("type", "stop").toString()
}

sealed interface Incoming {
    /** False when more replies to the same question follow. */
    val isLast: Boolean get() = true

    /** [allows] is true if this was a clear yes to an [Offer], or a new wish in place of an answer to "shall I go on?". */
    data class Heard(val text: String, val allows: Boolean = false) : Incoming {
        override val isLast get() = false
    }

    /**
     * Says back what they asked for. If [open] has a name, open that person's chat and send the new screen.
     * The same for [openSetting], a key of [SettingDestination], and [openApp], a package name. One at most is set.
     */
    class Understood(
        val text: String,
        val audio: ByteArray?,
        val open: String,
        val openSetting: String = "",
        val openApp: String = "",
    ) : Incoming {
        override val isLast get() = open.isNotEmpty() || openSetting.isNotEmpty() || openApp.isNotEmpty()
    }

    /**
     * [audio] is a WAV, or null if the server could not make one.
     * [target] is the number of the label to draw the ring around, or 0.
     * [again] is true when it follows no progress, so it does not earn them new patience.
     * [listen] is true when it is a question, so the microphone opens after it.
     * [callHome] is true when only a person can help now.
     * [offer] is there when Madad asks whether it may do something itself.
     * [choices] are the contacts they are asked to choose from.
     */
    class Say(
        val text: String,
        val audio: ByteArray?,
        val target: Int,
        val again: Boolean,
        val done: Boolean,
        val listen: Boolean,
        val callHome: Boolean,
        val offer: Offer? = null,
        val pickText: Boolean = false,
        val openPicker: Boolean = false,
        val readMore: Boolean = false,
        val choices: List<String> = emptyList(),
    ) : Incoming

    /** Write [write] into the box with the number [target], if they allowed exactly these words. Then send the screen. */
    class Fill(val text: String, val audio: ByteArray?, val target: Int, val write: String) : Incoming

    /** Execute one approved autonomous action on the phone, then send the resulting screen. */
    class Act(
        val text: String,
        val audio: ByteArray?,
        val action: String,
        val target: Int = 0,
        val write: String = "",
        val submit: Boolean = false,
        val app: String = "",
        val direction: String = "",
        val percent: Int = -1,
        val hour: Int = -1,
        val minute: Int = -1,
        val days: List<Int> = emptyList(),
        val risky: Boolean = false,
        val openOnly: Boolean = false,
    ) : Incoming

    /**
     * Look for a person in the phone's contacts. [names] is one name as it may have been said, and [said] are their own words.
     * With [wantsNames], the server wants all names if nobody surely fits.
     */
    class FindContact(val text: String, val names: List<String>, val said: String, val wantsNames: Boolean) : Incoming

    /** They asked about a paper. Say this, open the camera, or go back to it, and send the photo that they take. */
    class Photo(val text: String, val audio: ByteArray?) : Incoming

    /** Nothing new to say. [target] is where the ring belongs now, or 0 to leave it. */
    class Wait(val target: Int) : Incoming
    /** Capture a screenshot of an image-only page (e.g. e-paper) and send it back via `pick(0, "page")`. */
    data object NeedPicture : Incoming
    /** Scroll down one screen and send the new viewport via `pick(0, "more")` to continue reading. */
    data object ReadScroll : Incoming
    data object NotHeard : Incoming
    data object Failed : Incoming

    /** The server does not know this task any more, so asking again does not help. */
    data object Forgotten : Incoming

    companion object {
        fun parse(json: JSONObject): Incoming {
            return when (val type = json.getString("type")) {
                "heard" -> Heard(json.getString("text"), allows = json.optBoolean("allows"))
                "understood" -> Understood(
                    text = json.getString("say"),
                    audio = audio(json),
                    open = json.getString("open"),
                    openSetting = optional(json, "openSetting"),
                    openApp = optional(json, "openApp"),
                )
                "say" -> Say(
                    text = json.getString("say"),
                    audio = audio(json),
                    target = json.getInt("target"),
                    again = json.getBoolean("again"),
                    done = json.getBoolean("done"),
                    listen = json.optBoolean("listen"),
                    callHome = json.optBoolean("callHome"),
                    offer = json.optJSONObject("offer")?.let {
                        Offer(it.getString("yes"), it.getString("write"), optional(it, "kind"), it.optBoolean("needsScreen", true))
                    },
                    pickText = json.optBoolean("pickText", false),
                    openPicker = json.optBoolean("openPicker", false),
                    readMore = json.optBoolean("readMore", false),
                    choices = strings(json, "choices"),
                )
                "fill" -> Fill(json.getString("say"), audio(json), json.getInt("target"), json.getString("text"))
                "act" -> Act(
                    text = json.getString("say"),
                    audio = audio(json),
                    action = json.getString("action"),
                    target = json.optInt("target", 0),
                    write = optional(json, "text"),
                    submit = json.optBoolean("submit", false),
                    app = optional(json, "app"),
                    direction = optional(json, "direction"),
                    percent = json.optInt("percent", -1),
                    hour = json.optInt("hour", -1),
                    minute = json.optInt("minute", -1),
                    days = intList(json, "days"),
                    risky = json.optBoolean("risky", false),
                    openOnly = json.optBoolean("openOnly", false),
                )
                "find_contact" -> FindContact(json.getString("say"), strings(json, "names"), optional(json, "said"), json.optBoolean("wantsNames"))
                "photo" -> Photo(json.getString("say"), audio(json))
                "wait" -> Wait(json.getInt("target"))
                "need_picture" -> NeedPicture
                "read_scroll" -> ReadScroll
                "error" -> when (json.getString("reason")) {
                    "not_heard" -> NotHeard
                    "forgotten" -> Forgotten
                    else -> Failed
                }
                else -> throw IllegalArgumentException("Unknown message type: $type")
            }
        }

        /** Empty if it is missing or null. For a null, optString would give the word "null". */
        private fun optional(json: JSONObject, key: String): String = if (json.isNull(key)) "" else json.getString(key)

        private fun intList(json: JSONObject, key: String): List<Int> {
            val arr = json.optJSONArray(key) ?: return emptyList()
            return List(arr.length()) { arr.optInt(it, -1) }.filter { it >= 0 }
        }

        private fun strings(json: JSONObject, key: String): List<String> {
            val arr = json.optJSONArray(key) ?: return emptyList()
            return List(arr.length()) { arr.optString(it) }.filter { it.isNotEmpty() }
        }

        private fun audio(json: JSONObject): ByteArray? =
            json.getString("audio").takeIf { it.isNotEmpty() }?.let { Base64.decode(it, Base64.DEFAULT) }
    }
}
