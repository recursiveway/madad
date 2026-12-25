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
    fun speak(wav: ByteArray, people: List<Person>, screen: Screen): String = JSONObject()
        .put("type", "speak")
        .put("audio", Base64.encodeToString(wav, Base64.NO_WRAP))
        .put("names", JSONArray(people.map { it.name }))
        .put("openable", JSONArray(people.filter { it.canOpen }.map { it.name }))
        .put("screen", screen.toJson())
        .toString()

    /** Why a screen is sent during a task. See protocol.ts for what each one means. */
    enum class Why { CHANGED, INTERRUPTED, STUCK }

    fun screen(screen: Screen, why: Why): String = JSONObject()
        .put("type", "screen")
        .put("why", why.name.lowercase())
        .put("screen", screen.toJson())
        .toString()

    fun stop(): String = JSONObject().put("type", "stop").toString()
}

sealed interface Incoming {
    data class Heard(val text: String) : Incoming

    /** Says back what they asked for. If [open] has a name, open that person's chat and send the new screen. */
    class Understood(val text: String, val audio: ByteArray?, val open: String) : Incoming

    /**
     * [audio] is a WAV, or null if the server could not make one.
     * [target] is the number of the label to draw the ring around, or 0.
     * [again] is true when it is the last step in other words.
     */
    class Say(
        val text: String,
        val audio: ByteArray?,
        val target: Int,
        val again: Boolean,
        val done: Boolean,
    ) : Incoming

    /** Nothing new to say. [target] is where the ring belongs now, or 0 to leave it. */
    class Wait(val target: Int) : Incoming
    data object NotHeard : Incoming
    data object Failed : Incoming

    companion object {
        fun parse(raw: String): Incoming {
            val json = JSONObject(raw)
            return when (val type = json.getString("type")) {
                "heard" -> Heard(json.getString("text"))
                "understood" -> Understood(json.getString("say"), audio(json), json.getString("open"))
                "say" -> Say(
                    text = json.getString("say"),
                    audio = audio(json),
                    target = json.getInt("target"),
                    again = json.getBoolean("again"),
                    done = json.getBoolean("done"),
                )
                "wait" -> Wait(json.getInt("target"))
                "error" -> if (json.getString("reason") == "not_heard") NotHeard else Failed
                else -> throw IllegalArgumentException("Unknown message type: $type")
            }
        }

        private fun audio(json: JSONObject): ByteArray? =
            json.getString("audio").takeIf { it.isNotEmpty() }?.let { Base64.decode(it, Base64.DEFAULT) }
    }
}
