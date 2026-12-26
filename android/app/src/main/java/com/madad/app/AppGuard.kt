package com.madad.app

import java.text.Normalizer

/** The safety limits that must hold on the phone, before anything is sent to the server. */
object AppGuard {
    /** Money apps whose package name does not give them away. */
    private val MONEY_PACKAGES = listOf(
        "com.google.android.apps.nbu.paisa", // Google Pay
        "com.google.android.apps.walletnfcrel", // Google Wallet
        "com.samsung.android.spay",
        "com.phonepe",
        "net.one97.paytm",
        "in.org.npci", // BHIM
        "com.sbi", // YONO and other SBI apps
        "com.snapwork.hdfc",
        "com.axis.mobile",
        "com.msf.kbank", // Kotak
        "com.canarabank",
        "com.infrasoft.uboi", // Union Bank
        "com.version1", // PNB One
        "com.dreamplug.androidapp", // CRED
        "com.mobikwik_new",
        "com.freecharge",
        "com.naviapp",
        "money.super.payments",
        "money.jupiter",
        "com.fedmobile", // Federal Bank
        "com.sibmobile", // South Indian Bank
        "com.indusind",
        "com.rblbank",
        "com.lcode.smartz", // Karnataka Bank
        "com.bharatpe",
        "com.paytm",
        "indwin.c3.shareapp", // slice
        "com.fampay.in", // FamApp
    )
    private val MONEY_NAME = Regex("""\b(bank|banking|upi|bhim|pay|paisa|wallet)\b""", RegexOption.IGNORE_CASE)

    fun isMoneyApp(packageName: String, appName: String): Boolean {
        val name = packageName.lowercase()
        return "bank" in name ||
            MONEY_PACKAGES.any { name == it || name.startsWith(it) } ||
            MONEY_NAME.containsMatchIn(appName)
    }

    /**
     * WhatsApp and others can open a UPI PIN page inside their own app. Its heading is short, which
     * tells it apart from a bank SMS that warns "never enter your UPI PIN".
     */
    private val UPI_PIN_HEADING = Regex("""\bupi pin\b""", RegexOption.IGNORE_CASE)

    fun isUpiPinPage(labels: List<Label>): Boolean =
        labels.any { label ->
            (label.more + label.text).any { it.length <= 40 && UPI_PIN_HEADING.containsMatchIn(it) }
        }

    /** The settings of most phones. The phone itself names the others, see [SettingDestination.settingsApps]. */
    private val SETTINGS_PACKAGES = listOf("com.android.settings", "com.samsung.android.settings")

    fun isSettingsApp(packageName: String, onThisPhone: Set<String> = emptySet()): Boolean =
        packageName in onThisPhone || SETTINGS_PACKAGES.any { packageName == it || packageName.startsWith("$it.") }

    /**
     * Headings of the pages for the screen lock, saved passwords, fingerprint and face, and for erasing the
     * phone, in English and Hindi. "Password" and "passkey" alone are not among them, because joining a Wi-Fi and
     * pairing a Bluetooth device show those too.
     */
    private val SENSITIVE_HEADINGS = listOf(
        """\b(enter|re-?enter|confirm|verify|set|choose|draw|type|change|create|use)\b""" +
            """( (up|a|an|your|the|new|old|current|device|phone|tablet|work|screen|lock|unlock|sim|backup|numeric))* (pin|password|passcode|pattern)\b""",
        """\b(sim|device|phone|privacy|lock ?screen|screen lock|app lock) (pin|password|passcode|pattern)\b""",
        """\bscreen lock\b(?! sound)|\bunlock (selection|method)\b""",
        """^passwords?( ?&|,| and\b)|^(passwords|passkeys)$|\b(saved passwords|password manager)\b""",
        """\b(fingerprints?|biometrics?|face (unlock|recognition|data|id))\b""",
        """\bfactory (data )?reset\b|\b(erase|delete) (all|everything)\b""",
        "(पिन|पासवर्ड|पैटर्न)( की)?( फिर से)? (डाल|सेट|बना|बदल|चुन|दर्ज|पुष्टि)(?!.*नहीं)|(सिम|डिवाइस|स्क्रीन लॉक) का (पिन|पासवर्ड|पैटर्न)",
        "स्क्रीन लॉक(?! होने)|^पासवर्ड( और|,)",
        "फिंगर ?प्रिंट|फेस अनलॉक|बायोमेट्रिक",
        "पूरा डेटा (हमेशा के लिए )?मिटा|फैक्ट्?री (डेटा )?रीसेट",
    ).map { Regex(it, RegexOption.IGNORE_CASE) }

    /** The same word can be written with and without the dot below, and with invisible joiners. */
    private val OPTIONAL_SIGNS = Regex("[\u093C\u200C\u200D]")

    /**
     * True on a page of the settings where a PIN, password, pattern, fingerprint or face is set or asked for,
     * or where the phone can be erased. [headings] are the texts that cannot be pressed.
     */
    fun isSensitiveSettingsPage(packageName: String, headings: List<String>, onThisPhone: Set<String> = emptySet()): Boolean =
        isSettingsApp(packageName, onThisPhone) && headings.any { heading ->
            val text = Normalizer.normalize(heading.trim(), Normalizer.Form.NFC).replace(OPTIONAL_SIGNS, "")
            // Longer ones are explanations. Hindi vowel signs are not counted, or its headings would seem long.
            text.count { it.category !in VOWEL_SIGNS } <= 45 && SENSITIVE_HEADINGS.any { it.containsMatchIn(text) }
        }

    private val VOWEL_SIGNS = setOf(CharCategory.NON_SPACING_MARK, CharCategory.COMBINING_SPACING_MARK)

    private val SECRET_WORD =
        Regex("""\b(otp|one[- ]time|verification code|passcode|cvv|pin)\b|ओटीपी""", RegexOption.IGNORE_CASE)

    /** 4 to 8 digits, or 123-456. Not part of a longer number, and not an amount such as Rs 5000. */
    private val SECRET_CODE =
        Regex("""(?<![\d.,₹])(?<!rs\.?\s?)(?<!inr\s?)(?<!₹\s?)(\d{4,8}|\d{3}[- ]\d{3})(?![\d]|[.,]\d)""", RegexOption.IGNORE_CASE)

    /** Hides one-time codes in the labels. A picture of the screen can still show them. See hack.md. */
    fun hideCodes(text: String): String =
        if (SECRET_WORD.containsMatchIn(text)) text.replace(SECRET_CODE, "••••") else text
}
