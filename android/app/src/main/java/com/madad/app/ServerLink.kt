package com.madad.app

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import kotlinx.coroutines.Dispatchers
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
import java.util.concurrent.TimeUnit

private val http = OkHttpClient.Builder()
    .connectTimeout(8, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .pingInterval(20, TimeUnit.SECONDS)
    .build()

/**
 * The socket for one task. It opens when the button is pressed and closes when the task ends, so
 * nothing is connected in between. Both callbacks run on the main thread, and never after [close].
 */
class ServerLink(
    serverUrl: String,
    private val onMessage: (Incoming) -> Unit,
    private val onLost: () -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private var closed = false

    // Messages sent before the socket is open wait in OkHttp's queue.
    private val socket: WebSocket = http.newWebSocket(
        Request.Builder().url("$serverUrl/ws").build(),
        object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                val message = runCatching { Incoming.parse(text) }
                    .onFailure { Log.e(TAG, "Could not read a message from the server", it) }
                    .getOrDefault(Incoming.Failed)
                main.post { if (!closed) onMessage(message) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.e(TAG, "Lost the server", t)
                lost()
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                lost()
            }

            private fun lost() {
                main.post {
                    if (!closed) {
                        closed = true
                        onLost()
                    }
                }
            }
        },
    )

    fun send(message: String) {
        socket.send(message)
    }

    fun close() {
        closed = true
        socket.send(Outgoing.stop())
        socket.close(1000, null)
    }
}

/** The two plain requests that the setup screen makes. */
object ServerSetup {
    /** Throws [IOException] with a readable message if the server cannot be used. */
    suspend fun check(serverUrl: String) {
        fetch(Request.Builder().url("$serverUrl/health").build())
    }

    /** Saves the offline lines in Madad's voice. This is also a real test of the Sarvam key. */
    suspend fun downloadPhrases(context: Context, serverUrl: String) {
        for (phrase in Phrase.entries) {
            val file = phrase.file(context)
            if (file.exists()) continue
            val body = JSONObject().put("text", phrase.text).toString().toRequestBody("application/json".toMediaType())
            val wav = fetch(Request.Builder().url("$serverUrl/api/tts").post(body).build())
            withContext(Dispatchers.IO) { file.writeBytes(wav) }
        }
    }

    private suspend fun fetch(request: Request): ByteArray = withContext(Dispatchers.IO) {
        http.newCall(request).execute().use { response ->
            val body = response.body?.bytes() ?: ByteArray(0)
            if (!response.isSuccessful) throw IOException("${response.code}: ${String(body).take(300)}")
            body
        }
    }
}
