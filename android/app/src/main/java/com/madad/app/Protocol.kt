package com.madad.app

import android.graphics.Rect
import android.util.Base64
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

// The messages the phone and the server exchange over the WebSocket, as JSON text.
// The TypeScript copy is server/src/protocol.ts. Change both together.

class Label(
    /** Its name, such as the chat's name in a row. Empty for an icon that the app gave no name. */
    val text: String,
    /** The other texts in the same row or button, such as the last message and the time. */
    val more: List<String>,
    /** button, input, switch, image or text. */
    val role: String,
    val tappable: Boolean,
    /** Where it is, in screen pixels. */
    val box: Rect,
    /** What holds [text], and what the finger should land on. Often the same. These stay on the phone. */
    val node: AccessibilityNodeInfo,
    val press: AccessibilityNodeInfo,
)

data class Screen(
    val app: String,
    val appName: String,
    val title: String,
    val width: Int,
    val height: Int,
    /** The server calls these by number, starting at 1. */
    val labels: List<Label>,
    val screenshot: String? = null,
) {
    /**
     * Changes only when the screen really changes. Digits are left out so that a call timer or a
     * clock does not count, and so is text being typed. Icons without a name count by rough place,
     * so that a screen with only icons is noticed too.
     */
    val digest: Int by lazy {
        buildString {
            append(app).append('|').append(title)
            for (label in labels) {
                if (label.role == "input") continue
                append('|').append(nameOf(label))
                label.more.forEach { append('/').append(it) }
            }
        }.replace(DIGITS, "").hashCode()
    }

    /** True when most of what was here still is, for example when only a message arrived. */
    fun isSamePageAs(other: Screen): Boolean {
        if (app != other.app) return false
        val here = labels.map(::nameOf).toSet()
        val there = other.labels.map(other::nameOf).toSet()
        return here.intersect(there).size * 2 >= maxOf(here.size, there.size)
    }

    private fun nameOf(label: Label) = label.text.ifEmpty { roughPlace(label.box) }

    /** Letters, because the digest ignores digits. */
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
        }))
        .apply { if (screenshot != null) put("screenshot", screenshot) }

    private fun perMille(pixels: Int, of: Int) = (pixels * 1000 / of.coerceAtLeast(1)).coerceIn(0, 1000)

    private companion object {
        val DIGITS = Regex("\\d+")
    }
}

object Outgoing {
    fun speak(wav: ByteArray, people: List<Person>, screen: Screen): JSONObject = JSONObject()
        .put("type", "speak")
        .put("audio", Base64.encodeToString(wav, Base64.NO_WRAP))
        .put("names", JSONArray(people.map { it.name }))
        .put("openable", JSONArray(people.filter { it.canOpen }.map { it.name }))
        .put("alsoCalled", JSONObject(people.associate { it.name to JSONArray(it.otherNames) }))
        .put("screen", screen.toJson())

    /** Why a screen is sent during a task. See protocol.ts for what each one means. */
    enum class Why { CHANGED, INTERRUPTED, STUCK }

    fun screen(screen: Screen, why: Why): JSONObject = JSONObject()
        .put("type", "screen")
        .put("why", why.name.lowercase())
        .put("screen", screen.toJson())

    fun photo(jpeg: ByteArray): JSONObject = JSONObject()
        .put("type", "photo")
        .put("photo", Base64.encodeToString(jpeg, Base64.NO_WRAP))

    fun stop(): String = JSONObject().put("type", "stop").toString()
}

sealed interface Incoming {
    /** False when more replies to the same question follow. */
    val isLast: Boolean get() = true

    data class Heard(val text: String) : Incoming {
        override val isLast get() = false
    }

    /** Says back what they asked for. If [open] has a name, open that person's chat and send the new screen. */
    class Understood(val text: String, val audio: ByteArray?, val open: String) : Incoming {
        override val isLast get() = open.isNotEmpty()
    }

    /**
     * [audio] is a WAV, or null if the server could not make one.
     * [target] is the number of the label to draw the ring around, or 0.
     * [again] is true when it follows no progress, so it does not earn them new patience.
     * [listen] is true when it is a question, so the microphone opens after it.
     * [callHome] is true when only a person can help now.
     */
    class Say(
        val text: String,
        val audio: ByteArray?,
        val target: Int,
        val again: Boolean,
        val done: Boolean,
        val listen: Boolean,
        val callHome: Boolean,
    ) : Incoming

    /** They asked about a paper. Say this, open the camera, or go back to it, and send the photo that they take. */
    class Photo(val text: String, val audio: ByteArray?) : Incoming

    /** Nothing new to say. [target] is where the ring belongs now, or 0 to leave it. */
    class Wait(val target: Int) : Incoming
    data object NotHeard : Incoming
    data object Failed : Incoming

    /** The server does not know this task any more, so asking again does not help. */
    data object Forgotten : Incoming

    companion object {
        fun parse(json: JSONObject): Incoming {
            return when (val type = json.getString("type")) {
                "heard" -> Heard(json.getString("text"))
                "understood" -> Understood(json.getString("say"), audio(json), json.getString("open"))
                "say" -> Say(
                    text = json.getString("say"),
                    audio = audio(json),
                    target = json.getInt("target"),
                    again = json.getBoolean("again"),
                    done = json.getBoolean("done"),
                    listen = json.optBoolean("listen"),
                    callHome = json.optBoolean("callHome"),
                )
                "photo" -> Photo(json.getString("say"), audio(json))
                "wait" -> Wait(json.getInt("target"))
                "error" -> when (json.getString("reason")) {
                    "not_heard" -> NotHeard
                    "forgotten" -> Forgotten
                    else -> Failed
                }
                else -> throw IllegalArgumentException("Unknown message type: $type")
            }
        }

        private fun audio(json: JSONObject): ByteArray? =
            json.getString("audio").takeIf { it.isNotEmpty() }?.let { Base64.decode(it, Base64.DEFAULT) }
    }
}
