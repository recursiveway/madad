package com.madad.app

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Rect
import android.media.AudioManager
import android.media.ToneGenerator
import android.net.ConnectivityManager
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import com.madad.app.Outgoing.Why
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

const val TAG = "Madad"

/**
 * True when Madad should watch accessibility screen changes and forward them to the server.
 * Never watches while reading text aloud, or while speaking a question/confirmation where Madad
 * is waiting for the user's answer (preventing self-interruption from background UI animations).
 */
internal fun shouldWatchScreen(
    canPickText: Boolean,
    isWatching: Boolean,
    isSpeaking: Boolean,
    understood: Boolean,
    expectingAnswer: Boolean,
    hasOffer: Boolean,
): Boolean {
    if (canPickText) return false
    if (isWatching) return true
    return isSpeaking && understood && !expectingAnswer && !hasOffer
}

/**
 * Runs one task from the button press to "ho gaya":
 *
 *     press -> LISTENING -> THINKING -> SPEAKING -> WATCHING -> (screen changes) -> CHECKING -> SPEAKING -> ...
 *
 * If they ask for a person whose number was saved, THINKING also opens that person's chat. It can open a
 * page of the settings or an app in the same way, if the server asks for one that Madad allows. After a
 * question from Madad, SPEAKING goes to LISTENING by itself. If they ask about a paper, it goes
 *
 *     press -> LISTENING -> THINKING -> PHOTO -> (they take a photo) -> THINKING -> SPEAKING
 *
 * The screen is read only between a press and the end of that task. Everything here runs on the
 * main thread, so at most one question to the server is open at any time.
 */
class MadadService : AccessibilityService() {
    private enum class Mode(val look: HelpButton.Look) {
        IDLE(HelpButton.Look.READY),
        LISTENING(HelpButton.Look.LISTENING),

        /** They spoke, and wait for an answer. */
        THINKING(HelpButton.Look.THINKING),

        /** The server looks at a changed screen. They do not wait for that, and the last step still counts. */
        CHECKING(HelpButton.Look.READY),
        SPEAKING(HelpButton.Look.SPEAKING),
        WATCHING(HelpButton.Look.READY),

        /** The camera is open, and they take the photo of a paper. Madad does not look at the screen meanwhile. */
        PHOTO(HelpButton.Look.READY),

        /** The user is tapping which text block on screen they want Madad to read in Hindi. */
        PICKING(HelpButton.Look.READY),

        /** The task is over. The card stays a little, to hear it again or to call somebody. */
        CLOSING(HelpButton.Look.READY),
    }

    /** Something Madad says. It is on the card meanwhile, and can be heard again. */
    private class Speech(val text: String, val speak: suspend () -> Unit)

    private val scope: CoroutineScope = MainScope()
    private lateinit var settings: Settings
    private lateinit var speaker: Speaker
    private lateinit var reader: ScreenReader
    private lateinit var device: DeviceReader
    private lateinit var contacts: ContactReader
    private val recorder = Recorder()
    private var edgeGlow: EdgeGlow? = null
    private var button: HelpButton? = null
    private var card: Card? = null
    private var ring: Ring? = null
    private var textPicker: TextPicker? = null

    private var mode = Mode.IDLE

    /** What Madad is doing in this mode. Entering a new mode cancels it. */
    private var current: Job? = null

    /** The words on the card, and what "फिर से सुनिए" repeats. They outlast the task until the card goes. */
    private var words = ""
    private var said: Speech? = null

    /** The people the card offers to call, because Madad cannot help. */
    private var offered: List<Person> = emptyList()

    /** The contacts that Madad found in this task. The server knows only their names, and names one of them to call. */
    private var foundPeople: List<Person> = emptyList()

    /** The names among them that they are asked to choose from. The card has a button for each. */
    private var choices: List<String> = emptyList()

    /** True when Madad is done, and they use the app under the card again. Most buttons there are at the bottom. */
    private var cardAtTop = false

    /** What they asked before, oldest first. It outlasts the task, so that the next request can go on with it. */
    private var earlier: List<Earlier> = emptyList()

    /** The box they are writing in. The card stays away from it. */
    private var writingIn: Rect? = null
    private var lookForBox: Job? = null

    // The task. All of this is cleared by endTask().
    private var link: ServerLink? = null

    /** True once the server has heard a request, so there is something to guide. */
    private var understood = false

    /** True once Madad said back what it understood, so they can tell if it is wrong. */
    private var saidBack = false

    /** The person whose chat this task opened. */
    private var wanted = ""
    private var lastScreen: Screen? = null
    private var lastSentAt = 0L
    private var lastSpokeAt = 0L
    private var nudgesLeft = 0

    /** True at a banking or UPI app, and at the other pages that Madad must not look at. */
    private var inMoneyApp = false

    /** True once Madad has announced that the phone is locked, so it doesn't repeat while waiting for unlock. */
    private var deviceLocked = false

    /** How to take the photo, while the task is about a paper. */
    private var howToTake: Speech? = null

    /** The photo that the server still has to answer. It is only ever in memory. */
    private var photo: ByteArray? = null

    /** What Madad asked to do itself, until they answer. The card has two buttons for it. */
    private var offer: Offer? = null

    /** The words that they allowed Madad to write in this task. Nothing else is written. */
    private var allowed = ""

    /** Client-enforced autonomous permissions: taskApproved for safe navigation, approvedRisky bound to one exact UI item. */
    private var taskApproved = false
    private var pendingRiskyTarget: ApprovedRisky? = null
    private var approvedRisky: ApprovedRisky? = null
    private var approvedCommit: ApprovedCommit? = null

    /** True while Madad is speaking a question or confirmation that expects the user's answer next. */
    private var expectingAnswer = false

    /** True after Madad read an on-screen text block/article, offering picker and scroll-read actions. */
    private var canPickText = false
    private var canReadMore = false
    private var lastReadUsedPicture = false

    /** How often in a row the server failed to answer. */
    private var misses = 0

    /** The check that follows a screen change, and whether the screen changed again since it began. */
    private var look: Job? = null
    private var changedAgain = false

    /** Speech that goes on while Madad already works on the next step. It is finished even if the screen changes. */
    private var speech: Job? = null

    /** Where the thing to press is right now, and the loop that keeps the ring on it. */
    private var target: Rect? = null
    private var following: Job? = null

    /** Monotonic counter + timestamp of accessibility events from non-Madad apps for event-driven settle. */
    private var uiEventSeq = 0L
    private var lastUiEventAt = 0L

    override fun onServiceConnected() {
        settings = Settings(this)
        speaker = Speaker(this)
        device = DeviceReader(this)
        contacts = ContactReader(this)
        reader = ScreenReader(
            this,
            deviceState = { device.state(speaker.hasRaisedVolume) },
            veil = { on ->
                edgeGlow?.veil(on)
                ring?.veil(on)
                textPicker?.veil(on)
                card?.veil(on)
            },
            passTouches = { on -> listOf(card?.passTouches(on), button?.passTouches(on)).any { it == true } },
        )
        detach()
        // Each later window is above the earlier ones: glow -> ring -> textPicker -> card -> button.
        edgeGlow = EdgeGlow(this).also { it.attach() }
        ring = Ring(this).also { it.attach() }
        textPicker = TextPicker(this).also { it.attach() }
        card = Card(this).also { it.attach() }
        button = HelpButton(this, settings, onPress = ::onPress).also { it.attach() }
        PaperCamera.listener = object : PaperCamera.Listener {
            override fun onLaidOut() = arrange()
            override fun onPhoto(jpeg: ByteArray) = if (mode == Mode.PHOTO) sendPhoto(jpeg) else Unit
            override fun onFailed() = if (mode == Mode.PHOTO) giveUp(Phrase.FAILED) else Unit
            override fun onLeft() = if (mode == Mode.PHOTO) onStop("they left the camera") else Unit
        }
        settings.watchHidden {
            if (settings.buttonHidden && mode != Mode.IDLE) onStop("the button was hidden")
            render()
        }
        Log.i(TAG, "Ready")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        val eventPkg = event.packageName?.toString().orEmpty()
        if (eventPkg.isNotEmpty() && eventPkg != packageName) {
            uiEventSeq++
            lastUiEventAt = now()
        }
        // Outside a task, screen changes are ignored without looking at them.
        if (isLooking()) lookSoon()
        if (mode != Mode.IDLE && mode != Mode.PHOTO) lookForBox()
    }

    /** Asks the app where they write. That can take a moment, so it is not done in [arrange]. */
    private fun lookForBox() {
        if (lookForBox?.isActive == true) return
        lookForBox = scope.launch {
            delay(FOLLOW)
            val box = if (inMoneyApp) null else reader.writingIn()
            if (box == writingIn) return@launch
            writingIn = box
            arrange()
        }
    }

    override fun onInterrupt() = Unit

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        card?.hide() // It is drawn again for the new width.
        button?.keepOnScreen()
        render()
    }

    override fun onDestroy() {
        endTask()
        PaperCamera.listener = null
        scope.cancel()
        detach()
        if (::settings.isInitialized) settings.stopWatching()
        if (::speaker.isInitialized) speaker.release()
        super.onDestroy()
    }

    private fun detach() {
        button?.detach()
        card?.detach()
        textPicker?.detach()
        ring?.detach()
        edgeGlow?.detach()
    }

    // --- What they see ---

    /** Brings the button, border glow, and card up to date with the mode. */
    private fun render() {
        val stillSpeaking = speech != null && (mode == Mode.THINKING || mode == Mode.CHECKING)
        val look = when {
            stillSpeaking -> HelpButton.Look.SPEAKING
            // While Madad works by itself, a press is how they stop or correct it. "रुकिए" would tell them to wait.
            mode == Mode.THINKING && taskApproved && saidBack -> HelpButton.Look.READY
            else -> mode.look
        }
        button?.show(look, atRest = mode == Mode.IDLE)

        val controlling = isControllingScreen(
            taskApproved = taskApproved,
            inMoneyApp = inMoneyApp,
            deviceLocked = deviceLocked,
            hasPendingOffer = offer != null,
            isActiveWorkMode = mode == Mode.THINKING || mode == Mode.CHECKING,
        )
        if (controlling) edgeGlow?.show() else edgeGlow?.hide(immediate = inMoneyApp || deviceLocked || mode == Mode.IDLE)

        // In a banking app only the button is left, so that nothing lies over the app.
        if (mode == Mode.IDLE || (inMoneyApp && mode == Mode.WATCHING)) card?.hide() else card?.show(words, actions(), atTop = cardAtTop)
        arrange()
    }

    private fun actions(): List<Card.Action> = buildList {
        // One or two have room for the whole sentence. More of them share the lines, with only their names.
        val many = offered.size > 2
        for (person in offered) {
            val sentence = "${person.name} को फ़ोन करें"
            val group = if (many) Card.Group.PEOPLE else null
            add(Card.Action(if (many) person.name else sentence, R.drawable.ic_call, big = true, group, sentence) { call(person) })
        }
        if (mode != Mode.THINKING) for (name in choices) {
            add(Card.Action(name, R.drawable.ic_call, big = true) { choose(name) })
        }
        val offer = offer?.takeIf { mode != Mode.THINKING }
        if (mode == Mode.PICKING) {
            add(Card.Action("पूरा पेज पढ़ें", icon = null, big = true) { readWholePage() })
            add(Card.Action("बंद करें", R.drawable.ic_close) { onStop("pressed on the card") })
            return@buildList
        }
        if (offer != null) {
            add(Card.Action(offer.yes, R.drawable.ic_check, big = true) { answer(true) })
            add(Card.Action("नहीं", icon = null) { answer(false) })
        } else {
            if (canPickText && mode != Mode.LISTENING && mode != Mode.THINKING) {
                val group = if (many) Card.Group.READING else null
                if (canReadMore && lastScreen?.canScrollDown == true) {
                    add(Card.Action("आगे पढ़ें", icon = null, big = true, group, onPress = ::scrollAndReadMore))
                }
                add(Card.Action("दूसरा टेक्स्ट चुनें", icon = null, big = true, group, onPress = ::startTextPicker))
            }
            if (said != null && mode != Mode.LISTENING && mode != Mode.THINKING) {
                add(Card.Action("फिर से सुनिए", R.drawable.ic_hear, onPress = ::repeat))
            }
        }
        add(Card.Action(if (taskApproved) "रोकें" else "बंद करें", R.drawable.ic_close) { onStop("pressed on the card") })
    }

    /** Moves the card and the button away from the thing to press, and from the keyboard. */
    private fun arrange() {
        val target = target?.toIntRect()
        val keyboard = if (mode == Mode.IDLE) null else reader.keyboard()?.toIntRect()
        val shutter = PaperCamera.shutter
        val box = if (keyboard == null) null else writingIn?.toIntRect()
        card?.keepClearOf(listOfNotNull(target, box, shutter, keyboard))
        // Never less than before, so that the picture does not jump when the words change.
        if (mode == Mode.PHOTO) card?.area?.let { PaperCamera.cardEnd = maxOf(PaperCamera.cardEnd, it.bottom) }
        // The text they write is right above the keyboard, with the send button at the end, under the help button.
        val writing = keyboard?.let { it.copy(top = it.top - (WRITING_LINE * resources.displayMetrics.density).toInt()) }
        button?.keepClearOf(listOfNotNull(target, box, shutter, card?.area, writing, PaperCamera.preview))
    }

    // --- Buttons ---

    private fun onPress() {
        when (mode) {
            Mode.LISTENING -> recorder.finish()
            // Before Madad says what it understood, a second press is only impatience. After that, it
            // means "no, not that".
            Mode.THINKING -> if (saidBack) listen()
            // They can also say yes or no, so the question stays on the card.
            else -> listen(answering = offer != null)
        }
    }

    /** Ends the task without a word. [why] is for the log, because nothing else tells it afterwards. */
    private fun onStop(why: String) {
        Log.i(TAG, "Stopped in $mode: $why")
        endTask()
        rest()
    }

    /** They pressed one of the two buttons under a question. */
    private fun answer(yes: Boolean) {
        val offer = offer ?: return
        this.offer = null
        expectingAnswer = false
        applyApproval(offer, yes)
        stopSpeech()
        said = null
        words = "ज़रा रुकिए…"
        val needsPicture = yes && offer.kind == "task" && offer.needsScreen
        if (needsPicture) {
            askWithPicture(Mode.THINKING, includeDeviceState = false) { Outgoing.permission(yes, it) }
        } else {
            askLabelsOnly(Mode.THINKING, includeDeviceState = false) { Outgoing.permission(yes, it) }
        }
    }

    /** They pressed the name of the contact that they mean. It calls nobody yet. */
    private fun choose(name: String) {
        choices = emptyList()
        expectingAnswer = false
        stopSpeech()
        said = null
        words = name
        askLabelsOnly(Mode.THINKING) { Outgoing.contacts(listOf(name), sure = true, more = false, it) }
    }

    /** Looks for somebody in the phone's contacts. The server gets the names that fit, or all if it [wantsNames] and nobody surely fits. */
    private fun findContact(names: List<String>, said: String, wantsNames: Boolean) = enter(Mode.THINKING) {
        val start = now()
        val everybody = withContext(Dispatchers.Default) { contacts.all() }
        val found = withContext(Dispatchers.Default) { ContactFinder.find(names, said, everybody) }
        Log.i(TAG, "Found ${found.people.size} of ${everybody.size} contacts${if (found.more) " and more" else ""} in ${now() - start} ms, sure=${found.sure}")
        foundPeople = (found.people + foundPeople).distinctBy { it.name } // What the server heard first can still be chosen.
        val screen = reader.read() ?: return@enter refuse()
        lastScreen = screen
        val toListenFor = if (wantsNames && !found.sure) ContactNames.all(everybody) else null
        sendAndWait(Outgoing.contacts(found.people.map { it.name }, found.sure, found.more, screen, toListenFor), ANSWER_TIMEOUT)
    }

    /** Somebody whom the server named: a contact found in this task, or a saved family member. */
    private fun personNamed(name: String): Person? =
        foundPeople.firstOrNull { it.name == name } ?: settings.people.firstOrNull { it.name == name && it.canOpen }

    /** Records client-side approval from either a card tap or a spoken "हाँ". */
    private fun applyApproval(offer: Offer, yes: Boolean) {
        when (offer.kind) {
            "task" -> taskApproved = yes
            "risky" -> {
                val approved = if (yes) pendingRiskyTarget else null
                approvedRisky = approved
                approvedCommit = if (approved != null && approved.text.isNotBlank() && !AppGuard.isHardRiskyTarget(approved.text)) {
                    ApprovedCommit(approved.app, now() + APPROVED_COMMIT_MS)
                } else {
                    null
                }
                pendingRiskyTarget = null
            }
            else -> allowed = if (yes) offer.write else ""
        }
    }

    /** Lets the user tap any readable text block on screen (or tap "पूरा पेज पढ़ें") to read it in Hindi. */
    private fun startTextPicker() {
        stopSpeech()
        pointAt(null)
        offered = emptyList()
        cardAtTop = true // Keep bottom captions/paragraphs uncovered while picking.
        words = "जिस लिखावट को पढ़वाना है, उस पर उँगली से दबाइए।"
        enter(Mode.PICKING) {
            val screen = reader.read(includeDeviceState = false) ?: return@enter refuse()
            lastScreen = screen
            val shown = textPicker?.show(screen.labels, screen.height) { targetIndex, label ->
                pointAt(label)
                said = null
                words = "ज़रा रुकिए…"
                enter(Mode.THINKING) { sendAndWait(Outgoing.pick(targetIndex, screen, mode = "block"), ANSWER_TIMEOUT) }
            } == true
            // If an image-only e-paper has no accessibility text blocks at all, capture a picture and read the page directly.
            if (!shown) readWholePage(forcePicture = true)
        }
    }

    /** Reads/translates the entire visible page/article in Hindi (capturing a screenshot if text labels are sparse). */
    private fun readWholePage(forcePicture: Boolean = false, sharp: Boolean = false) {
        stopSpeech()
        textPicker?.hide()
        pointAt(null)
        offered = emptyList()
        said = null
        words = "ज़रा रुकिए, पूरा पेज पढ़ रहा हूँ…"
        enter(Mode.THINKING) {
            val screen = if (sharp) {
                lastReadUsedPicture = true
                reader.readWithSharpPicture() ?: return@enter refuse()
            } else if (forcePicture || lastReadUsedPicture) {
                lastReadUsedPicture = true
                reader.readWithPicture(includeDeviceState = false)
            } else {
                val base = reader.read(includeDeviceState = false) ?: return@enter refuse()
                if (hasSparseText(base)) {
                    lastReadUsedPicture = true
                    reader.withPicture(base)
                } else {
                    lastReadUsedPicture = false
                    base
                }
            } ?: return@enter refuse()
            lastScreen = screen
            sendAndWait(Outgoing.pick(0, screen, mode = "page"), ANSWER_TIMEOUT)
        }
    }

    /** Scrolls down one screen and reads the next visible section of an article/blog/newspaper. */
    private fun scrollAndReadMore() {
        stopSpeech()
        textPicker?.hide()
        pointAt(null)
        offered = emptyList()
        said = null
        words = "आगे का हिस्सा पढ़ रहा हूँ…"
        enter(Mode.THINKING) {
            val beforeSeq = uiEventSeq
            val swiped = reader.swipe("up", readScroll = true)
            if (swiped) waitForUiSettle(beforeSeq, minWaitMs = 240L, quietMs = 220L, maxWaitMs = 850L)
            val base = reader.read(includeDeviceState = false) ?: return@enter refuse()
            val screen = if (lastReadUsedPicture || hasSparseText(base)) {
                lastReadUsedPicture = true
                reader.withPicture(base) ?: return@enter refuse()
            } else {
                base
            }
            lastScreen = screen
            sendAndWait(Outgoing.pick(0, screen, mode = "more"), ANSWER_TIMEOUT)
        }
    }

    private fun hasSparseText(screen: Screen): Boolean =
        screen.labels.sumOf { (listOf(it.text) + it.more).sumOf { s -> s.trim().length } } < 40

    /** Says the last words again, exactly as before. */
    private fun repeat() {
        val said = said ?: return
        if (mode == Mode.PHOTO) {
            takePhoto(said)
        } else if (mode == Mode.CHECKING) {
            // The next step may be on its way, so do not lose it. It waits until this is spoken.
            if (speech == null) speakAside(said)
        } else {
            enter(Mode.SPEAKING) {
                said.speak()
                afterSpeaking()
            }
        }
    }

    /** Opens the calling app with this person's number. They press the call button there themselves. */
    private fun call(person: Person) {
        if (!person.dial(this)) return
        offered = emptyList()
        cardAtTop = true
        say(speechOf(Phrase.PRESS_CALL))
    }

    // --- Modes ---

    /** Switches mode. Call it last in a block, because it cancels the block that called it. */
    private fun enter(next: Mode, block: suspend CoroutineScope.() -> Unit) {
        current?.cancel()
        mode = next
        current = scope.launch(block = block)
        render()
    }

    /** With [answering], they are asked something, and the question stays on the card meanwhile. */
    private fun listen(answering: Boolean = false) {
        stopSpeech()
        expectingAnswer = false
        textPicker?.hide()
        canPickText = false
        canReadMore = false
        PaperCamera.close()
        link?.dropQuestion()
        offered = emptyList()
        cardAtTop = false
        if (!answering) {
            words = "बोलिए, मैं सुन रहा हूँ।"
            choices = emptyList()
        }
        enter(Mode.LISTENING) {
            speaker.makeAudible()
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                return@enter announce(Phrase.NO_MIC)
            }
            // Say no before they speak, not after.
            if (!isOnline()) return@enter giveUp(Phrase.NO_NETWORK)
            if (reader.isBlockedWindow()) return@enter refuse()

            // Start the TLS + WebSocket handshake while the user speaks so sending has zero connect delay.
            (link ?: ServerLink(settings, ::onMessage, ::onLost).also { link = it }).preconnect()
            beep()
            // Reading the names of all apps is cached for 60s; run off the main thread while they speak.
            val phone = async(Dispatchers.Default) { device.context() }
            val expected = async(Dispatchers.Default) { ContactNames.toExpect(contacts.read()) }
            val request = recorder.record(answering = answering)
                ?: return@enter announce(if (isInCall()) Phrase.NOT_HEARD_IN_CALL else Phrase.NOT_HEARD)
            saidBack = false
            words = "ज़रा रुकिए…"
            val about = phone.await()
            val names = expected.await()
            earlier = Earlier.recent(earlier, now())
            val pendingOffer = offer
            // Capture screenshot on fresh autonomous utterances so safe navigation can execute on turn 1 immediately.
            val needsPicture = !settings.autonomousMode ||
                pendingOffer == null ||
                pendingOffer.kind == "risky" ||
                (pendingOffer.kind == "task" && pendingOffer.needsScreen)
            if (needsPicture) {
                askWithPicture(Mode.THINKING, includeDeviceState = true) {
                    Outgoing.speak(request, settings.people, about, earlier, now(), it, settings.autonomousMode, contacts.isAllowed, names)
                }
            } else {
                askLabelsOnly(Mode.THINKING, includeDeviceState = true) {
                    Outgoing.speak(request, settings.people, about, earlier, now(), it, settings.autonomousMode, contacts.isAllowed, names)
                }
            }
        }
    }

    /** Adds a picture to [read], sends it, and waits for the server's answer to arrive in [onMessage]. */
    private fun ask(next: Mode, read: Screen, message: (Screen) -> JSONObject) = enter(next) {
        val screen = reader.withPicture(read) ?: return@enter refuse()
        lastScreen = screen
        sendAndWait(message(screen), ANSWER_TIMEOUT)
    }

    /** Captures a picture and reads labels once, then sends and waits for the server's answer. */
    private fun askWithPicture(next: Mode, includeDeviceState: Boolean = false, message: (Screen) -> JSONObject) = enter(next) {
        val screen = reader.readWithPicture(includeDeviceState) ?: return@enter refuse()
        lastScreen = screen
        sendAndWait(message(screen), ANSWER_TIMEOUT)
    }

    /** Reads labels only (no screenshot) and sends immediately. */
    private fun askLabelsOnly(next: Mode, includeDeviceState: Boolean = false, message: (Screen) -> JSONObject) = enter(next) {
        val screen = reader.read(includeDeviceState) ?: return@enter refuse()
        lastScreen = screen
        sendAndWait(message(screen), ANSWER_TIMEOUT)
    }

    private suspend fun sendAndWait(question: JSONObject, timeout: Long) {
        val link = link ?: ServerLink(settings, ::onMessage, ::onLost).also { link = it }
        lastSentAt = now()
        link.ask(question)

        delay(SLOW_AFTER)
        if (mode == Mode.THINKING) {
            speech?.join()
            speaker.say(Phrase.WAIT)
        }
        delay(lastSentAt + timeout - now())
        Log.e(TAG, "The server did not answer in time")
        missed()
    }

    /** Says [next] and shows it. The task goes on after it, or the card closes soon. */
    private fun say(next: Speech, then: () -> Unit = ::afterSpeaking) {
        if (speech == null) show(next)
        enter(Mode.SPEAKING) {
            speech?.join()
            show(next)
            render()
            next.speak()
            lastSpokeAt = now()
            then()
        }
    }

    private fun show(speech: Speech) {
        said = speech
        words = speech.text
    }

    /** A line of the phone's own. During a task, the card goes back to the step after it. */
    private fun announce(phrase: Phrase) {
        stopSpeech()
        val step = said.takeIf { understood }
        say(speechOf(phrase)) {
            if (step != null) show(step)
            afterSpeaking()
        }
    }

    /** Something is open that Madad must not look at (banking/UPI, sensitive settings), or the phone is locked. */
    private fun refuse() {
        if (reader.isLocked()) {
            if (deviceLocked) return
            deviceLocked = true
            nudgesLeft = 0
            pointAt(null)
            announce(Phrase.LOCKED)
            return
        }
        inMoneyApp = true
        nudgesLeft = 0
        announce(Phrase.BLOCKED)
    }

    /** Ends the task with [phrase], and offers to call the family instead. */
    private fun giveUp(phrase: Phrase) {
        val people = callable()
        stopSpeech()
        endTask()
        offered = people
        cardAtTop = false
        val lines = if (people.isEmpty()) listOf(phrase) else listOf(phrase, Phrase.CALL_HOME)
        say(Speech(phrase.text) { lines.forEach { speaker.say(it) } })
    }

    private fun speechOf(phrase: Phrase) = Speech(phrase.text) { speaker.say(phrase) }

    /** Speaks while the mode stays as it is. */
    private fun speakAside(aside: Speech) {
        speech = scope.launch {
            aside.speak()
            lastSpokeAt = now()
            speech = null
            render()
        }
        render()
    }

    private fun stopSpeech() {
        speech?.cancel()
        speech = null
    }

    private fun afterSpeaking() {
        val howToTake = howToTake
        when {
            howToTake != null -> takePhoto(howToTake) // The camera closed when they pressed the button.
            understood -> watch()
            inMoneyApp || deviceLocked -> onStop("a money app or the lock screen")
            else -> {
                endTask()
                enter(Mode.CLOSING) {
                    delay(if (offered.isNotEmpty() || words.length > LONG_TEXT) CARD_STAYS_LONG else CARD_STAYS)
                    rest()
                }
            }
        }
    }

    /** Only the button is left. */
    private fun rest() {
        said = null
        offered = emptyList()
        cardAtTop = false
        speaker.restoreVolume()
        enter(Mode.IDLE) {}
    }

    /**
     * Actively waits for a loading screen/spinner during an autonomous task: keeps the active glow on,
     * exits early as soon as the UI changes and settles, or re-sends the screen after [AUTO_WAIT_MAX] (1.6s)
     * even if the app didn't emit a digest-changing accessibility event (e.g. YouTube feeds/spinners).
     */
    private fun waitAutonomous() = enter(Mode.THINKING) {
        val beforeSeq = uiEventSeq
        val beforeDigest = lastScreen?.digest
        val started = now()
        delay(AUTO_WAIT_MIN)
        while (now() - started < AUTO_WAIT_MAX) {
            val sawEvent = uiEventSeq != beforeSeq
            val quietFor = now() - lastUiEventAt
            if (sawEvent && quietFor >= 280L) {
                val probe = reader.read(includeDeviceState = false) ?: return@enter refuse()
                if (probe.digest != beforeDigest) {
                    val screen = reader.withPicture(probe) ?: return@enter refuse()
                    lastScreen = screen
                    return@enter sendAndWait(Outgoing.screen(screen, Why.CHANGED), ANSWER_TIMEOUT)
                }
            }
            delay(150L)
        }
        val screen = reader.readWithPicture(includeDeviceState = false) ?: return@enter refuse()
        lastScreen = screen
        sendAndWait(Outgoing.screen(screen, Why.CHANGED), ANSWER_TIMEOUT)
    }

    /** Waits for the screen to change. If nothing happens, asks for simpler words, then gives up. */
    private fun watch() = enter(Mode.WATCHING) {
        lookSoon() // It may have changed while Madad was speaking.
        if (nudgesLeft > 0) {
            val patience = if (nudgesLeft == NUDGES) FIRST_NUDGE_AFTER else NEXT_NUDGE_AFTER
            delay(lastSpokeAt + patience - now())
            nudgesLeft--
            val screen = reader.read() ?: return@enter refuse()
            return@enter ask(Mode.CHECKING, screen) { Outgoing.screen(it, Why.STUCK) }
        }
        delay(lastSpokeAt + GIVE_UP_AFTER - now())
        if (inMoneyApp || deviceLocked) onStop("a money app or the lock screen") else giveUp(Phrase.RESTING)
    }

    /** Watches screen changes during active guidance, never while reading text aloud or awaiting a spoken answer. */
    private fun isLooking() = shouldWatchScreen(
        canPickText = canPickText,
        isWatching = mode == Mode.WATCHING,
        isSpeaking = mode == Mode.SPEAKING,
        understood = understood,
        expectingAnswer = expectingAnswer,
        hasOffer = offer != null,
    )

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
                if (!isLooking()) return@launch

                val screen = reader.read()
                if (!isLooking()) return@launch
                if (screen == null) {
                    if (reader.isLocked()) {
                        if (!deviceLocked) refuse()
                    } else if (!inMoneyApp) {
                        refuse()
                    }
                    continue
                }
                inMoneyApp = false
                deviceLocked = false
                val last = lastScreen
                if (mode == Mode.SPEAKING) {
                    // Only a new page is worth cutting the sentence off. Smaller changes wait until it ends.
                    if (last != null && !screen.isSamePageAs(last)) ask(Mode.CHECKING, screen) { Outgoing.screen(it, Why.INTERRUPTED) }
                } else if (screen.digest != last?.digest) {
                    ask(Mode.CHECKING, screen) { Outgoing.screen(it, Why.CHANGED) }
                }
            } while (changedAgain && isLooking())
        }
    }

    // --- Opening a chat, a page of the settings or an app ---

    /** Opens [name]'s chat. */
    private fun openChat(name: String, reportActed: Boolean = false) {
        wanted = name
        var app: String? = null
        // WhatsApp can take long to start, and the server takes the next screen for the chat.
        open("the chat", isThere = { now, _ -> now.app == app }, blockedAfter = OPEN_TIMEOUT, reportActed = reportActed) {
            app = personNamed(name)?.openChat(this)
            app != null
        }
    }

    /** Opens the page of the settings that belongs to [key]. Only the ones in [SettingDestination] can be opened. */
    private fun openSetting(key: String, reportActed: Boolean = false) {
        val page = SettingDestination.fromKey(key)?.intent(this)
        val app = page?.resolveActivity(packageManager)?.packageName
        open("the setting", isThere = { now, before -> now.isSettings || now.app == app || isAnotherApp(now, before) }, reportActed = reportActed) { start(page) }
    }

    /** Opens an app that is on this phone, but never a banking or UPI app. */
    private fun openApp(packageName: String, reportActed: Boolean = false, skipPicture: Boolean = false) =
        open(
            "the app",
            isThere = { now, before -> now.app == packageName || isAnotherApp(now, before) },
            reportActed = reportActed,
            skipPicture = skipPicture,
        ) { start(device.appToOpen(packageName)) }

    /** Launches a music app (Spotify, YouTube Music) with MEDIA_PLAY_FROM_SEARCH, or opens the app directly. */
    private fun playMedia(packageName: String, query: String) =
        open("media playback", isThere = { now, before -> now.app == packageName || isAnotherApp(now, before) }, reportActed = true) {
            start(device.playMediaIntent(packageName, query))
        }

    /** Opens the Phone dialer pre-filled with [name]'s saved number (does not dial until the user confirms Call). */
    private fun dialPerson(name: String) {
        wanted = name
        open(
            "the dialer",
            isThere = { now, before ->
                isAnotherApp(now, before) || now.app.contains("dialer", ignoreCase = true) || now.app.contains("phone", ignoreCase = true)
            },
            reportActed = true,
        ) {
            personNamed(name)?.dial(this) == true
        }
    }

    /** Creates an alarm via Android's standard ACTION_SET_ALARM intent (opens the Clock app to confirm/show it). */
    private fun setAlarm(hour: Int, minute: Int, days: List<Int>, message: String) =
        open(
            "the alarm",
            isThere = { now, before ->
                isAnotherApp(now, before) || now.app.contains("clock", ignoreCase = true) || now.app.contains("alarm", ignoreCase = true)
            },
            reportActed = true,
        ) {
            start(device.setAlarmIntent(hour, minute, days, message))
        }

    /** Some apps show one of another app first, for example to sign in. While something loads, there is no app at all. */
    private fun isAnotherApp(now: Screen, before: Screen) = now.app.isNotEmpty() && now.app != before.app

    private fun start(intent: Intent?): Boolean {
        startActivity((intent ?: return false).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return true
    }

    /**
     * Opens something with [start], which returns false if it cannot, and waits until it is there and stands
     * still. Then the new screen goes to the server. If nothing opened, the steps go on from this screen.
     * Some brands, such as Xiaomi, block this without any error. So if nothing at all has changed [blockedAfter]
     * the start, it is taken for blocked. A change alone is not enough either: the app that is still open can
     * change too, for example when a message arrives, so [isThere] tells whether it is the right one.
     */
    private fun open(
        what: String,
        isThere: (now: Screen, before: Screen) -> Boolean,
        blockedAfter: Long = ALREADY_OPEN,
        reportActed: Boolean = false,
        skipPicture: Boolean = false,
        start: () -> Boolean,
    ) = enter(Mode.THINKING) {
        val before = reader.read(includeDeviceState = false) ?: return@enter refuse()
        val started = runCatching(start)
            .onFailure { Log.w(TAG, "The phone refused to open $what", it) }
            .getOrDefault(false)
        Log.i(TAG, if (started) "Opening $what" else "Could not open $what")

        var screen = before
        val since = now()
        while (started && now() - since < OPEN_TIMEOUT) {
            delay(CHECK_OPEN)
            val next = reader.read(includeDeviceState = false) ?: return@enter refuse()
            val still = next.digest == screen.digest
            screen = next
            val changed = next.digest != before.digest
            // Stop once the target app is open and either settled or already populated (avoid stalling on animated feeds).
            if (isThere(next, before) && ((still && (changed || now() - since > ALREADY_OPEN)) || (changed && next.labels.isNotEmpty() && now() - since > 700L))) {
                break
            }
            if (!changed && now() - since > blockedAfter) break
        }
        if (started && screen.digest == before.digest) Log.w(TAG, "The screen is the same as before opening $what")
        val acted = if (reportActed) started && (screen.digest != before.digest || isThere(screen, before)) else null
        val finalScreen = if (skipPicture && screen.labels.size >= 2) {
            screen
        } else {
            reader.withPicture(screen) ?: return@enter refuse()
        }
        lastScreen = finalScreen
        sendAndWait(Outgoing.screen(finalScreen, Why.CHANGED, acted = acted), ANSWER_TIMEOUT)
    }

    /**
     * Waits for the UI transition after an autonomous action using live accessibility events instead of
     * a fixed 1.1-1.2s sleep: exits once the UI emits a change and stays quiet for [quietMs], bounded by [maxWaitMs].
     */
    private suspend fun waitForUiSettle(beforeSeq: Long, minWaitMs: Long, quietMs: Long, maxWaitMs: Long) {
        val start = now()
        delay(minWaitMs)
        while (now() - start < maxWaitMs) {
            val elapsed = now() - start
            val sawEvent = uiEventSeq != beforeSeq
            val quietFor = now() - lastUiEventAt
            if (sawEvent && quietFor >= quietMs) return
            if (!sawEvent && elapsed >= minOf(maxWaitMs, maxOf(minWaitMs + quietMs, NO_EVENT_WAIT))) return
            delay(50)
        }
    }

    // --- Autonomous execution ---

    /**
     * Executes one server-requested autonomous action, ONLY after the user approved the task (and for risky
     * actions, granted a fresh single-use approval bound to that exact UI control). Lock screen, banking/UPI
     * apps, and message links stay strictly blocked.
     */
    private fun execute(act: Incoming.Act) {
        expectingAnswer = false
        val approved = approvedRisky
        val commit = approvedCommit
        if (act.risky) approvedRisky = null
        if ((!taskApproved && approved == null) || (act.risky && approved == null)) {
            Log.w(TAG, "Refused unapproved autonomous action: ${act.action} (risky=${act.risky})")
            enter(Mode.THINKING) {
                val screen = reader.read() ?: return@enter refuse()
                ask(Mode.THINKING, screen) { Outgoing.screen(it, Why.CHANGED, acted = false) }
            }
            return
        }

        saidBack = true // They can see what Madad does, so from now on a press of the button means "no, not that".
        if (act.text.isNotEmpty()) {
            words = act.text
            rememberAnswer(act.text)
            if (act.audio != null) speakAside(Speech(act.text) { speaker.say(act.text, act.audio) })
        }

        when (act.action) {
            "open_app" -> openApp(act.app, reportActed = true, skipPicture = act.openOnly)
            "play_media" -> playMedia(act.app, act.write)
            "dial" -> dialPerson(act.app)
            "set_alarm" -> setAlarm(act.hour, act.minute, act.days, act.write)
            "open_chat" -> openChat(act.app, reportActed = true)
            "open_setting" -> openSetting(act.app, reportActed = true)
            else -> enter(Mode.THINKING) {
                val label = labelNumber(act.target)
                val beforeSeq = uiEventSeq
                if (label != null && act.action in AIMED) aimAt(label)
                var writeProblem: String? = null
                val ok = when (act.action) {
                    "tap" -> {
                        val tapped = if (act.target == 0) {
                            reader.showCallButtons(lastScreen)
                        } else {
                            label != null && reader.tap(
                                label,
                                approvedRisky = approved,
                                approvedCommit = commit,
                                expectRiskyMatch = act.risky,
                                lastScreen = lastScreen,
                            )
                        }
                        pointAt(null)
                        if (tapped && act.risky) {
                            // After "Send" or "Book", the old page stays a moment without its buttons.
                            waitForUiSettle(beforeSeq, minWaitMs = 600L, quietMs = 350L, maxWaitMs = RISKY_SETTLE)
                        } else if (tapped) {
                            waitForUiSettle(beforeSeq, minWaitMs = 200L, quietMs = 220L, maxWaitMs = ACT_SETTLE)
                        }
                        tapped
                    }
                    "hold" -> {
                        val held = label != null && reader.hold(
                            label,
                            approvedRisky = approved,
                            approvedCommit = commit,
                            expectRiskyMatch = act.risky,
                            lastScreen = lastScreen,
                        )
                        pointAt(null)
                        if (held) waitForUiSettle(beforeSeq, minWaitMs = 240L, quietMs = 220L, maxWaitMs = 900L)
                        held
                    }
                    "slide" -> {
                        val slid = label != null && reader.slide(
                            label,
                            direction = act.direction.ifEmpty { "right" },
                            percent = act.percent.takeIf { it in 0..100 },
                        )
                        pointAt(null)
                        if (slid) waitForUiSettle(beforeSeq, minWaitMs = 240L, quietMs = 220L, maxWaitMs = 750L)
                        slid
                    }
                    "type" -> {
                        writeProblem = if (label == null) "the box is not on the screen"
                        else reader.writeAutonomous(label, act.write, act.submit, allowChat = taskApproved, lastScreen = lastScreen)
                        val wrote = writeProblem == null
                        pointAt(null)
                        if (wrote) {
                            // Ride apps fetch remote place suggestions while typing — wait a bit longer so suggestions populate.
                            if (AppGuard.isRideApp(lastScreen?.app.orEmpty())) {
                                waitForUiSettle(beforeSeq, minWaitMs = 550L, quietMs = 350L, maxWaitMs = RIDE_SUGGESTIONS)
                            } else if (act.submit) {
                                waitForUiSettle(beforeSeq, minWaitMs = 320L, quietMs = 280L, maxWaitMs = SUGGESTIONS)
                            } else {
                                // Chat/draft compose boxes do not wait for remote search suggestions.
                                waitForUiSettle(beforeSeq, minWaitMs = 100L, quietMs = 150L, maxWaitMs = 350L)
                                // After the name of an alarm comes "Save", which is under the keyboard.
                                if (AppGuard.isClockApp(lastScreen?.app.orEmpty())) reader.closeKeyboard()
                            }
                        }
                        wrote
                    }
                    "swipe" -> {
                        val swiped = reader.swipe(act.direction.ifEmpty { "up" })
                        if (swiped) waitForUiSettle(beforeSeq, minWaitMs = 200L, quietMs = 200L, maxWaitMs = 800L)
                        swiped
                    }
                    "back" -> {
                        val backed = reader.goBack()
                        if (backed) waitForUiSettle(beforeSeq, minWaitMs = 200L, quietMs = 200L, maxWaitMs = ACT_SETTLE)
                        backed
                    }
                    "home" -> {
                        val homed = reader.goHome()
                        if (homed) waitForUiSettle(beforeSeq, minWaitMs = 200L, quietMs = 200L, maxWaitMs = ACT_SETTLE)
                        homed
                    }
                    else -> false
                }
                Log.i(TAG, "Autonomous ${act.action}: ${if (ok) "ok" else "failed"}")
                val screen = reader.readWithPicture(includeDeviceState = act.action == "slide") ?: return@enter refuse()
                lastScreen = screen
                val written = if (act.action == "type") ok else null
                sendAndWait(Outgoing.screen(screen, Why.CHANGED, written = written, acted = ok, problem = writeProblem), ANSWER_TIMEOUT)
            }
        }
    }

    /**
     * Shows what Madad is about to touch, and moves the card and the button out of the way. Writing needs this as much as
     * tapping: it touches a box that the phone cannot write into directly, and the card was just there.
     */
    private suspend fun aimAt(label: Label) {
        pointAt(label)
        delay(RING_PREVIEW)
        Log.i(TAG, "Aiming at ${target ?: label.box}, card at ${card?.area}")
    }

    // --- Writing ---

    /**
     * Writes into a search or place box, but only the words that they allowed. If it does not work, the server
     * hears that, and guides them to say or paste it themselves.
     */
    private fun write(label: Label?, text: String) = enter(Mode.THINKING) {
        val written = label != null && text.isNotEmpty() && text == allowed && reader.write(label, text)
        Log.i(TAG, if (written) "Wrote what they allowed" else "Did not write")
        if (written) delay(SUGGESTIONS)
        val screen = reader.read() ?: return@enter refuse()
        ask(Mode.THINKING, screen) { Outgoing.screen(it, Why.CHANGED, written) }
    }

    /** Keeps what they asked, and later what Madad answered. */
    private fun rememberAnswer(text: String) {
        earlier.lastOrNull()?.answer = text
    }

    // --- Photo of a paper ---

    /** Opens the camera, or goes back to it after a photo that was not clear. They press the button there themselves. */
    private fun takePhoto(how: Speech) {
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return giveUp(Phrase.NO_CAMERA)
        howToTake = how
        photo = null
        cardAtTop = true // The button for the photo is at the bottom.
        show(how)
        PaperCamera.open(this)
        enter(Mode.PHOTO) {
            speech?.join()
            repeat(PHOTO_REMINDERS) {
                how.speak()
                delay(REMIND_AFTER)
            }
            giveUp(Phrase.RESTING)
        }
    }

    private fun sendPhoto(jpeg: ByteArray) {
        photo = jpeg
        said = null
        words = "ज़रा रुकिए, मैं कागज़ पढ़ रहा हूँ।"
        enter(Mode.THINKING) { sendAndWait(Outgoing.photo(jpeg), PHOTO_TIMEOUT) }
    }

    // --- Ring ---

    /** Puts the ring around [label], or takes it away. Nothing of Madad may cover what is in the ring. */
    private fun pointAt(label: Label?) {
        following?.cancel()
        following = null
        if (label == null) {
            target = null
            ring?.hide()
            return arrange()
        }
        following = scope.launch {
            while (true) {
                // It moves with the button when the page scrolls, and goes when the button is gone.
                val box = reader.locate(label)
                // Not every app says so when something opens over the thing to press.
                if (box == null && target != null && isLooking()) lookSoon()
                target = box
                if (box != null) ring?.show(box) else ring?.hide()
                arrange()
                delay(FOLLOW)
            }
        }
    }

    /** Stops looking at the screen and forgets the task. The card stays until [rest]. */
    private fun endTask() {
        stopSpeech()
        link?.close()
        link = null
        look?.cancel()
        look = null
        understood = false
        saidBack = false
        wanted = ""
        lastScreen = null
        pointAt(null)
        nudgesLeft = 0
        misses = 0
        inMoneyApp = false
        deviceLocked = false
        howToTake = null
        photo = null
        offer = null
        foundPeople = emptyList()
        choices = emptyList()
        allowed = ""
        taskApproved = false
        pendingRiskyTarget = null
        approvedRisky = null
        approvedCommit = null
        expectingAnswer = false
        canPickText = false
        canReadMore = false
        lastReadUsedPicture = false
        textPicker?.hide()
        edgeGlow?.hide(immediate = true)
        PaperCamera.close()
    }

    // --- Server ---

    private fun onMessage(message: Incoming) {
        // They pressed the button again, or something else came first.
        if (mode != Mode.THINKING && mode != Mode.CHECKING) return
        if (message !is Incoming.Failed && message.isLast) misses = 0

        when (message) {
            is Incoming.Heard -> {
                understood = true
                expectingAnswer = false
                earlier = Earlier.recent(earlier + Earlier(now(), message.text, lastScreen?.appName.orEmpty()), now())
                choices = emptyList()
                val pendingOffer = offer
                offer = null
                if (pendingOffer != null) {
                    applyApproval(pendingOffer, message.allows)
                } else {
                    // Pressing Madad + speaking authorizes safe autonomous navigation/preparation immediately.
                    // Irreversible commits still require a separate risky-action approval.
                    if (settings.autonomousMode) taskApproved = true
                    approvedRisky = null
                    approvedCommit = null
                    pendingRiskyTarget = null
                }
                howToTake = null
                said = null
                pointAt(null) // They want something new, so the old step no longer counts.
                words = "“${message.text}”"
                render()
            }
            is Incoming.Understood -> {
                nudgesLeft = NUDGES
                saidBack = true
                words = message.text
                rememberAnswer(message.text)
                speakAside(Speech(message.text) { speaker.say(message.text, message.audio) })
                when {
                    message.open.isNotEmpty() -> openChat(message.open)
                    message.openSetting.isNotEmpty() -> openSetting(message.openSetting)
                    message.openApp.isNotEmpty() -> openApp(message.openApp)
                    // Otherwise the first step is already on its way.
                }
            }
            is Incoming.Say -> {
                offer = message.offer.takeIf { !message.done }
                choices = message.choices.takeIf { !message.done }.orEmpty()
                expectingAnswer = !message.done && (message.listen || offer != null)
                when (offer?.kind) {
                    "task" -> {
                        taskApproved = false
                        pendingRiskyTarget = null
                        approvedRisky = null
                        approvedCommit = null
                    }
                    "risky" -> {
                        approvedRisky = null
                        val lbl = labelNumber(message.target)
                        val screen = lastScreen
                        pendingRiskyTarget = if (screen != null && lbl != null) {
                            ApprovedRisky(screen.app, lbl.text, lbl.role, Rect(lbl.box))
                        } else {
                            null
                        }
                    }
                }
                rememberAnswer(message.text)
                // They must see exactly what would be written before they allow it.
                val write = offer?.write.orEmpty()
                val shown = if (write in message.text) message.text else "${message.text}\n“$write”"
                val speech = Speech(shown) { speaker.say(message.text, message.audio) }
                when {
                    message.pickText -> {
                        taskApproved = false
                        pendingRiskyTarget = null
                        approvedRisky = null
                        canPickText = true
                        canReadMore = message.readMore
                        if (message.openPicker) {
                            pointAt(null)
                            say(speech) { startTextPicker() }
                        } else {
                            val people = if (message.callHome) callable() else emptyList()
                            offered = people
                            val fullSpeech = if (people.isEmpty()) speech else Speech(speech.text) { speech.speak(); speaker.say(Phrase.CALL_HOME) }
                            pointAt(labelNumber(message.target))
                            say(fullSpeech) {
                                // Keep the highlighted ring, card actions ("आगे पढ़ें" / "दूसरा टेक्स्ट चुनें"), and socket alive for 60s.
                                enter(Mode.CLOSING) {
                                    delay(CARD_STAYS_LONG)
                                    endTask()
                                    rest()
                                }
                            }
                        }
                    }
                    message.done -> finish(speech, message.callHome)
                    else -> {
                        canPickText = false
                        canReadMore = false
                        if (!message.again) nudgesLeft = NUDGES
                        pointAt(labelNumber(message.target))
                        say(speech) { if (message.listen) listen(answering = true) else afterSpeaking() }
                    }
                }
            }
            is Incoming.Fill -> {
                words = message.text
                speakAside(Speech(message.text) { speaker.say(message.text, message.audio) })
                write(labelNumber(message.target), message.write)
            }
            is Incoming.Act -> execute(message)
            is Incoming.FindContact -> {
                saidBack = true
                if (message.text.isNotEmpty()) words = message.text
                findContact(message.names, message.said, message.wantsNames)
            }
            is Incoming.Photo -> {
                saidBack = true
                takePhoto(Speech(message.text) { speaker.say(message.text, message.audio) })
            }
            is Incoming.Wait -> {
                labelNumber(message.target)?.let(::pointAt)
                if (taskApproved && !canPickText) waitAutonomous() else watch()
            }
            Incoming.NeedPicture -> readWholePage(forcePicture = true, sharp = true)
            Incoming.ReadScroll -> scrollAndReadMore()
            Incoming.NotHeard -> announce(Phrase.NOT_HEARD)
            Incoming.Failed -> missed()
            Incoming.Forgotten -> giveUp(Phrase.FAILED)
        }
    }

    /** The last words of a task. With [callHome], only a person can help now. */
    private fun finish(speech: Speech, callHome: Boolean) {
        val people = if (callHome) callable() else emptyList()
        val before = this.speech
        this.speech = null // It is still finished, and then these words follow.
        endTask()
        this.speech = before
        offered = people
        cardAtTop = people.isEmpty()
        say(if (people.isEmpty()) speech else Speech(speech.text) { speech.speak(); speaker.say(Phrase.CALL_HOME) })
    }

    /** One miss is bad luck, so the server is asked again without a word about it. After two, Madad says so. */
    private fun missed() {
        if (!understood || ++misses >= 2) return giveUp(Phrase.FAILED)
        enter(mode) {
            delay(TRY_AGAIN_AFTER)
            photo?.let { return@enter sendPhoto(it) }
            val screen = reader.read() ?: return@enter refuse()
            ask(mode, screen) { Outgoing.screen(it, Why.CHANGED) }
        }
    }

    /** The server answers about the last screen it was sent, and counts from 1. */
    private fun labelNumber(target: Int): Label? = lastScreen?.labels?.getOrNull(target - 1)

    private fun onLost() = giveUp(if (isOnline()) Phrase.FAILED else Phrase.NO_NETWORK)

    // --- Small things ---

    /** Whom the card can offer to call. The person they were trying to reach comes first. */
    private fun callable(): List<Person> =
        settings.people.filter { it.canOpen }.sortedByDescending { it.name == wanted }.take(MOST_OFFERED)

    /** During a call many phones keep the microphone for the call, and Madad records nearly nothing. */
    private fun isInCall() = getSystemService(AudioManager::class.java).mode in setOf(AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION)

    private fun isOnline() = getSystemService(ConnectivityManager::class.java).activeNetwork != null

    private suspend fun beep() {
        // ToneGenerator throws when the phone has no free audio track. The beep is not worth failing for.
        val tone = runCatching { ToneGenerator(AudioManager.STREAM_MUSIC, 80) }.getOrNull() ?: return
        try {
            tone.startTone(ToneGenerator.TONE_PROP_BEEP, 100)
            delay(150) // So that the recording does not start with the beep.
        } finally {
            tone.release()
        }
    }

    private fun now() = SystemClock.elapsedRealtime()

    private companion object {
        const val SETTLE = 500L
        const val MIN_GAP = 1_400L
        const val NUDGES = 3
        const val FIRST_NUDGE_AFTER = 10_000L
        const val NEXT_NUDGE_AFTER = 15_000L
        const val GIVE_UP_AFTER = 60_000L
        const val SLOW_AFTER = 6_000L
        const val ANSWER_TIMEOUT = 25_000L
        const val PHOTO_TIMEOUT = 40_000L // A photo takes long to send on a weak network.
        const val TRY_AGAIN_AFTER = 1_000L
        const val PHOTO_REMINDERS = 3
        const val REMIND_AFTER = 20_000L
        const val OPEN_TIMEOUT = 8_000L
        const val ALREADY_OPEN = 1_500L
        const val CHECK_OPEN = 180L
        const val FOLLOW = 300L
        val AIMED = setOf("tap", "hold", "slide", "type")
        const val RING_PREVIEW = 120L // Brief ring highlight so the user sees what Madad is tapping.
        const val NO_EVENT_WAIT = 800L // Give slow apps time to emit their first UI event before moving on.
        const val ACT_SETTLE = 950L // Upper bound for event-driven settle after an autonomous tap/swipe/back.
        const val RISKY_SETTLE = 2_000L // The same after a step that they allowed, which often leads to another page.
        const val AUTO_WAIT_MIN = 700L // Minimum pause when server returns Wait on a loading spinner in autonomous mode.
        const val AUTO_WAIT_MAX = 1_600L // Maximum wait before re-capturing and re-sending the screen in autonomous mode.
        const val SUGGESTIONS = 1_100L // Upper bound for search suggestions after submitting a query.
        const val RIDE_SUGGESTIONS = 1_600L // Ride-app place autocomplete takes longer over mobile networks.
        const val APPROVED_COMMIT_MS = 45_000L // Same-app continuation window after approving a non-hard-risky commit.
        const val CARD_STAYS = 5_000L

        const val WRITING_LINE = 64 // dp
        const val CARD_STAYS_LONG = 60_000L
        const val LONG_TEXT = 60
        const val MOST_OFFERED = 5
    }
}
