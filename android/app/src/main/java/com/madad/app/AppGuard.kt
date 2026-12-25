package com.madad.app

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

    private val SECRET_WORD =
        Regex("""\b(otp|one[- ]time|verification code|passcode|cvv|pin)\b|ओटीपी""", RegexOption.IGNORE_CASE)

    /** 4 to 8 digits, or 123-456. Not part of a longer number, and not an amount such as Rs 5000. */
    private val SECRET_CODE =
        Regex("""(?<![\d.,₹])(?<!rs\.?\s?)(?<!inr\s?)(?<!₹\s?)(\d{4,8}|\d{3}[- ]\d{3})(?![\d]|[.,]\d)""", RegexOption.IGNORE_CASE)

    /** Hides one-time codes in the labels. A picture of the screen can still show them. See hack.md. */
    fun hideCodes(text: String): String =
        if (SECRET_WORD.containsMatchIn(text)) text.replace(SECRET_CODE, "••••") else text
}
