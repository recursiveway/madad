package com.madad.app

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

const val TAG = "Madad"

/**
 * Runs one task from the button press to "ho gaya":
 *
 *     press -> LISTENING -> THINKING -> SPEAKING -> WATCHING -> (screen changes) -> THINKING -> ...
 *
 * The screen is read only between a press and the end of that task. Everything here runs on the
 * main thread, so at most one question to the server is open at any time.
 */
class MadadService : AccessibilityService() {
    private enum class Mode(val look: HelpButton.Look) {
        IDLE(HelpButton.Look.READY),
        LISTENING(HelpButton.Look.LISTENING),
        THINKING(HelpButton.Look.THINKING),
        SPEAKING(HelpButton.Look.SPEAKING),
        WATCHING(HelpButton.Look.READY),
    }

    private val scope: CoroutineScope = MainScope()
    private lateinit var settings: Settings
    private lateinit var speaker: Speaker
    private lateinit var reader: ScreenReader
    private val recorder = Recorder()
    private var button: HelpButton? = null
    private var ring: Ring? = null

    private var mode = Mode.IDLE

    /** What Madad is doing in this mode. Entering a new mode cancels it. */
    private var current: Job? = null

    // The task. All of this is cleared by endTask().
    private var link: ServerLink? = null

    /** True once the server has understood a request, so there is something to guide. */
    private var understood = false
    private var lastScreen: Screen? = null
    private var lastSentAt = 0L
    private var lastStep: Incoming.Say? = null
    private var lastSpokeAt = 0L
    private var remindersLeft = 0
    private var inMoneyApp = false

    /** The check that follows a screen change, and whether the screen changed again since it began. */
    private var look: Job? = null
    private var changedAgain = false

    /** What the ring is around, and the loop that keeps the ring on it. */
    private var pointed: Label? = null
    private var following: Job? = null

    override fun onServiceConnected() {
        settings = Settings(this)
        speaker = Speaker(this)
        reader = ScreenReader(this)
        button?.detach()
        ring?.detach()
        ring = Ring(this).also { it.attach() }
        button = HelpButton(this, settings, onPress = ::onPress, onStop = ::onStop).also { it.attach() }
        Log.i(TAG, "Ready")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        // Outside a task, screen changes are ignored without looking at them.
        if (mode == Mode.WATCHING) lookSoon()
    }

    override fun onInterrupt() = Unit

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        button?.keepOnScreen()
    }

    override fun onDestroy() {
        endTask()
        scope.cancel()
        button?.detach()
        ring?.detach()
        if (::speaker.isInitialized) speaker.release()
        super.onDestroy()
    }

    // --- Buttons ---

    private fun onPress() {
        when (mode) {
            Mode.LISTENING -> recorder.finish()
            Mode.THINKING -> Unit // The answer is on its way. The stop button still works.
            Mode.IDLE, Mode.SPEAKING, Mode.WATCHING -> listen()
        }
    }

    private fun onStop() {
        endTask()
        enter(Mode.IDLE) {}
    }

    // --- Modes ---

    /** Switches mode. Call it last in a block, because it cancels the block that called it. */
    private fun enter(next: Mode, block: suspend CoroutineScope.() -> Unit) {
        current?.cancel()
        mode = next
        button?.show(next.look, taskRunning = link != null)
        current = scope.launch(block = block)
    }

    private fun listen() = enter(Mode.LISTENING) {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return@enter announce(Phrase.NO_MIC)
        }
        // Say no before they speak, not after.
        if (reader.read() == null) return@enter refuse()

        beep()
        val request = recorder.record() ?: return@enter announce(Phrase.NOT_HEARD)
        val screen = reader.read() ?: return@enter refuse()
        ask(screen) { Outgoing.speak(request, settings.names, it) }
    }

    /** Adds a picture to [read], sends it, and waits for the server's answer to arrive in [onMessage]. */
    private fun ask(read: Screen, message: (Screen) -> String) = enter(Mode.THINKING) {
        val screen = photograph(read) ?: return@enter refuse()
        val link = link ?: ServerLink(settings.serverUrl, ::onMessage, ::onLost).also { link = it }
        lastScreen = screen
        lastSentAt = now()
        link.send(message(screen))
        button?.show(mode.look, taskRunning = true)

        delay(ANSWER_TIMEOUT)
        Log.e(TAG, "The server did not answer in time")
        endTask()
        announce(Phrase.FAILED)
    }

    private fun announce(phrase: Phrase) = enter(Mode.SPEAKING) {
        speaker.say(phrase)
        lastSpokeAt = now()
        watchOrRest()
    }

    /** A banking or UPI app is open. Says so once, and stays quiet until the person leaves it. */
    private fun refuse() {
        inMoneyApp = true
        remindersLeft = 0
        announce(Phrase.BLOCKED)
    }

    private fun watchOrRest() {
        if (understood) watch() else {
            endTask()
            enter(Mode.IDLE) {}
        }
    }

    /** Waits for the screen to change. Repeats the step if nothing happens, then gives up. */
    private fun watch() = enter(Mode.WATCHING) {
        lookSoon() // It may have changed while Madad was speaking.
        while (remindersLeft > 0) {
            delay(lastSpokeAt + REMIND_AFTER - now())
            remindersLeft--
            lastStep?.let { speaker.say(it.text, it.audio) }
            lastSpokeAt = now()
        }
        delay(lastSpokeAt + GIVE_UP_AFTER - now())
        endTask()
        announce(Phrase.RESTING)
    }

    private fun lookSoon() {
        if (look?.isActive == true) {
            changedAgain = true
            return
        }
        look = scope.launch {
            do {
                // Let the new screen settle, and never ask the server too often.
                delay(maxOf(SETTLE, lastSentAt + MIN_GAP - now()))
                changedAgain = false
                if (mode != Mode.WATCHING) return@launch

                val screen = reader.read()
                if (mode != Mode.WATCHING) return@launch
                if (screen == null) {
                    if (!inMoneyApp) refuse()
                } else {
                    inMoneyApp = false
                    if (screen.digest != lastScreen?.digest) ask(screen, Outgoing::screen)
                }
            } while (changedAgain && mode == Mode.WATCHING)
        }
    }

    // --- Ring ---

    /** Puts the ring around [label], or takes it away. */
    private fun pointAt(label: Label?) {
        pointed = label
        following?.cancel()
        following = null
        if (label == null) {
            ring?.hide()
            return
        }
        following = scope.launch {
            while (true) {
                // It moves with the button when the page scrolls, and goes when the button is gone.
                val box = reader.locate(label)
                if (box != null) ring?.show(box) else ring?.hide()
                delay(FOLLOW)
            }
        }
    }

    /** Takes the picture without the ring in it, or the model would take the ring for part of the app. */
    private suspend fun photograph(screen: Screen): Screen? {
        following?.cancel()
        if (ring?.hide() == true) delay(RING_GONE)
        return reader.withPicture(screen).also { pointAt(pointed) }
    }

    /** Stops looking at the screen and forgets the task. */
    private fun endTask() {
        link?.close()
        link = null
        look?.cancel()
        look = null
        understood = false
        lastScreen = null
        pointAt(null)
        lastStep = null
        remindersLeft = 0
        inMoneyApp = false
    }

    // --- Server ---

    private fun onMessage(message: Incoming) {
        // An answer to an older question, for example after the button was pressed again.
        if (mode != Mode.THINKING) return

        when (message) {
            is Incoming.Heard -> {
                understood = true
                pointAt(null) // They want something new, so the old step no longer counts.
            }
            is Incoming.Say -> {
                if (message.done) {
                    endTask()
                } else {
                    lastStep = message
                    remindersLeft = REMINDERS
                    pointAt(labelNumber(message.target))
                }
                enter(Mode.SPEAKING) {
                    speaker.say(message.text, message.audio)
                    lastSpokeAt = now()
                    watchOrRest()
                }
            }
            is Incoming.Wait -> {
                labelNumber(message.target)?.let(::pointAt)
                watch()
            }
            Incoming.NotHeard -> announce(Phrase.NOT_HEARD)
            Incoming.Failed -> {
                endTask()
                announce(Phrase.FAILED)
            }
        }
    }

    /** The server answers about the last screen it was sent, and counts from 1. */
    private fun labelNumber(target: Int): Label? = lastScreen?.labels?.getOrNull(target - 1)

    private fun onLost() {
        endTask()
        announce(Phrase.NO_NETWORK)
    }

    // --- Small things ---

    private suspend fun beep() {
        // ToneGenerator throws when the phone has no free audio track. The beep is not worth failing for.
        val tone = runCatching { ToneGenerator(AudioManager.STREAM_MUSIC, 80) }.getOrNull() ?: return
        try {
            tone.startTone(ToneGenerator.TONE_PROP_BEEP, 150)
            delay(250) // So that the recording does not start with the beep.
        } finally {
            tone.release()
        }
    }

    private fun now() = SystemClock.elapsedRealtime()

    private companion object {
        const val SETTLE = 800L
        const val MIN_GAP = 2_500L
        const val REMINDERS = 2
        const val REMIND_AFTER = 20_000L
        const val GIVE_UP_AFTER = 60_000L
        const val ANSWER_TIMEOUT = 60_000L
        const val FOLLOW = 300L
        const val RING_GONE = 80L
    }
}
