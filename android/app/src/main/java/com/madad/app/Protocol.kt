package com.madad.app

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

// The messages the phone and the server exchange over the WebSocket, as JSON text.
// The TypeScript copy is server/src/protocol.ts. Change both together.

data class Label(
    val text: String,
    /** button, input, switch, image or text. */
    val role: String,
    /** Rough place on the screen, such as "bottom right". */
    val where: String,
    val tappable: Boolean,
)

data class Screen(
    val app: String,
    val appName: String,
    val title: String,
    val labels: List<Label>,
    val screenshot: String? = null,
    val screenshotFailed: Boolean = false,
) {
    /**
     * Changes only when the screen really changes. Digits are left out so that a call timer or a
     * clock does not count, and so is text being typed.
     */
    val digest: Int by lazy {
        buildString {
            append(app).append('|').append(title)
            labels.forEach { if (it.role != "input") append('|').append(it.text) }
        }.replace(DIGITS, "").hashCode()
    }

    fun toJson(): JSONObject = JSONObject()
        .put("app", app)
        .put("appName", appName)
        .put("title", title)
        .put("labels", JSONArray(labels.map {
            JSONObject()
                .put("text", it.text)
                .put("role", it.role)
                .put("where", it.where)
                .put("tappable", it.tappable)
        }))
        .put("screenshotFailed", screenshotFailed)
        .apply { if (screenshot != null) put("screenshot", screenshot) }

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

    /** [audio] is a WAV, or null if the server could not make one. */
    class Say(val text: String, val audio: ByteArray?, val done: Boolean) : Incoming
    data object Wait : Incoming
    data object NeedScreenshot : Incoming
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
                    done = json.getBoolean("done"),
                )
                "wait" -> Wait
                "need_screenshot" -> NeedScreenshot
                "error" -> if (json.getString("reason") == "not_heard") NotHeard else Failed
                else -> throw IllegalArgumentException("Unknown message type: $type")
            }
        }
    }
}
