package com.madad.app

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaDataSource
import android.media.MediaPlayer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import java.util.Locale
import kotlin.coroutines.resume

/**
 * Lines Madad must be able to say without the server. Setup downloads them in Madad's own voice.
 * Until then, the phone's built-in Hindi voice says them.
 */
enum class Phrase(val text: String) {
    BLOCKED("यहाँ मैं मदद नहीं कर सकता।"),
    LOCKED("फ़ोन लॉक है। पहले फ़ोन अनलॉक कीजिए।"),
    NOT_HEARD("मुझे सुनाई नहीं दिया। बटन दबाकर फिर से बोलिए।"),
    NOT_HEARD_IN_CALL("कॉल के बीच मुझे आपकी आवाज़ नहीं आती। कॉल ख़त्म होने पर फिर से बटन दबाइए।"),
    FAILED("कुछ गड़बड़ हो गई। थोड़ी देर बाद फिर से बटन दबाइए।"),
    NO_NETWORK("इंटरनेट नहीं चल रहा है। घर में किसी से देखने को कहिए।"),
    NO_MIC("माइक चालू नहीं है। घर में किसी से मदद ऐप खोलने को कहिए।"),
    NO_CAMERA("कैमरा चालू नहीं है। घर में किसी से मदद ऐप खोलने को कहिए।"),
    RESTING("मैं अब रुक रहा हूँ। ज़रूरत हो तो फिर से बटन दबाइए।"),
    WAIT("ज़रा रुकिए, मैं देख रहा हूँ।"),
    CALL_HOME("आप नाम दबाकर घर वालों को फ़ोन भी कर सकते हैं।"),
    PRESS_CALL("नंबर लिख दिया है। अब फ़ोन वाला बटन दबाइए।");

    /** The name changes with the text, so an edited line is downloaded again. */
    fun file(context: Context) = File(context.filesDir, "phrase-$name-${text.hashCode()}.wav")
}

/** Speaks one thing at a time. Every function returns when the speech ends, and cancelling stops it. */
class Speaker(private val context: Context) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    /** The volume before Madad turned it up, and the one it chose. */
    @Volatile // The screen is read on another thread.
    private var turnedUp: Pair<Int, Int>? = null

    private var phoneVoiceReady = false
    private val phoneVoice: TextToSpeech = TextToSpeech(context) { status -> onPhoneVoiceReady(status) }

    private fun onPhoneVoiceReady(status: Int) {
        if (status != TextToSpeech.SUCCESS) return
        phoneVoice.setAudioAttributes(attributes)
        phoneVoice.setSpeechRate(0.85f)
        phoneVoiceReady = phoneVoice.setLanguage(Locale.forLanguageTag("hi-IN")) >= TextToSpeech.LANG_AVAILABLE
    }

    suspend fun say(phrase: Phrase) {
        val file = phrase.file(context)
        val wav = withContext(Dispatchers.IO) { if (file.exists()) file.readBytes() else null }
        say(phrase.text, wav)
    }

    /** Plays [wav], or lets the phone's own voice read [text] when there is no usable audio. */
    suspend fun say(text: String, wav: ByteArray?) = lowerOtherSound {
        if (wav == null || !play(wav)) readAloud(text)
    }

    /**
     * Turns the volume up for a task if it is so low that they would hear nothing, and wonder why the
     * button does not work. It is left alone during a call.
     */
    fun makeAudible() {
        val was = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
        val enough = (audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC) * ENOUGH).toInt()
        if (was >= enough || audio.isVolumeFixed || inCall()) return
        // Some phones refuse this in Do Not Disturb. The card still shows the words.
        runCatching { audio.setStreamVolume(AudioManager.STREAM_MUSIC, enough, 0) }
            .onSuccess { turnedUp = (turnedUp?.first ?: was) to enough }
    }

    /** Puts the volume back after the task, unless they changed it themselves meanwhile. */
    fun restoreVolume() {
        val (was, chosen) = turnedUp ?: return
        turnedUp = null
        if (audio.getStreamVolume(AudioManager.STREAM_MUSIC) != chosen) return
        runCatching { audio.setStreamVolume(AudioManager.STREAM_MUSIC, was, 0) }
    }

    /** True while the volume is the one that [makeAudible] chose, and not theirs. */
    val hasRaisedVolume: Boolean
        get() = turnedUp?.second == audio.getStreamVolume(AudioManager.STREAM_MUSIC)

    private fun inCall() = audio.mode == AudioManager.MODE_IN_CALL || audio.mode == AudioManager.MODE_IN_COMMUNICATION

    private suspend fun play(wav: ByteArray): Boolean = suspendCancellableCoroutine { waiting ->
        val player = MediaPlayer()
        fun finish(ok: Boolean) {
            player.release()
            if (waiting.isActive) waiting.resume(ok)
        }
        waiting.invokeOnCancellation { player.release() }
        try {
            player.setAudioAttributes(attributes)
            player.setDataSource(Bytes(wav))
            player.setOnCompletionListener { finish(true) }
            player.setOnErrorListener { _, what, extra ->
                Log.e(TAG, "Playing the voice failed: $what/$extra")
                finish(false)
                true
            }
            player.prepare() // The audio is already in memory, so this is quick.
            player.start()
        } catch (e: Exception) {
            Log.e(TAG, "Playing the voice failed", e)
            finish(false)
        }
    }

    private suspend fun readAloud(text: String) {
        if (!phoneVoiceReady) {
            Log.w(TAG, "This phone has no Hindi voice, so this was not spoken: $text")
            return
        }
        suspendCancellableCoroutine { waiting ->
            fun finish() {
                if (waiting.isActive) waiting.resume(Unit)
            }
            phoneVoice.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String) = Unit
                override fun onDone(id: String) = finish()
                override fun onStop(id: String, interrupted: Boolean) = finish()

                @Deprecated("Deprecated in Java")
                override fun onError(id: String) = finish()
            })
            waiting.invokeOnCancellation { phoneVoice.stop() }
            if (phoneVoice.speak(text, TextToSpeech.QUEUE_FLUSH, null, "madad") != TextToSpeech.SUCCESS) finish()
        }
    }

    /** Turns other sound down while Madad speaks. A call is left alone, or it could be put on hold. */
    private suspend fun lowerOtherSound(speak: suspend () -> Unit) {
        if (inCall()) return speak()

        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(attributes)
            .build()
        audio.requestAudioFocus(request)
        try {
            speak()
        } finally {
            audio.abandonAudioFocusRequest(request)
        }
    }

    fun release() {
        restoreVolume()
        phoneVoice.shutdown()
    }

    private companion object {
        const val ENOUGH = 0.55f
    }

    private class Bytes(private val data: ByteArray) : MediaDataSource() {
        override fun getSize() = data.size.toLong()
        override fun close() = Unit
        override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
            if (position >= data.size) return -1
            val count = minOf(size, data.size - position.toInt())
            data.copyInto(buffer, offset, position.toInt(), position.toInt() + count)
            return count
        }
    }
}
