package com.madad.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppGuardTest {
    private val settings = "com.android.settings"

    private fun blocks(heading: String, app: String = settings) = AppGuard.isSensitiveSettingsPage(app, listOf("Back", heading))

    @Test
    fun `does not look at pages about the lock, passwords and erasing`() {
        val headings = listOf(
            "Enter your PIN", "Enter your device PIN", "Confirm your pattern", "Re-enter your password", "Set a PIN",
            "Draw your pattern again", "Verify PIN", "Choose screen lock", "Screen lock", "Screen lock type",
            "Passwords and accounts", "Passwords & accounts", "Passwords, passkeys & accounts", "Passwords & security", "Passkeys",
            "Fingerprint Unlock", "Set up your fingerprint", "Face recognition", "Biometrics",
            "Erase all data (factory reset)", "Erase all data?", "Factory data reset",
        )
        for (heading in headings) assertTrue(heading, blocks(heading))
    }

    @Test
    fun `knows those pages in Hindi too`() {
        // Word for word from Android 17, also with its invisible joiner in the second one.
        val headings = listOf(
            "अपने डिवाइस का पिन डालें", "स्\u200Dक्रीन लॉक चुनें", "स्क्रीन लॉक", "पिन सेट करें", "पिन की पुष्टि करें", "पासवर्ड फिर से डालें",
            "अनलॉक करने का पैटर्न डालें", "अपना पैटर्न फिर से बनाएं", "पासवर्ड और खाते", "पासवर्ड, पासकी, और खाते",
            "अपना फ़िंगरप्रिंट सेट अप करें", "फ़ेस अनलॉक की सुविधा", "पूरा डेटा हमेशा के लिए मिटाएं (फ़ैक्ट्री रीसेट करें)",
        )
        for (heading in headings) assertTrue(heading, blocks(heading))
    }

    @Test
    fun `looks at all other pages of the settings`() {
        val headings = listOf(
            "Settings", "Display", "Display & touch", "Font size", "Font size and style", "Brightness level", "Sound & vibration",
            "Phone ringtone", "Vibration pattern", "Wi-Fi", "Password", "Pair with Speaker?", "Accessibility", "Storage", "Battery",
            "Lock screen", "Reset options", "Security & privacy", "Date & time",
            "डिसप्ले और टच", "फ़ॉन्ट साइज़", "स्क्रीन की रोशनी का लेवल", "आवाज़ और वाइब्रेशन", "फ़ोन की रिंगटोन", "सुलभता", "स्टोरेज", "बैटरी",
            "लॉक स्क्रीन", "पासवर्ड", "कोई पासवर्ड सेट नहीं है", "आपको अन्य डिवाइस पर भी यह पासकी लिखनी होगी.",
            "A password protects the phone if it's lost or stolen, so choose a PIN that nobody can guess.",
        )
        for (heading in headings) assertFalse(heading, blocks(heading))
    }

    @Test
    fun `guards the settings only, wherever a brand keeps them`() {
        assertFalse(blocks("Enter your PIN", app = "com.whatsapp"))
        assertFalse(blocks("Screen lock", app = "com.android.settingsclone"))
        assertTrue(blocks("Screen lock", app = "com.samsung.android.settings"))
        assertTrue(AppGuard.isSensitiveSettingsPage("com.brand.lock", listOf("Screen lock"), onThisPhone = setOf("com.brand.lock")))
    }

    @Test
    fun `never names a banking app, or Madad itself`() {
        val found = listOf(
            InstalledApp("com.whatsapp", "WhatsApp"),
            InstalledApp("com.phonepe.app", "PhonePe"),
            InstalledApp("com.example.one", "City Bank"),
            InstalledApp("com.example.two", "Shop"),
            InstalledApp("com.example.two", "Shop Pay"), // A second icon of the same app, for money.
            InstalledApp("com.madad.app", "Madad"),
            InstalledApp("com.android.camera", "Camera"),
            InstalledApp("com.whatsapp", "WhatsApp"),
        )
        val named = InstalledApp.shareable(found, own = "com.madad.app").map { it.label }
        assertEquals(listOf("Camera", "WhatsApp"), named)
    }

    @Test
    fun `the last message under a name in WhatsApp's list is no button`() {
        for (more in listOf(
            listOf("Video call", "18:29"), listOf("6:29\u202Fpm", "Missed voice call"), listOf("Send me the photo", "Yesterday"), listOf("27/12/26", "वीडियो कॉल"),
            listOf("Voice call", "शनिवार"),
        )) assertTrue("$more", AppGuard.isChatRow("com.whatsapp", "Leela", more))

        for (name in listOf("Leela Airtel", "T.R. new no.", "Mohan Office")) assertFalse(name, AppGuard.isRiskyTarget(name))
        assertFalse(AppGuard.isChatRow("com.whatsapp", "Leela", listOf("Video call"))) // Without a time it can be a button.
        assertFalse(AppGuard.isChatRow("com.whatsapp", "Video call", listOf("18:29")))
        assertFalse(AppGuard.isChatRow("com.whatsapp", "", listOf("Video call", "18:29")))
        // A row in a list of calls can start a call.
        assertFalse(AppGuard.isChatRow("com.samsung.android.dialer", "Leela", listOf("Call", "18:29")))
        assertFalse(AppGuard.isChatRow("com.instagram.android", "Leela", listOf("Video call", "18:29")))
    }
}
