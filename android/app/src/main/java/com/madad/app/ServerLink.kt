package com.madad.app

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit

private val http = OkHttpClient.Builder()
    .connectTimeout(5, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .pingInterval(20, TimeUnit.SECONDS)
    .build()

/**
 * The connection for one task. It opens with the first question and closes when the task ends, so nothing
 * is connected in between. If it drops, it connects again by itself, and the server goes on with the task.
 * Both callbacks run on the main thread, and never after [close].
 */
class ServerLink(
    settings: Settings,
    private val onMessage: (Incoming) -> Unit,
    /** It could not be brought back. */
    private val onLost: () -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())

    // The server knows the task by this made-up name, also on a new connection.
    private val address = Request.Builder()
        .url("${settings.serverUrl}/ws?task=${UUID.randomUUID()}")
        .withPassword(settings.serverPassword)
        .build()
    private var socket: WebSocket? = null
    private var closed = false

    /** The question that still waits for an answer, its number, and how many replies to it have come. */
    private var question: JSONObject? = null
    private var id = 0
    private var seen = 0
    private var retryIndex = 0

    /** Opens the TLS + WebSocket connection early (e.g. while the user speaks) so sending has zero connect delay. */
    fun preconnect() {
        if (!closed && socket == null) connect()
    }

    fun ask(question: JSONObject) {
        this.question = question.put("id", ++id)
        seen = 0
        retryIndex = 0
        deliver()
    }

    /** Replies that are still to come for the last question no longer matter. */
    fun dropQuestion() {
        question = null
        id++
    }

    fun close() {
        closed = true
        // Messages sent before the socket is open wait in OkHttp's queue, and so does this one.
        socket?.send(Outgoing.stop())
        socket?.close(1000, null)
        socket = null
    }

    private fun deliver() {
        val question = question ?: return
        (socket ?: connect()).send(question.put("seen", seen).toString())
    }

    private fun receive(id: Int?, message: Incoming) {
        if (question == null || (id != null && id != this.id)) return // An answer to an older question.
        seen++
        retryIndex = 0
        if (message.isLast) question = null
        onMessage(message)
    }

    private fun lost(which: WebSocket, refused: Boolean) {
        if (closed || which !== socket) return
        socket = null
        if (question == null) return // Nothing is missing yet. The next question connects again.
        if (refused || retryIndex >= RETRY_DELAYS.size) {
            closed = true
            onLost()
        } else {
            val delayMs = RETRY_DELAYS[retryIndex++]
            main.postDelayed({ if (!closed && socket == null) deliver() }, delayMs)
        }
    }

    private fun connect(): WebSocket = http.newWebSocket(
        address,
        object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                val (id, message) = runCatching {
                    val json = JSONObject(text)
                    (if (json.has("id")) json.getInt("id") else null) to Incoming.parse(json)
                }
                    .onFailure { Log.e(TAG, "Could not read a message from the server", it) }
                    .getOrDefault(null to Incoming.Failed)
                main.post { if (!closed && webSocket === socket) receive(id, message) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.e(TAG, "Lost the server", t)
                main.post { lost(webSocket, refused = response?.code == 401) }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                main.post { lost(webSocket, refused = false) }
            }
        },
    ).also { socket = it }

    private companion object {
        // Exponential backoff across brief mobile/tunnel drops (19s total tolerance before giving up).
        val RETRY_DELAYS = longArrayOf(1_000L, 2_000L, 3_000L, 5_000L, 8_000L)
    }
}

private fun Request.Builder.withPassword(password: String) = header("Authorization", "Bearer $password")

/** The two plain requests that the setup screen makes. */
object ServerSetup {
    /** Throws [IOException] with a readable message if the server cannot be used. */
    suspend fun check(settings: Settings) {
        fetch(Request.Builder().url("${settings.serverUrl}/health").withPassword(settings.serverPassword).build())
    }

    /** Saves the offline lines in Madad's voice in parallel. This is also a real test of the Sarvam key. */
    suspend fun downloadPhrases(context: Context, settings: Settings) = coroutineScope {
        Phrase.entries.filterNot { it.file(context).exists() }.chunked(4).forEach { batch ->
            batch.map { phrase ->
                async(Dispatchers.IO) {
                    val body = JSONObject().put("text", phrase.text).toString().toRequestBody("application/json".toMediaType())
                    val request = Request.Builder().url("${settings.serverUrl}/api/tts").withPassword(settings.serverPassword)
                    val wav = fetch(request.post(body).build())
                    phrase.file(context).writeBytes(wav)
                }
            }.awaitAll()
        }
    }

    private suspend fun fetch(request: Request): ByteArray = withContext(Dispatchers.IO) {
        http.newCall(request).execute().use { response ->
            val body = response.body?.bytes() ?: ByteArray(0)
            if (response.code == 401) throw IOException("The password is wrong.")
            if (!response.isSuccessful) throw IOException("${response.code}: ${String(body).take(300)}")
            body
        }
    }
}
