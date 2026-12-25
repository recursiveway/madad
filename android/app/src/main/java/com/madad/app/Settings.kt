package com.madad.app

import android.content.Context
import androidx.core.content.edit
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** What the family member sets up once. */
class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("madad", Context.MODE_PRIVATE)

    /** The address typed in setup, or else the one this build was made with (see build.gradle.kts). */
    val serverUrl: String
        get() = prefs.getString("serverUrl", null) ?: BuildConfig.SERVER_URL

    /** Returns false, and saves nothing, if this is not a web address. */
    fun saveServerUrl(typed: String): Boolean {
        val trimmed = typed.trim().trimEnd('/')
        val url = if ("://" in trimmed) trimmed else "http://$trimmed"
        if (url.toHttpUrlOrNull() == null) return false
        // Only a changed address is saved, so that a later build can bring a new one.
        prefs.edit { if (url == BuildConfig.SERVER_URL) remove("serverUrl") else putString("serverUrl", url) }
        return true
    }

    /** Names of family members, as saved in WhatsApp. They help the server hear names correctly. */
    var names: List<String>
        get() = prefs.getString("names", "").orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }
        set(value) = prefs.edit { putString("names", value.joinToString(",")) }

    /** Where the button was last dragged to, or null before it is ever moved. */
    var buttonPosition: Pair<Int, Int>?
        get() = if (prefs.contains("buttonX")) prefs.getInt("buttonX", 0) to prefs.getInt("buttonY", 0) else null
        set(value) = prefs.edit {
            if (value != null) putInt("buttonX", value.first).putInt("buttonY", value.second)
        }
}
