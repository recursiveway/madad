package com.madad.app

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.sqrt

/** Records one spoken request and stops by itself when the person stops talking. */
class Recorder {
    @Volatile
    private var finishNow = false

    /** Pressing the button again while speaking means "I am done". */
    fun finish() {
        finishNow = true
    }

    /** A 16 kHz mono WAV, or null if nobody spoke. The microphone permission must already be granted. */
    @SuppressLint("MissingPermission")
    suspend fun record(): ByteArray? = withContext(Dispatchers.IO) {
        finishNow = false
        val bufferSize = maxOf(
            AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT),
            FRAME * 2 * 4,
        )
        val mic = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufferSize,
        )
        try {
            if (mic.state != AudioRecord.STATE_INITIALIZED) {
                Log.e(TAG, "The microphone could not be opened")
                return@withContext null
            }
            mic.startRecording()
            listen(mic)
        } finally {
            mic.release()
        }
    }

    private suspend fun listen(mic: AudioRecord): ByteArray? {
        val pcm = ByteArrayOutputStream()
        val frame = ShortArray(FRAME)
        val bytes = ByteBuffer.allocate(FRAME * 2).order(ByteOrder.LITTLE_ENDIAN)

        var quietest = Double.MAX_VALUE
        var spokenFrames = 0
        var silentFrames = 0
        var frames = 0
        var peak = 0

        while (frames < MAX_FRAMES && !finishNow) {
            currentCoroutineContext().ensureActive()
            val read = mic.read(frame, 0, FRAME)
            if (read <= 0) {
                Log.e(TAG, "Reading the microphone failed with code $read")
                break
            }
            frames++
            bytes.clear()
            for (i in 0 until read) bytes.putShort(frame[i])
            pcm.write(bytes.array(), 0, read * 2)

            var sum = 0.0
            for (i in 0 until read) {
                sum += frame[i].toDouble() * frame[i]
                peak = maxOf(peak, abs(frame[i].toInt()))
            }
            val loudness = sqrt(sum / read)
            quietest = minOf(quietest, loudness)

            // Louder than the room counts as speech. The upper limit is for someone who starts
            // talking at once, before we have heard how quiet the room is.
            if (loudness > (quietest * 3).coerceIn(MIN_SPEECH, MAX_SPEECH)) {
                spokenFrames++
                silentFrames = 0
            } else {
                silentFrames++
            }

            val spoke = spokenFrames >= MIN_SPOKEN_FRAMES
            if (spoke && silentFrames >= END_SILENCE_FRAMES) break
            if (!spoke && frames >= GIVE_UP_FRAMES) break
        }

        // A peak of 0 means Android is giving us silence instead of the microphone.
        Log.i(TAG, "Recorded ${frames / 10.0}s, spoken ${spokenFrames / 10.0}s, peak $peak")
        return if (spokenFrames >= MIN_SPOKEN_FRAMES) wav(pcm.toByteArray()) else null
    }

    private fun wav(pcm: ByteArray): ByteArray =
        ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray()).putInt(36 + pcm.size).put("WAVE".toByteArray())
            .put("fmt ".toByteArray()).putInt(16)
            .putShort(1) // PCM
            .putShort(1) // mono
            .putInt(RATE).putInt(RATE * 2)
            .putShort(2).putShort(16)
            .put("data".toByteArray()).putInt(pcm.size)
            .put(pcm)
            .array()

    private companion object {
        const val RATE = 16_000
        const val FRAME = RATE / 10 // 100 ms
        const val MAX_FRAMES = 200 // 20 s. Sarvam accepts up to 30 s.
        const val GIVE_UP_FRAMES = 70 // 7 s without a word
        const val END_SILENCE_FRAMES = 18 // 1.8 s, because older people pause while they think
        const val MIN_SPOKEN_FRAMES = 3
        const val MIN_SPEECH = 250.0
        const val MAX_SPEECH = 1500.0
    }
}
