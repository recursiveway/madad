package com.madad.app

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject

/** What the family member sets up once. */
class Settings(context: Context) {
    private val prefs = context.getSharedPreferences("madad", Context.MODE_PRIVATE)

    /** The address typed in setup, or else the one this build was made with (see build.gradle.kts). */
    val serverUrl: String
        get() = prefs.getString("serverUrl", null) ?: BuildConfig.SERVER_URL

    /** The server's password, typed in setup or else from this build. Empty if the server has none. */
    val serverPassword: String
        get() = prefs.getString("serverPassword", null)
            // A typed password is only for the server it was typed for. Another build can bring another server.
            ?.takeIf { prefs.getString("serverPasswordFor", serverUrl) == serverUrl }
            ?: BuildConfig.SERVER_PASSWORD

    /** Save the address first. Returns false, and saves nothing, if it has letters that cannot be sent as a password. */
    fun saveServerPassword(typed: String): Boolean {
        val password = typed.trim()
        if (password.any { it !in '!'..'~' }) return false
        prefs.edit {
            if (password == BuildConfig.SERVER_PASSWORD) remove("serverPassword") else putString("serverPassword", password)
            putString("serverPasswordFor", serverUrl)
        }
        return true
    }

    /** Returns false, and saves nothing, if this is not a web address. */
    fun saveServerUrl(typed: String): Boolean {
        val trimmed = typed.trim().trimEnd('/')
        val url = if ("://" in trimmed) trimmed else "http://$trimmed"
        if (url.toHttpUrlOrNull() == null) return false
        // Only a changed address is saved, so that a later build can bring a new one.
        prefs.edit { if (url == BuildConfig.SERVER_URL) remove("serverUrl") else putString("serverUrl", url) }
        return true
    }

    /** Family members. Their names also help the server hear them correctly. */
    var people: List<Person>
        get() {
            val saved = prefs.getString("people", null)
            // Before numbers were added, only the names were saved.
                ?: return prefs.getString("names", "").orEmpty().split(',')
                    .map { it.trim() }.filter { it.isNotEmpty() }.map { Person(it, number = "") }
            val list = JSONArray(saved)
            return List(list.length()) { i ->
                list.getJSONObject(i).let { Person(it.getString("name"), it.getString("number"), it.optString("alsoCalled")) }
            }
        }
        set(value) = prefs.edit {
            val list = JSONArray(value.map {
                JSONObject().put("name", it.name).put("number", it.number).put("alsoCalled", it.alsoCalled)
            })
            putString("people", list.toString())
        }

    /** Where the button belongs, as a share of the way across and down the screen, so that it fits a turned phone too. */
    var buttonPlace: Pair<Float, Float>
        get() = prefs.getFloat("buttonAcross", 1f) to prefs.getFloat("buttonDown", 0.57f) // In reach of the thumb.
        set(value) = prefs.edit { putFloat("buttonAcross", value.first).putFloat("buttonDown", value.second) }

    /** True when only the slim tab is on screen. Changed on the button itself or in setup. */
    var buttonHidden: Boolean
        get() = prefs.getBoolean(HIDDEN, false)
        set(value) = prefs.edit { putBoolean(HIDDEN, value) }

    /** True once the family said that this phone will not stop Madad to save battery. Most brands do not tell apps. */
    var keepsRunning: Boolean
        get() = prefs.getBoolean("keepsRunning", false)
        set(value) = prefs.edit { putBoolean("keepsRunning", value) }

    /**
     * True when Madad operates apps by itself, and asks only before steps that matter or cannot be undone, such as
     * sending, calling or deleting. False falls back to ring-only voice guidance.
     */
    var autonomousMode: Boolean
        get() = prefs.getBoolean("autonomousMode", true)
        set(value) = prefs.edit { putBoolean("autonomousMode", value) }

    /** Android keeps only a weak hold on this, so it must stay in a field. */
    private var watcher: SharedPreferences.OnSharedPreferenceChangeListener? = null

    /** Calls [onChange] when the button was hidden or shown, no matter where. */
    fun watchHidden(onChange: () -> Unit) {
        stopWatching()
        watcher = SharedPreferences.OnSharedPreferenceChangeListener { _, key -> if (key == HIDDEN) onChange() }
            .also(prefs::registerOnSharedPreferenceChangeListener)
    }

    fun stopWatching() {
        watcher?.let(prefs::unregisterOnSharedPreferenceChangeListener)
        watcher = null
    }

    private companion object {
        const val HIDDEN = "buttonHidden"
    }
}
