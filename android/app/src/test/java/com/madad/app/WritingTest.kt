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
