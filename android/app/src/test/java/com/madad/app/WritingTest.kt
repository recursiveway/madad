package com.madad.app

import android.text.InputType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
            "Book Auto", "Book Bike", "Confirm pickup", "Follow", "Like", "Subscribe", "Comment", "Reply", "Submit", "Proceed to pay", "Cancel ride",
            "Unsend", "अनसेंड", "Unsend message", "Delete", "Delete message", "Post", "Share", "Forward", "Buy", "Pay", "Order", "Block", "Report", "Uninstall", "Log out",
        )) assertTrue(risky, AppGuard.isRiskyTarget(risky))

        assertTrue(AppGuard.isRiskyTarget("", listOf("Book Auto")))
        assertTrue(AppGuard.isUnnamedRiskyIcon("", emptyList(), boxTopPerMille = 900, boxLeftPerMille = 860, hasBottomCompose = true))
        assertFalse(AppGuard.isUnnamedRiskyIcon("", emptyList(), boxTopPerMille = 900, boxLeftPerMille = 860, hasBottomCompose = false))

        for (safe in listOf(
            "Messages", "Direct", "Search", "Shubham", "Play", "Pause", "Next", "Home", "Back", "Calls", "Call info", "End call", "Auto ₹59",
        )) assertFalse(safe, AppGuard.isRiskyTarget(safe))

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
}
