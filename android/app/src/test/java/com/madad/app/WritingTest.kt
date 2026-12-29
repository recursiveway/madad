package com.madad.app

import android.text.InputType
import androidx.compose.ui.unit.IntRect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WritingTest {
    private val taxi = "com.rapido.passenger"

    private fun mayWrite(vararg names: String, app: String = taxi, appName: String = "Rapido", plain: Boolean = true) =
        AppGuard.mayWriteIn(app, appName, names.toList(), plain)

    @Test
    fun `writes in boxes for a place and for searching`() {
        for (name in listOf(
            "Drop location", "Where are you going?", "Enter pickup location", "Search", "Search YouTube", "Search or type web address",
            "Your current location", "कहाँ जाना है?", "यहां खोजें", "YouTube पर सर्च करें", "com.rapido.passenger:id/etDropLocation", "app:id/search_edit_text",
        )) assertTrue(name, mayWrite(name))
    }

    @Test
    fun `never writes where a secret, an amount or a message belongs`() {
        for (name in listOf(
            "Enter OTP", "PIN", "UPI PIN", "Password", "CVV", "Enter amount", "₹ Amount", "Type a message", "Message", "Reply", "Add a comment",
            "Email address", "Mobile number", "Phone number", "Search messages", "ओटीपी डालें", "पासवर्ड", "राशि", "मैसेज लिखें", "app:id/otpAddress",
            "Promo code", "Account number", "Card number",
        )) assertFalse(name, mayWrite(name))
    }

    @Test
    fun `one private name is enough to refuse a box`() {
        assertFalse(mayWrite("Address", "app:id/password"))
        assertFalse(mayWrite("Enter OTP", "app:id/search"))
    }

    @Test
    fun `refuses a box that does not say what it is for`() {
        assertFalse(mayWrite())
        assertFalse(mayWrite("", " "))
        assertFalse(mayWrite("app:id/edit_text_1"))
    }

    @Test
    fun `refuses money apps, chats and the settings whatever the box is called`() {
        assertFalse(mayWrite("Search", app = "com.phonepe.app", appName = "PhonePe"))
        assertFalse(mayWrite("Search", app = "com.example", appName = "My Bank"))
        assertFalse(mayWrite("Search", app = "com.whatsapp", appName = "WhatsApp"))
        assertFalse(mayWrite("Search", app = "com.google.android.apps.messaging", appName = "Messages"))
        assertFalse(mayWrite("Search settings", app = "com.android.settings", appName = "Settings"))
        assertFalse(AppGuard.mayWriteIn("com.brand.battery", "Battery", listOf("Search"), true, onThisPhone = setOf("com.brand.battery")))
    }

    @Test
    fun `refuses everything but plain text`() {
        assertFalse(mayWrite("Drop location", plain = false))
        val text = InputType.TYPE_CLASS_TEXT
        assertTrue(isPlainText(text))
        assertTrue(isPlainText(text or InputType.TYPE_TEXT_VARIATION_POSTAL_ADDRESS or InputType.TYPE_TEXT_FLAG_CAP_WORDS))
        assertTrue(isPlainText(text or InputType.TYPE_TEXT_VARIATION_URI))
        assertFalse(isPlainText(text or InputType.TYPE_TEXT_VARIATION_PASSWORD))
        assertFalse(isPlainText(text or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD))
        assertFalse(isPlainText(text or InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD))
        assertFalse(isPlainText(text or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS))
        assertFalse(isPlainText(InputType.TYPE_CLASS_NUMBER))
        assertFalse(isPlainText(InputType.TYPE_CLASS_PHONE))
        assertFalse(isPlainText(InputType.TYPE_CLASS_DATETIME))
    }

    @Test
    fun `writes names of places, but no codes, links or long texts`() {
        for (text in listOf("Lal Qila", "लाल किला", "12, MG Road, near City Mall, Pune 411001", "purane gaane")) assertTrue(text, AppGuard.isWritable(text))
        for (text in listOf(
            "", "482913", "OTP 482913", "मेरा ओटीपी 1234", "my password abc", "https://example.com/x", "www.example.com", "bit.ly/abc", "MG Road\nPune",
            "a".repeat(201),
        )) assertFalse(text, AppGuard.isWritable(text))
    }

    @Test
    fun `a thing to buy in the hint is no box for a phone number`() {
        val shop = "com.flipkart.android"
        for (hint in listOf(
            "mobiles", "Search \"headphones\"", "Search for earphones", "smartphone", "Bluetooth headphone", "हेडफोन", "ईयरफ़ोन", "Search for smartphones",
        )) {
            assertTrue(hint, AppGuard.mayWriteAutonomous(shop, "Flipkart", listOf(hint), true, isSearchAction = true))
            assertTrue(hint, AppGuard.maySubmitBox(shop, "Flipkart", listOf(hint), true, isSearchAction = true))
        }
        for (hint in listOf(
            "Mobile", "Mobile no.", "Enter mobile number", "Phone", "Phone number", "etPhone", "app:id/phonenumber", "app:id/mobile_no", "app:id/etMobileNumber",
            "मोबाइल", "फोन", "फ़ोन नंबर", "Search by phone",
        )) {
            assertFalse(hint, AppGuard.mayWriteAutonomous(shop, "Flipkart", listOf(hint), true, allowChat = true, isSearchAction = true))
            assertFalse(hint, mayWrite("Search", hint))
        }
    }

    @Test
    fun `writes only where the cursor is in the right box`() {
        assertTrue(isRightCursor(isAtBox = true, hasMoved = false, isRideApp = false))
        // A search page that opened has its real box somewhere else than the bar that led there.
        assertTrue(isRightCursor(isAtBox = false, hasMoved = true, isRideApp = false))
        // It was in another box before, and still is.
        assertFalse(isRightCursor(isAtBox = false, hasMoved = false, isRideApp = false))
        // The box for where they are must never get the place where they go.
        assertFalse(isRightCursor(isAtBox = false, hasMoved = true, isRideApp = true))
        assertTrue(isRightCursor(isAtBox = true, hasMoved = true, isRideApp = true))
    }

    @Test
    fun `follows a box while they write in it`() {
        assertTrue(isSameName("Drop location", "Lal Qila", "input"))
        assertFalse(isSameName("Drop location", "Lal Qila", "button"))
    }

    @Test
    fun `knows how the phone is moved through`() {
        assertEquals("buttons", DeviceInfo.navigationOf(0, null))
        assertEquals("buttons", DeviceInfo.navigationOf(1, false))
        assertEquals("gestures", DeviceInfo.navigationOf(2, true))
        assertEquals("gestures", DeviceInfo.navigationOf(null, false))
        assertEquals("buttons", DeviceInfo.navigationOf(null, true))
        assertEquals(null, DeviceInfo.navigationOf(null, null))
        assertEquals("gestures", DeviceInfo.navigationOf(7, false))
    }

    @Test
    fun `autonomous mode allows search in Spotify, YT Music, WhatsApp, and Instagram, and chat compose only when allowed`() {
        assertTrue(AppGuard.mayWriteAutonomous("com.spotify.music", "Spotify", listOf("What do you want to listen to?"), true))
        assertTrue(AppGuard.mayWriteAutonomous("com.google.android.apps.youtube.music", "YT Music", listOf("Search songs, albums, artists"), true))
        assertTrue(AppGuard.mayWriteAutonomous("com.whatsapp", "WhatsApp", listOf("Ask Meta AI or Search"), true))
        assertTrue(AppGuard.mayWriteAutonomous("com.instagram.android", "Instagram", listOf("Search messages"), true))

        // Chat compose box requires allowChat = true.
        assertFalse(AppGuard.mayWriteAutonomous("com.whatsapp", "WhatsApp", listOf("Message"), true, allowChat = false))
        assertTrue(AppGuard.mayWriteAutonomous("com.whatsapp", "WhatsApp", listOf("Message"), true, allowChat = true))
        assertTrue(AppGuard.mayWriteAutonomous("com.instagram.android", "Instagram", listOf("Message..."), true, allowChat = true))

        // Secrets, money apps, and settings remain strictly blocked even with allowChat = true.
        assertFalse(AppGuard.mayWriteAutonomous("com.phonepe.app", "PhonePe", listOf("Search"), true, allowChat = true))
        assertFalse(AppGuard.mayWriteAutonomous("com.android.settings", "Settings", listOf("Search settings"), true, allowChat = true))
        assertFalse(AppGuard.mayWriteAutonomous("com.instagram.android", "Instagram", listOf("Enter OTP"), true, allowChat = true))
        assertFalse(AppGuard.mayWriteAutonomous("com.instagram.android", "Instagram", listOf("Password"), true, allowChat = true))
        assertFalse(AppGuard.mayWriteAutonomous("com.whatsapp", "WhatsApp", listOf("Enter amount"), true, allowChat = true))
        assertFalse(AppGuard.mayWriteAutonomous("com.whatsapp", "WhatsApp", listOf("Search"), isPlainText = false, allowChat = true))
    }

    @Test
    fun `maySubmitBox allows Enter only in search boxes and never in chat compose boxes`() {
        assertTrue(AppGuard.maySubmitBox("com.spotify.music", "Spotify", listOf("What do you want to listen to?"), true))
        assertTrue(AppGuard.maySubmitBox("com.google.android.apps.youtube.music", "YT Music", listOf("Search songs, albums, artists"), true))
        assertTrue(AppGuard.maySubmitBox("com.whatsapp", "WhatsApp", listOf("Ask Meta AI or Search"), true))
        assertTrue(AppGuard.maySubmitBox("com.instagram.android", "Instagram", listOf("Search messages"), true))

        // Chat / comment / reply compose boxes MUST NEVER submit on Enter!
        assertFalse(AppGuard.maySubmitBox("com.whatsapp", "WhatsApp", listOf("Message"), true))
        assertFalse(AppGuard.maySubmitBox("com.whatsapp", "WhatsApp", listOf("Type a message"), true))
        assertFalse(AppGuard.maySubmitBox("com.instagram.android", "Instagram", listOf("Message..."), true))
        assertFalse(AppGuard.maySubmitBox("com.instagram.android", "Instagram", listOf("Add a comment"), true))
        assertFalse(AppGuard.maySubmitBox("com.instagram.android", "Instagram", listOf("Reply"), true))
        assertFalse(AppGuard.maySubmitBox("com.phonepe.app", "PhonePe", listOf("Search"), true))
    }

    @Test
    fun `detects risky targets, unnamed send icons, links, and Madad settings toggle`() {
        for (risky in listOf(
            "Send", "Send message", "भेजें", "Video call", "Voice call", "Call Ashu", "वीडियो कॉल",
            "Book Auto", "Book Bike", "Confirm order", "Confirm ride", "Follow", "Like", "Subscribe", "Comment", "Reply", "Submit", "Proceed to pay", "Cancel ride",
            "Unsend", "अनसेंड", "Unsend message", "Delete", "Delete message", "Post", "Share to story", "Share now", "Forward", "Buy", "Pay", "Order", "Block", "Report", "Uninstall", "Log out",
        )) assertTrue(risky, AppGuard.isRiskyTarget(risky))

        assertTrue(AppGuard.isRiskyTarget("", listOf("Book Auto")))
        assertTrue(AppGuard.isUnnamedRiskyIcon("", emptyList(), boxTopPerMille = 900, boxLeftPerMille = 860, hasBottomCompose = true))
        assertFalse(AppGuard.isUnnamedRiskyIcon("", emptyList(), boxTopPerMille = 900, boxLeftPerMille = 860, hasBottomCompose = false))

        for (safe in listOf(
            "Messages", "Direct", "Search", "Shubham", "Play", "Pause", "Next", "Home", "Back", "Calls", "Call info", "End call", "Auto ₹59",
            "Confirm pickup", "Confirm location", "Confirm drop", "Update pickup", "Schedule alarm", "Share",
        )) assertFalse(safe, AppGuard.isRiskyTarget(safe))
        assertTrue(AppGuard.isRiskyTarget("Schedule ride"))
        assertTrue(AppGuard.isRiskyTarget("Schedule"))

        // Hard-risky buttons ALWAYS require fresh single-use confirmation (never commit carry-through).
        for (hard in listOf("Send", "भेजें", "Pay", "Proceed to pay", "Buy", "Unsend", "Delete message", "Cancel ride", "Block", "Report", "Log out", "Share to story")) {
            assertTrue(hard, AppGuard.isHardRiskyTarget(hard))
        }
        for (nonHard in listOf("Book Auto", "Book Cab Economy", "Call Ashu", "Confirm pickup", "Messages", "Share")) {
            assertFalse(nonHard, AppGuard.isHardRiskyTarget(nonHard))
        }

        assertTrue(AppGuard.isLinkTarget("https://example.com/x", "com.whatsapp"))
        assertFalse(AppGuard.isLinkTarget("https://example.com/x", "com.android.chrome"))
        assertTrue(AppGuard.isMadadInSettings("com.android.settings", "Madad"))
        assertFalse(AppGuard.isMadadInSettings("com.instagram.android", "Madad"))
    }

    @Test
    fun `keeps the last twenty requests of one hour`() {
        val now = 10 * Earlier.KEEP_MS
        val old = Earlier(now - Earlier.KEEP_MS - 1, "old", "")
        val all = listOf(old) + List(25) { Earlier(now - 1000L * (25 - it), "$it", "") }
        val kept = Earlier.recent(all, now)
        assertEquals(20, kept.size)
        assertEquals("24", kept.last().asked)
        assertEquals("5", kept.first().asked)
        assertEquals(emptyList<Earlier>(), Earlier.recent(listOf(old), now))
    }

    @Test
    fun `trimPcm removes leading and trailing dead silence while keeping edge padding`() {
        val frameBytes = 4
        val totalFrames = 20
        val pcm = ByteArray(totalFrames * frameBytes) { (it / frameBytes).toByte() }
        // Speech occurred in frames 5..8, surrounded by 5 leading and 11 trailing silent frames.
        val trimmed = trimPcm(pcm, firstSpokenFrame = 5, lastSpokenFrame = 8, totalFrames = totalFrames, frameBytes = frameBytes, padFrames = 2)
        // Expected kept frames: 3..10 inclusive = 8 frames (32 bytes).
        assertEquals(8 * frameBytes, trimmed.size)
        assertEquals(3.toByte(), trimmed.first())
        assertEquals(10.toByte(), trimmed.last())

        // Speech at boundaries stays clamped cleanly.
        val edge = trimPcm(pcm, firstSpokenFrame = 0, lastSpokenFrame = 19, totalFrames = totalFrames, frameBytes = frameBytes, padFrames = 2)
        assertEquals(pcm.size, edge.size)
    }

    @Test
    fun `Offer and Incoming Act expose safe default speed flags`() {
        val offerDefault = Offer(yes = "हाँ", write = "", kind = "task")
        assertTrue(offerDefault.needsScreen)

        val offerNoScreen = Offer(yes = "हाँ", write = "", kind = "task", needsScreen = false)
        assertFalse(offerNoScreen.needsScreen)

        val actDefault = Incoming.Act(text = "दबा रहा हूँ।", audio = null, action = "tap", target = 2)
        assertFalse(actDefault.openOnly)

        val actOpenOnly = Incoming.Act(text = "Instagram खोल रहा हूँ।", audio = null, action = "open_app", app = "com.instagram.android", openOnly = true)
        assertTrue(actOpenOnly.openOnly)
        assertEquals(-1, actDefault.percent)

        val actSlide = Incoming.Act(text = "ब्राइटनेस बढ़ा रहा हूँ।", audio = null, action = "slide", target = 1, direction = "right", percent = 100)
        assertEquals(100, actSlide.percent)
        assertEquals(-1, actDefault.hour)
        assertEquals(-1, actDefault.minute)

        val actAlarm = Incoming.Act(text = "अलार्म लगा रहा हूँ।", audio = null, action = "set_alarm", hour = 7, minute = 30, days = listOf(1, 2, 3, 4, 5, 6, 7))
        assertEquals(7, actAlarm.hour)
        assertEquals(30, actAlarm.minute)
        assertEquals(listOf(1, 2, 3, 4, 5, 6, 7), actAlarm.days)
        assertEquals(emptyList<Int>(), actDefault.days)
    }

    @Test
    fun `shouldWatchScreen prevents self-interruption while speaking questions or confirmations`() {
        // Speaking a question (listen=true) or risky offer must NOT watch screen changes and cut off Madad's own voice.
        assertFalse(shouldWatchScreen(canPickText = false, isWatching = false, isSpeaking = true, understood = true, expectingAnswer = true, hasOffer = false))
        assertFalse(shouldWatchScreen(canPickText = false, isWatching = false, isSpeaking = true, understood = true, expectingAnswer = false, hasOffer = true))
        // Reading text aloud stays quiet too.
        assertFalse(shouldWatchScreen(canPickText = true, isWatching = true, isSpeaking = false, understood = true, expectingAnswer = false, hasOffer = false))
        // Normal guided speaking or WATCHING mode watches as expected.
        assertTrue(shouldWatchScreen(canPickText = false, isWatching = false, isSpeaking = true, understood = true, expectingAnswer = false, hasOffer = false))
        assertTrue(shouldWatchScreen(canPickText = false, isWatching = true, isSpeaking = false, understood = true, expectingAnswer = false, hasOffer = false))
    }

    @Test
    fun `ApprovedCommit is scoped to the same app and expires cleanly`() {
        val commit = ApprovedCommit(app = "com.rapido.passenger", expiresAt = 10_000L)
        assertTrue(commit.matches("com.rapido.passenger", now = 9_999L))
        assertFalse(commit.matches("com.rapido.passenger", now = 10_000L))
        assertFalse(commit.matches("com.whatsapp", now = 5_000L))
    }

    @Test
    fun `slider target math and percentage parsing work across ranges`() {
        assertEquals(100f, computeSlideTarget(0f, 100f, 46f, "right", percent = 100), 0.01f)
        assertEquals(0f, computeSlideTarget(0f, 100f, 46f, "left", percent = 0), 0.01f)
        assertEquals(127.5f, computeSlideTarget(0f, 255f, 50f, "right", percent = 50), 0.01f)
        assertEquals(71f, computeSlideTarget(0f, 100f, 46f, "right", percent = null), 0.01f)
        assertEquals(21f, computeSlideTarget(0f, 100f, 46f, "left", percent = null), 0.01f)
        assertEquals(1.3f, computeSlideTarget(0.85f, 1.3f, 1.25f, "right", percent = null), 0.01f)

        assertEquals(46, parseSliderPercent("46%"))
        assertEquals(98, parseSliderPercent("", "Brightness, 98%"))
        assertEquals(0, parseSliderPercent("0 %"))
        assertEquals(null, parseSliderPercent("Brightness", "150%"))
    }

    @Test
    fun `edge glow shows only while Madad is actively controlling the screen`() {
        assertTrue(isControllingScreen(taskApproved = true, inMoneyApp = false, deviceLocked = false, hasPendingOffer = false, isActiveWorkMode = true))
        // Off when not approved (guide-only or before permission), paused on confirmation/question, idle, locked, or in banking app.
        assertFalse(isControllingScreen(taskApproved = false, inMoneyApp = false, deviceLocked = false, hasPendingOffer = false, isActiveWorkMode = true))
        assertFalse(isControllingScreen(taskApproved = true, inMoneyApp = true, deviceLocked = false, hasPendingOffer = false, isActiveWorkMode = true))
        assertFalse(isControllingScreen(taskApproved = true, inMoneyApp = false, deviceLocked = true, hasPendingOffer = false, isActiveWorkMode = true))
        assertFalse(isControllingScreen(taskApproved = true, inMoneyApp = false, deviceLocked = false, hasPendingOffer = true, isActiveWorkMode = true))
        assertFalse(isControllingScreen(taskApproved = true, inMoneyApp = false, deviceLocked = false, hasPendingOffer = false, isActiveWorkMode = false))
    }

    @Test
    fun `isSearchAction allows generic app search fields while still blocking secrets, chats, money apps, and settings`() {
        // Generic search bars (X, Launcher, Instagram results pill) with custom/empty hints work when isSearchAction=true.
        assertTrue(AppGuard.mayWriteAutonomous("com.twitter.android", "X", listOf("com.twitter.android:id/query_view"), true, isSearchAction = true))
        assertTrue(AppGuard.maySubmitBox("com.twitter.android", "X", listOf("com.twitter.android:id/query_view"), true, isSearchAction = true))
        assertTrue(AppGuard.mayWriteAutonomous("com.nothing.launcher", "Launcher", emptyList(), true, isSearchAction = true))
        assertTrue(AppGuard.maySubmitBox("com.nothing.launcher", "Launcher", emptyList(), true, isSearchAction = true))
        assertTrue(AppGuard.mayWriteAutonomous("com.instagram.android", "Instagram", listOf("sarvam"), true, isSearchAction = true))
        assertTrue(AppGuard.maySubmitBox("com.instagram.android", "Instagram", listOf("sarvam"), true, isSearchAction = true))

        // Hard safety walls remain intact even with isSearchAction=true!
        assertFalse(AppGuard.mayWriteAutonomous("com.twitter.android", "X", listOf("Password"), true, isSearchAction = true))
        assertFalse(AppGuard.maySubmitBox("com.twitter.android", "X", listOf("Enter OTP"), true, isSearchAction = true))
        assertFalse(AppGuard.maySubmitBox("com.whatsapp", "WhatsApp", listOf("Message"), true, isSearchAction = true))
        assertFalse(AppGuard.maySubmitBox("com.instagram.android", "Instagram", listOf("Message..."), true, isSearchAction = true))
        assertFalse(AppGuard.mayWriteAutonomous("com.phonepe.app", "PhonePe", listOf("Search"), true, isSearchAction = true))
        assertFalse(AppGuard.mayWriteAutonomous("com.android.settings", "Settings", listOf("Search"), true, isSearchAction = true))
        assertFalse(AppGuard.mayWriteAutonomous("com.twitter.android", "X", listOf("Search"), isPlainText = false, isSearchAction = true))

        // Rapido gives its box for the place no name. Only in such an app that is enough, and never for a secret.
        assertTrue(AppGuard.mayWriteAutonomous("com.rapido.passenger", "Rapido", emptyList(), true, allowChat = true, isSearchAction = false))
        assertFalse(AppGuard.mayWriteAutonomous("com.rapido.passenger", "Rapido", emptyList(), true, allowChat = false, isSearchAction = false))
        assertFalse(AppGuard.mayWriteAutonomous("com.rapido.passenger", "Rapido", listOf("Enter OTP"), true, allowChat = true, isSearchAction = false))
        assertFalse(AppGuard.mayWriteAutonomous("com.whatsapp", "WhatsApp", emptyList(), true, allowChat = true, isSearchAction = false))

        // The name of an alarm, such as "BP की दवाई".
        assertTrue(AppGuard.mayWriteAutonomous("com.google.android.deskclock", "Clock", listOf("Label"), true, allowChat = true))
        assertTrue(AppGuard.mayWriteAutonomous("com.sec.android.app.clockpackage", "Clock", listOf("Alarm name"), true, allowChat = true))
        assertFalse(AppGuard.mayWriteAutonomous("com.google.android.deskclock", "Clock", listOf("Label"), true, allowChat = false))
        assertFalse(AppGuard.maySubmitBox("com.google.android.deskclock", "Clock", listOf("Label"), true))
        assertFalse(AppGuard.mayWriteAutonomous("com.example.shop", "Shop", emptyList(), true, allowChat = true, isSearchAction = false))
    }

    @Test
    fun `what an app shows in an empty box is its name, also if the app does not call it a hint`() {
        // WhatsApp's box in a chat: the id says nothing, and "Message" comes as a text.
        for (hint in listOf("Message", "Message…", "Type a message", "मैसेज")) {
            val names = listOf("com.whatsapp:id/entry") + withoutContent(listOf(hint), hint)
            assertTrue(hint, AppGuard.mayWriteAutonomous("com.whatsapp", "WhatsApp", names, true, allowChat = true))
            assertFalse(hint, AppGuard.mayWriteAutonomous("com.whatsapp", "WhatsApp", names, true, allowChat = false))
        }
        for (hint in listOf("Enter OTP", "Amount", "UPI PIN", "Password")) {
            assertEquals(listOf(hint), withoutContent(listOf(hint), hint))
            assertFalse(hint, AppGuard.mayWriteAutonomous("com.example.shop", "Shop", withoutContent(listOf(hint), hint), true, isSearchAction = true))
        }
        for (written in listOf("Himalaya Mall", "Message me when you are at the station", "PIN 364001")) assertFalse(written, AppGuard.isPlaceholder(written))
    }

    @Test
    fun `a picture is cut to what is between the bars of the app`() {
        // Google Photos: back, date, menu, and Share, Edit, Trash. The photo itself is a button too.
        assertEquals(108 to 900, betweenBars(listOf(66..108, 72..106, 200..800, 900..975, 902..970)))
        assertEquals(0 to 1000, betweenBars(listOf(0..1000)))
        assertEquals(0 to 1000, betweenBars(emptyList()))
    }

    @Test
    fun `what is written in a box is not its name`() {
        val old = "Phone Market, Bhavnagar, PIN 364001"
        assertEquals(listOf("Drop location"), withoutContent(listOf("Drop location", old, "PIN 364001"), old))
        assertEquals(listOf("Enter OTP"), withoutContent(listOf("Enter OTP"), "Himalaya Mall"))
        assertEquals(listOf("Enter OTP"), withoutContent(listOf("Enter OTP"), ""))
        // The label on the screen hides what looks like a code.
        assertEquals("Phone Market, Bhavnagar, PIN ••••", AppGuard.hideCodes(old))
        assertEquals(listOf("Drop location"), withoutContent(listOf("Drop location", AppGuard.hideCodes(old)), old))
        // Without its content left out, this box for a place would be taken for one for a PIN.
        assertFalse(AppGuard.mayWriteAutonomous("com.rapido.passenger", "Rapido", listOf(old), true, allowChat = true))
        assertTrue(AppGuard.mayWriteAutonomous("com.rapido.passenger", "Rapido", withoutContent(listOf(old), old), true, allowChat = true))
    }

    @Test
    fun `a stop of a ride may be removed without asking, and nothing else`() {
        for (safe in listOf("remove stop", "Remove stop 1", "Remove Stops")) assertFalse(safe, AppGuard.isRiskyTarget(safe))
        for (risky in listOf("Remove", "Remove chat", "Remove stopwatch", "Delete stop", "Book Bike")) assertTrue(risky, AppGuard.isRiskyTarget(risky))
    }

    @Test
    fun `the middle of the screen is touched only where a video call can be`() {
        assertTrue(AppGuard.mayBeVideoCall("com.whatsapp", listOf("text", "image")))
        assertFalse(AppGuard.mayBeVideoCall("com.whatsapp", listOf("text", "input")))
        assertFalse(AppGuard.mayBeVideoCall("com.whatsapp", List(12) { "button" }))
        assertFalse(AppGuard.mayBeVideoCall("com.rapido.passenger", listOf("text")))
    }

    @Test
    fun `pickBoxAt prefers inner caption over enclosing container and snaps within slop`() {
        val outerCard = 1 to IntRect(0, 100, 1000, 900)
        val caption = 2 to IntRect(40, 720, 960, 860)
        val header = 3 to IntRect(40, 110, 400, 170)
        val boxes = listOf(outerCard, caption, header)

        // Tap inside both outerCard and caption -> picks smaller caption (#2).
        assertEquals(2, pickBoxAt(300f, 780f, boxes, slopPx = 60f))
        // Tap inside header -> picks header (#3).
        assertEquals(3, pickBoxAt(120f, 140f, boxes, slopPx = 60f))
        // Tap slightly below caption (within slopPx=60) when outerCard isn't covering it -> snaps to caption (#2).
        assertEquals(2, pickBoxAt(300f, 895f, listOf(caption, header), slopPx = 60f))
        // Tap far from all boxes -> returns null.
        assertNull(pickBoxAt(300f, 1400f, boxes, slopPx = 60f))
    }

    @Test
    fun `Incoming Say exposes pickText, openPicker, and readMore flags with safe false defaults`() {
        val normal = Incoming.Say("ठीक है।", audio = null, target = 0, again = false, done = true, listen = false, callHome = false, offer = null)
        assertFalse(normal.pickText)
        assertFalse(normal.openPicker)
        assertFalse(normal.readMore)

        val article = Incoming.Say(
            "इस खबर में लिखा है...",
            audio = null,
            target = 0,
            again = false,
            done = false,
            listen = false,
            callHome = false,
            offer = null,
            pickText = true,
            openPicker = false,
            readMore = true,
        )
        assertTrue(article.pickText)
        assertFalse(article.openPicker)
        assertTrue(article.readMore)
        assertTrue(Incoming.NeedPicture.isLast)
        assertTrue(Incoming.ReadScroll.isLast)
    }

    @Test
    fun `declutterPickerCandidates hides browser chrome and outer wrapper containers on dense articles`() {
        val candidates = listOf(
            PickerCandidate(1, "Share", tappable = true, box = IntRect(900, 20, 1040, 100)),
            PickerCandidate(2, "12", tappable = true, box = IntRect(800, 20, 880, 100)),
            PickerCandidate(3, "Article container", tappable = false, box = IntRect(20, 180, 1060, 1600)),
            PickerCandidate(4, "India Unveils Sovereign Voice AI Plan Across 22 Languages", tappable = false, box = IntRect(40, 200, 1040, 360)),
            PickerCandidate(5, "The government announced an open voice AI program to help citizens read English articles in Hindi.", tappable = false, box = IntRect(40, 400, 1040, 720)),
            PickerCandidate(6, "Subscribe", tappable = true, box = IntRect(40, 2220, 400, 2320)),
            PickerCandidate(7, "Tech", tappable = true, box = IntRect(40, 760, 180, 820)),
        )
        val kept = declutterPickerCandidates(candidates, screenHeight = 2400).map { it.id }
        // Keeps headline (#4) and body paragraph (#5); drops top/bottom chrome (#1, #2, #6), chip (#7), and wrapper (#3).
        assertEquals(listOf(4, 5), kept)

        // On a screen with only short labels (no long prose), falls back cleanly instead of hiding everything.
        val shortOnly = listOf(
            PickerCandidate(1, "Home", tappable = true, box = IntRect(20, 200, 200, 280)),
            PickerCandidate(2, "Settings", tappable = true, box = IntRect(20, 320, 300, 400)),
        )
        assertEquals(listOf(1, 2), declutterPickerCandidates(shortOnly, screenHeight = 2400).map { it.id })
    }
}
