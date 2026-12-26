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

    /** What a box to search in, or one for a place, is called. In English and Hindi, and in the names that apps give it inside. */
    private val WRITABLE_BOX = Regex(
        """search|find|look ?up|where|destination|pick ?up|drop|location|address|place|landmark|locality|\b(city|area|street)\b|""" +
            "खोज|सर्च|ढूंढ|ढूँढ|कहां|कहाँ|पता|जगह|स्थान|गंतव्य|लोकेशन|एड्रेस|पिकअप|ड्रॉप|शहर|इलाका",
        RegexOption.IGNORE_CASE,
    )

    /** One of these is enough to leave the box alone, even if it is also called one of the above. */
    private val PRIVATE_BOX = Regex(
        """otp|\bpin\b|passw|passcode|passkey|cvv|\bcode\b|captcha|amount|rupee|price|₹|\brs\b|\bupi\b|account|\bcard\b|ifsc|aadhaa?r|\bpan\b|""" +
            """message|\bchat|comment|reply|caption|e-?mail|phone|mobile|\bnumber\b|user ?name|log ?in|sign ?in|coupon|promo|""" +
            "ओटीपी|पिन|पासवर्ड|कोड|राशि|रकम|रुपए|रुपये|खाता|कार्ड|आधार|मैसेज|संदेश|चैट|जवाब|टिप्पणी|ईमेल|मोबाइल|फोन|फ़ोन|नंबर",
        RegexOption.IGNORE_CASE,
    )
    private val MESSAGING_APP = Regex("""whatsapp|messag|\bmms\b|\.sms|telegram|signal|truecaller""", RegexOption.IGNORE_CASE)

    /** The words that a package or an id is made of: "etDropLocation" and "drop_location" both are "drop location". */
    private fun inWords(id: String) =
        id.substringAfterLast('/').replace(Regex("(?<=[a-z])(?=[A-Z])"), " ").replace(Regex("[_.\\-]"), " ")

    /**
     * True for a box in which Madad may write words after they allowed it: one to search in, or one for a place.
     * Everything else is refused, also a box that does not say what it is for. [names] are its hint, its description
     * and the name that the app gives it inside. [isPlainText] is false for passwords, numbers, phone numbers and dates.
     */
    fun mayWriteIn(packageName: String, appName: String, names: List<String>, isPlainText: Boolean, onThisPhone: Set<String> = emptySet()): Boolean {
        if (!isPlainText || isMoneyApp(packageName, appName) || isSettingsApp(packageName, onThisPhone)) return false
        if (MESSAGING_APP.containsMatchIn(packageName) || MESSAGING_APP.containsMatchIn(appName)) return false
        val words = names.filter { it.isNotBlank() }.map(::inWords)
        return words.any { WRITABLE_BOX.containsMatchIn(it) } && words.none { PRIVATE_BOX.containsMatchIn(it) }
    }

    private const val LONGEST_WRITING = 200 // Longer than any address. The server has the same limit, in errand.ts.
    private val A_LINK = Regex("""https?:|\bwww\.|\b[a-z0-9-]+\.[a-z]{2,}/""", RegexOption.IGNORE_CASE)
    private val SECRET_IN_WRITING = Regex("""\b(otp|cvv|pin|password)\b|ओटीपी|पासवर्ड""", RegexOption.IGNORE_CASE)

    /** The name of a place or something to look for. Never a code, a number alone, or a link. */
    fun isWritable(text: String): Boolean =
        text.length in 1..LONGEST_WRITING && text.any(Char::isLetter) && text.none { it == '\n' || it == '\r' } &&
            !A_LINK.containsMatchIn(text) && !SECRET_IN_WRITING.containsMatchIn(text)

    private val SECRET_WORD =
        Regex("""\b(otp|one[- ]time|verification code|passcode|cvv|pin)\b|ओटीपी""", RegexOption.IGNORE_CASE)

    /** 4 to 8 digits, or 123-456. Not part of a longer number, and not an amount such as Rs 5000. */
    private val SECRET_CODE =
        Regex("""(?<![\d.,₹])(?<!rs\.?\s?)(?<!inr\s?)(?<!₹\s?)(\d{4,8}|\d{3}[- ]\d{3})(?![\d]|[.,]\d)""", RegexOption.IGNORE_CASE)

    /** Hides one-time codes in the labels. A picture of the screen can still show them. See hack.md. */
    fun hideCodes(text: String): String =
        if (SECRET_WORD.containsMatchIn(text)) text.replace(SECRET_CODE, "••••") else text
}
