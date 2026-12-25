package com.madad.app

import android.graphics.Rect
import android.util.Base64
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

// The messages the phone and the server exchange over the WebSocket, as JSON text.
// The TypeScript copy is server/src/protocol.ts. Change both together.

class Label(
    /** Empty for an icon that can be tapped but that the app gave no name. */
    val text: String,
    /** button, input, switch, image or text. */
    val role: String,
    val tappable: Boolean,
    /** Where it is, in screen pixels. */
    val box: Rect,
    /** Where the text is, and what the finger should land on. Often the same. These stay on the phone. */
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
                append('|').append(label.text.ifEmpty { roughPlace(label.box) })
            }
        }.replace(DIGITS, "").hashCode()
    }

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
    fun speak(wav: ByteArray, names: List<String>, screen: Screen): String = JSONObject()
        .put("type", "speak")
        .put("audio", Base64.encodeToString(wav, Base64.NO_WRAP))
        .put("names", JSONArray(names))
        .put("screen", screen.toJson())
        .toString()

    fun screen(screen: Screen): String = JSONObject()
        .put("type", "screen")
        .put("screen", screen.toJson())
        .toString()

    fun stop(): String = JSONObject().put("type", "stop").toString()
}

sealed interface Incoming {
    data class Heard(val text: String) : Incoming

    /**
     * [audio] is a WAV, or null if the server could not make one.
     * [target] is the number of the label to draw the ring around, or 0.
     */
    class Say(val text: String, val audio: ByteArray?, val target: Int, val done: Boolean) : Incoming

    /** Nothing new to say. [target] is where the ring belongs now, or 0 to leave it. */
    class Wait(val target: Int) : Incoming
    data object NotHeard : Incoming
    data object Failed : Incoming

    companion object {
        fun parse(raw: String): Incoming {
            val json = JSONObject(raw)
            return when (val type = json.getString("type")) {
                "heard" -> Heard(json.getString("text"))
                "say" -> Say(
                    text = json.getString("say"),
                    audio = json.getString("audio").takeIf { it.isNotEmpty() }
                        ?.let { Base64.decode(it, Base64.DEFAULT) },
                    target = json.getInt("target"),
                    done = json.getBoolean("done"),
                )
                "wait" -> Wait(json.getInt("target"))
                "error" -> if (json.getString("reason") == "not_heard") NotHeard else Failed
                else -> throw IllegalArgumentException("Unknown message type: $type")
            }
        }
    }
}
