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

    /**
     * A box for a phone number. Shops show things to buy as the hint of their search box, a new one every few seconds, and
     * Madad could not write there while it was "mobiles" or "headphones".
     */
    private const val PHONE_WORDS =
        """(?<!head|ear|smart|micro|mega|gramo|xylo|saxo)phone(?!s\b)|mobile(?!s\b)|(?<!हेड|ईयर|इयर|स्मार्ट|माइक्रो)(?:फोन|फ़ोन)|मोबाइल"""

    /** One of these is enough to leave the box alone, even if it is also called one of the above. */
    private val PRIVATE_BOX = Regex(
        """otp|\bpin\b|passw|passcode|passkey|cvv|\bcode\b|captcha|amount|rupee|price|₹|\brs\b|\bupi\b|account|\bcard\b|ifsc|aadhaa?r|\bpan\b|""" +
            """message|\bchat|comment|reply|caption|e-?mail|$PHONE_WORDS|\bnumber\b|user ?name|log ?in|sign ?in|coupon|promo|""" +
            "ओटीपी|पिन|पासवर्ड|कोड|राशि|रकम|रुपए|रुपये|खाता|कार्ड|आधार|मैसेज|संदेश|चैट|जवाब|टिप्पणी|ईमेल|नंबर",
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

    /** Hard-blocked fields even in approved autonomous mode: secrets, money, credentials, personal identifiers. */
    private val SECRET_FIELD = Regex(
        """otp|\bpin\b|passw|passcode|passkey|cvv|\bcode\b|captcha|amount|rupee|price|₹|\brs\b|\bupi\b|account|\bcard\b|ifsc|aadhaa?r|\bpan\b|""" +
            """e-?mail|$PHONE_WORDS|\bnumber\b|user ?name|log ?in|sign ?in|coupon|promo|""" +
            "ओटीपी|पिन|पासवर्ड|कोड|राशि|रकम|रुपए|रुपये|खाता|कार्ड|आधार|ईमेल|नंबर",
        RegexOption.IGNORE_CASE,
    )

    /** Search/query boxes across Spotify, YouTube Music, WhatsApp, Instagram, Maps, and taxi apps. */
    private val AUTONOMOUS_SEARCH_BOX = Regex(
        """search|find|look ?up|listen|song|music|artist|album|playlist|query|ask|where|destination|pick ?up|drop|location|address|place|landmark|locality|\b(city|area|street)\b|""" +
            "खोज|सर्च|ढूंढ|ढूँढ|गाना|सुन|कहां|कहाँ|पता|जगह|स्थान|गंतव्य|लोकेशन|एड्रेस",
        RegexOption.IGNORE_CASE,
    )

    /** Chat/message compose fields: only writable in approved autonomous mode (sending still requires a separate risky confirmation). */
    private val CHAT_COMPOSE_BOX = Regex(
        """message|\bchat|reply|comment|caption|type here|मैसेज|संदेश|चैट|जवाब|टिप्पणी""",
        RegexOption.IGNORE_CASE,
    )

    private val CHAT_PLACEHOLDER = Regex("""(type )?(a )?message|मैसेज( लिखें)?|संदेश( लिखें)?""", RegexOption.IGNORE_CASE)

    /**
     * True if [content], the text of a box, is what the app itself shows in an empty one. WhatsApp gives its "Message" as a
     * text, and does not say that it is a hint. The same goes for "Enter OTP", which must not be taken for words that
     * somebody wrote. An address with "PIN 364001" is no placeholder.
     */
    fun isPlaceholder(content: String): Boolean {
        val words = content.trim().trimEnd('.', '…', ':', '*').trim()
        if (CHAT_PLACEHOLDER.matches(words)) return true
        return words.isNotEmpty() && words.none(Char::isDigit) && words.split(Regex("""\s+""")).size <= 3 && SECRET_FIELD.containsMatchIn(words)
    }

    /** Explicit search keyword (lets "Search messages" / "Search chats" submit via Enter, unlike compose boxes). */
    private val EXPLICIT_SEARCH = Regex("""search|find|खोज|सर्च|ढूंढ""", RegexOption.IGNORE_CASE)

    /**
     * Autonomous typing guard: allows search boxes in any non-money, non-settings app (including WhatsApp,
     * Instagram, Spotify, YouTube Music) and chat compose boxes when [allowChat] is true. Never allows secrets,
     * passwords, money apps, or settings.
     */
    fun mayWriteAutonomous(
        packageName: String,
        appName: String,
        names: List<String>,
        isPlainText: Boolean,
        onThisPhone: Set<String> = emptySet(),
        allowChat: Boolean = false,
        isSearchAction: Boolean = false,
    ): Boolean {
        if (!isPlainText || isMoneyApp(packageName, appName) || isSettingsApp(packageName, onThisPhone)) return false
        val words = names.filter { it.isNotBlank() }.map(::inWords)
        if (words.any { SECRET_FIELD.containsMatchIn(it) }) return false
        val isChat = words.any { CHAT_COMPOSE_BOX.containsMatchIn(it) } && words.none { EXPLICIT_SEARCH.containsMatchIn(it) }
        if (isChat) return allowChat
        if (isSearchAction || words.any { AUTONOMOUS_SEARCH_BOX.containsMatchIn(it) }) return true
        // Rapido gives its box for the place no name at all. In other apps nobody could tell what such a box is for.
        // In a clock, the only box with words is the one for the name of an alarm.
        return allowChat && (isRideApp(packageName) || isClockApp(packageName))
    }

    private val CLOCK_APP = Regex("""deskclock|clockpackage|alarmclock|bbkclock|\.clock\b""", RegexOption.IGNORE_CASE)

    fun isClockApp(packageName: String): Boolean = CLOCK_APP.containsMatchIn(packageName)

    private val RIDE_APP = Regex("""rapido|uber|olacabs""", RegexOption.IGNORE_CASE)

    /** An app that finds places while one types. The server has the same list, in steps.ts. */
    fun isRideApp(packageName: String): Boolean = RIDE_APP.containsMatchIn(packageName)

    /**
     * True where a video call may be running with its buttons hidden: hardly anything is on the screen then, and no box to
     * write in. Only there a touch in the middle of the screen is harmless.
     */
    fun mayBeVideoCall(packageName: String, roles: List<String>): Boolean =
        MESSAGING_APP.containsMatchIn(packageName) && roles.size <= 8 && "input" !in roles

    /**
     * True ONLY for search/query boxes where triggering IME Enter cannot send a chat message or comment.
     * Always false for chat compose boxes so pressing Enter never silently sends without confirmation.
     */
    fun maySubmitBox(
        packageName: String,
        appName: String,
        names: List<String>,
        isPlainText: Boolean,
        onThisPhone: Set<String> = emptySet(),
        isSearchAction: Boolean = false,
    ): Boolean {
        if (!isPlainText || isMoneyApp(packageName, appName) || isSettingsApp(packageName, onThisPhone)) return false
        val words = names.filter { it.isNotBlank() }.map(::inWords)
        if (words.any { SECRET_FIELD.containsMatchIn(it) }) return false
        val isChat = words.any { CHAT_COMPOSE_BOX.containsMatchIn(it) } && words.none { EXPLICIT_SEARCH.containsMatchIn(it) }
        return !isChat && (isSearchAction || words.any { AUTONOMOUS_SEARCH_BOX.containsMatchIn(it) })
    }

    /**
     * Buttons that send, book, call, post, follow, like, delete, pay, or take another external/irreversible action.
     * "Remove stop" and map-pin pickup confirmations ("Confirm pickup") are reversible steps before booking.
     * The server has the same list, in steps.ts.
     */
    private val RISKY_BUTTON = Regex(
        """^(start )?((video|voice|audio|phone|whatsapp) )?call( (?!info|links?|logs?|history|settings|details|ended|duration|recording|forwarding|waiting|barring)\S.*)?$|""" +
            """^((वीडियो|वॉइस|वॉयस|ऑडियो|विडियो) )?कॉल( (करें|कीजिए|लगाएं))?$|""" +
            """^(send|भेजें|भेजो|post|पोस्ट|share\s+(?:now|post|to\s+story|publicly)|forward|फ़ॉरवर्ड|comment|कमेंट|टिप्पणी|reply|जवाब|""" +
            """follow|फ़ॉलो|unfollow|like|लाइक|subscribe|सब्सक्राइब|submit|सबमिट|""" +
            """book|बुक|confirm(?!\s+(?:pickup|pick[- ]up|location|drop|address)\b)|पुष्टि|buy|खरीदें|pay|भुगतान|checkout|order|place order|schedule(?!\s+alarm\b)|""" +
            """unsend|अनसेंड|delete|मिटाएं|मिटाओ|remove(?!\s+stops?\b)|हटाएं|block|ब्लॉक|report|रिपोर्ट|uninstall|log ?out|sign ?out|leave group|exit group|cancel (ride|order|booking))(\b|\s|$)|""" +
            """\bsend\s+(message|now|photo|video|voice)|\b(book|confirm|request)\s+(auto|bike|cab|ride|car|now|order)|\b(unsend|delete|remove)\s+(for|chat|message|post)|\b(proceed|continue)\s+to\s+pay""",
        RegexOption.IGNORE_CASE,
    )

    /**
     * Hard-gated buttons that ALWAYS require a fresh single-use confirmation bound to that exact UI control
     * (never unlocked by a same-app commit carry-through): payments, sending/posting/publishing, and destructive actions.
     */
    private val HARD_RISKY_BUTTON = Regex(
        """^(send|भेजें|भेजो|post|पोस्ट|share\s+(?:now|post|to\s+story|publicly)|forward|फ़ॉरवर्ड|comment|कमेंट|टिप्पणी|reply|जवाब|""" +
            """buy|खरीदें|pay|भुगतान|checkout|place order|""" +
            """unsend|अनसेंड|delete|मिटाएं|मिटाओ|remove(?!\s+stops?\b)|हटाएं|block|ब्लॉक|report|रिपोर्ट|uninstall|""" +
            """log ?out|sign ?out|leave group|exit group|cancel (ride|order|booking))(\b|\s|$)|""" +
            """\bsend\s+(message|now|photo|video|voice)|\b(unsend|delete|remove)\s+(for|chat|message|post)|\b(proceed|continue)\s+to\s+pay""",
        RegexOption.IGNORE_CASE,
    )

    /** When a chat's last message came, as WhatsApp writes it in its list: "18:29", "6:29 pm", "Yesterday" or "27/12/26". */
    private val WHEN = Regex(
        """^(\d{1,2}[:.]\d{2}([\s\u00A0\u202F]?[ap]\.?m\.?)?|\d{1,2}/\d{1,2}/\d{2,4}|yesterday|today|(mon|tues|wednes|thurs|fri|satur|sun)day|""" +
            """आज|कल|बीता कल|(सोम|मंगल|बुध|गुरु|शुक्र|शनि|रवि)वार)$""",
        RegexOption.IGNORE_CASE,
    )

    /**
     * Somebody's row in WhatsApp's list of chats. A press on it only opens the chat, also when the last message in [more]
     * was "Video call" or "Send me the photo". The time tells it from a button. No other app counts, because a row
     * in a list of calls can start a call. The server has the same rule, in steps.ts.
     */
    fun isChatRow(packageName: String, text: String, more: List<String>): Boolean =
        packageName.startsWith("com.whatsapp") && text.isNotBlank() && !isRiskyTarget(text) && more.any { WHEN.matches(it.trim()) }

    /** True if tapping this label (or any text in [more]) requires a risky-action confirmation. */
    fun isRiskyTarget(text: String, more: List<String> = emptyList()): Boolean =
        RISKY_BUTTON.containsMatchIn(text.trim()) || more.any { RISKY_BUTTON.containsMatchIn(it.trim()) }

    /** True if tapping this label MUST always have a fresh single-use confirmation (never commit carry-through). */
    fun isHardRiskyTarget(text: String, more: List<String> = emptyList()): Boolean =
        HARD_RISKY_BUTTON.containsMatchIn(text.trim()) || more.any { HARD_RISKY_BUTTON.containsMatchIn(it.trim()) }

    /**
     * True for an unnamed icon positioned beside a bottom chat/compose bar (e.g. an icon-only Send/Voice/Heart
     * button), so plain code still gates it behind confirmation instead of relying only on the model.
     */
    fun isUnnamedRiskyIcon(
        text: String,
        more: List<String>,
        boxTopPerMille: Int,
        boxLeftPerMille: Int,
        hasBottomCompose: Boolean,
    ): Boolean {
        if (text.isNotBlank()) return false
        if (more.any { RISKY_BUTTON.containsMatchIn(it.trim()) }) return true
        return hasBottomCompose && boxTopPerMille > 650 && boxLeftPerMille > 550
    }

    private val BROWSER_APP = Regex("""chrome|browser|firefox|opera|\.emmx$""", RegexOption.IGNORE_CASE)

    /** True when tapping [text] would open a link outside a browser — permanently refused. */
    fun isLinkTarget(text: String, packageName: String): Boolean =
        !BROWSER_APP.containsMatchIn(packageName) && A_LINK.containsMatchIn(text)

    /** Never toggle Madad itself inside Accessibility settings. */
    fun isMadadInSettings(packageName: String, text: String, onThisPhone: Set<String> = emptySet()): Boolean =
        isSettingsApp(packageName, onThisPhone) && Regex("""\bmadad\b|मदद""", RegexOption.IGNORE_CASE).containsMatchIn(text)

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
