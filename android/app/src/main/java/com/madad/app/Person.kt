package com.madad.app

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log

/** A family member, as saved in setup. The server gets only the name. */
data class Person(
    /** The name the grandparent says out loud. */
    val name: String,
    /** As typed or picked from the contacts. Empty if it was not given. */
    val number: String,
    /** Other words they use for this person, as typed, such as "पोता, छोटू". */
    val alsoCalled: String = "",
) {
    val otherNames: List<String> get() = alsoCalled.split(',', '،', ';', '\n').map { it.trim() }.filter { it.isNotEmpty() }

    /** The number with its country code and nothing else, or null if it cannot be a phone number. */
    private val digits: String?
        get() {
            val typed = number.trim()
            val only = typed.filter { it in '0'..'9' }
            val full = when {
                typed.startsWith("+") -> only
                only.startsWith("00") -> only.drop(2)
                only.length == 11 && only.startsWith("0") -> "91" + only.drop(1)
                only.length == 10 -> "91$only" // Written the way people in India write it.
                else -> only
            }
            return full.takeIf { it.length in 11..15 }
        }

    val canOpen: Boolean get() = digits != null

    /**
     * Opens this person's WhatsApp chat. It only opens the page: nothing is sent, and nobody is called.
     * Returns the package that opened it, or null if that was not possible.
     */
    fun openChat(context: Context): String? {
        val link = Uri.parse("https://wa.me/${digits ?: return null}")
        for (app in WHATSAPP) {
            try {
                context.startActivity(
                    Intent(Intent.ACTION_VIEW, link).setPackage(app).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
                return app
            } catch (_: ActivityNotFoundException) {
                Log.i(TAG, "$app is not on this phone")
            }
        }
        return null
    }

    /**
     * Opens the phone's own calling app with this number filled in. It calls nobody: they still press the
     * call button themselves. This works without the internet. Returns false if there is no such app.
     */
    fun dial(context: Context): Boolean {
        // A contact can have a short number, such as the one of a helpline. It is dialled as it is.
        val full = digits?.let { "+$it" } ?: number.trim().takeIf { typed -> typed.count(Char::isDigit) in 3..10 } ?: return false
        val number = Uri.fromParts("tel", full, null)
        return try {
            context.startActivity(Intent(Intent.ACTION_DIAL, number).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (_: ActivityNotFoundException) {
            Log.i(TAG, "This phone has no calling app")
            false
        }
    }

    private companion object {
        val WHATSAPP = listOf("com.whatsapp", "com.whatsapp.w4b") // The second is WhatsApp Business.
    }
}
