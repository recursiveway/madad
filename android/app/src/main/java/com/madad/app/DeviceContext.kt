package com.madad.app

import android.app.NotificationManager
import android.app.SearchManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.media.AudioManager
import android.media.RingtoneManager
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.os.StatFs
import android.os.SystemClock
import android.provider.AlarmClock
import android.provider.MediaStore
import android.provider.Settings
import android.util.DisplayMetrics
import android.view.WindowInsets
import android.view.WindowManager
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

// What Madad knows about the phone itself. It only reads: nothing here changes a setting.

/** What the server is told about the phone with each request. The state goes with it too, see [Outgoing.speak]. */
class DeviceContext(val info: DeviceInfo, val availableSettings: List<String>, val installedApps: List<InstalledApp>)

/** Which phone it is. Every brand arranges its settings differently. */
data class DeviceInfo(
    val manufacturer: String,
    val brand: String,
    val model: String,
    val sdkInt: Int,
    val androidVersion: String,
    val locale: String,
    /** The brand's own version of Android, as good as it can be guessed. See [skinOf]. */
    val osSkin: String,
    /** How they go back and home: "gestures" or "buttons". Null if the phone does not say. */
    val navigation: String? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("manufacturer", manufacturer)
        .put("brand", brand)
        .put("model", model)
        .put("sdkInt", sdkInt)
        .put("androidVersion", androidVersion)
        .put("locale", locale)
        .put("osSkin", osSkin)
        .put("navigation", navigation)

    companion object {
        fun ofThisPhone(navigation: String? = null) = DeviceInfo(
            manufacturer = Build.MANUFACTURER.orEmpty(),
            brand = Build.BRAND.orEmpty(),
            model = Build.MODEL.orEmpty(),
            sdkInt = Build.VERSION.SDK_INT,
            androidVersion = Build.VERSION.RELEASE.orEmpty(),
            locale = Locale.getDefault().toLanguageTag(),
            osSkin = skinOf(Build.MANUFACTURER.orEmpty(), Build.BRAND.orEmpty()),
            navigation = navigation,
        )

        /**
         * [mode] is Android's own setting: 0 is three buttons, 1 is two, and 2 is swiping. A brand may leave it out.
         * Then it depends on whether the bar at the bottom has anything to press, see [DeviceReader.navigation].
         */
        fun navigationOf(mode: Int?, hasButtonsAtBottom: Boolean?): String? = when (mode) {
            0, 1 -> "buttons"
            2 -> "gestures"
            else -> hasButtonsAtBottom?.let { if (it) "buttons" else "gestures" }
        }

        /** Redmi and Poco are made by Xiaomi, iQOO by Vivo, and Realme and OnePlus share Oppo's system. */
        fun skinOf(manufacturer: String, brand: String): String {
            val names = "$manufacturer $brand".lowercase()
            fun isOneOf(vararg makers: String) = makers.any { it in names }
            return when {
                isOneOf("samsung") -> "oneui"
                isOneOf("xiaomi", "redmi", "poco") -> "hyperos_or_miui"
                isOneOf("oppo", "realme", "oneplus") -> "coloros"
                isOneOf("vivo", "iqoo") -> "funtouch"
                isOneOf("nothing") -> "nothingos"
                else -> "aosp"
            }
        }
    }
}

/** How the phone is set right now. Null means that this phone does not say. */
data class DeviceState(
    val fontScale: Float = 1f,
    val densityScale: Float = 1f,
    val brightness: Int? = null,
    val autoBrightness: Boolean? = null,
    val screenTimeoutMs: Int? = null,
    /** silent, vibrate or normal. */
    val ringerMode: String = "normal",
    val ringVolume: Int? = null,
    val ringVolumeMax: Int? = null,
    val mediaVolume: Int? = null,
    val mediaVolumeMax: Int? = null,
    /** True while [mediaVolume] is not their own choice, because Madad turned it up to be heard. */
    val mediaRaisedByMadad: Boolean = false,
    val alarmVolume: Int? = null,
    val alarmVolumeMax: Int? = null,
    val dndOn: Boolean? = null,
    val airplaneMode: Boolean? = null,
    val wifiEnabled: Boolean? = null,
    val bluetoothEnabled: Boolean? = null,
    val batterySaver: Boolean? = null,
    val darkMode: Boolean = false,
    val freeStorageMb: Long? = null,
    val ringtoneTitle: String? = null,
) {
    /**
     * Changes only when somebody changed a setting. What moves by itself is left out: the free storage, the
     * brightness while the phone chooses it, and the volume while it is Madad's. With [inQuickSettings] the
     * brightness always counts, because the slider for it is right there.
     */
    fun stateDigest(inQuickSettings: Boolean = false): Int = copy(
        brightness = brightness.takeIf { inQuickSettings || autoBrightness != true },
        mediaVolume = mediaVolume.takeUnless { mediaRaisedByMadad },
        freeStorageMb = null,
    ).hashCode()

    /** What is null is left out. */
    fun toJson(): JSONObject = JSONObject()
        .put("fontScale", fontScale.toDouble())
        .put("densityScale", densityScale.toDouble())
        .put("brightness", brightness)
        .put("autoBrightness", autoBrightness)
        .put("screenTimeoutMs", screenTimeoutMs)
        .put("ringerMode", ringerMode)
        .put("ringVolume", ringVolume)
        .put("ringVolumeMax", ringVolumeMax)
        .put("mediaVolume", mediaVolume)
        .put("mediaVolumeMax", mediaVolumeMax)
        .put("mediaRaisedByMadad", mediaRaisedByMadad)
        .put("alarmVolume", alarmVolume)
        .put("alarmVolumeMax", alarmVolumeMax)
        .put("dndOn", dndOn)
        .put("airplaneMode", airplaneMode)
        .put("wifiEnabled", wifiEnabled)
        .put("bluetoothEnabled", bluetoothEnabled)
        .put("batterySaver", batterySaver)
        .put("darkMode", darkMode)
        .put("freeStorageMb", freeStorageMb)
        .put("ringtoneTitle", ringtoneTitle)
}

/** An app with an icon on the home screen or in the list of all apps. */
data class InstalledApp(val packageName: String, val label: String) {
    companion object {
        /** Each app once, without Madad itself and without banking and UPI apps. Those are never named to the server. */
        fun shareable(found: List<InstalledApp>, own: String): List<InstalledApp> {
            // An app can have two icons. If one of them is for money, then none of them counts.
            val hidden = found.filter { it.packageName == own || AppGuard.isMoneyApp(it.packageName, it.label) }.map { it.packageName }.toSet()
            return found.filter { it.packageName !in hidden }.distinctBy { it.packageName }.sortedBy { it.label.lowercase() }
        }
    }
}

/**
 * The only settings pages that Madad may open. The server names one by its [key], and never sends an action or
 * a link. Opening a page changes nothing on it.
 */
enum class SettingDestination(
    val key: String,
    /** The first one that this phone knows is used. Older and changed Androids do not know all of them. */
    private vararg val actions: String,
) {
    SETTINGS("settings", Settings.ACTION_SETTINGS),
    DISPLAY("display", Settings.ACTION_DISPLAY_SETTINGS),
    TEXT_SIZE("text_size", "android.settings.TEXT_READING_SETTINGS"), // The page with the slider for the text itself. New in Android 13.
    SOUND("sound", Settings.ACTION_SOUND_SETTINGS),
    WIFI("wifi", Settings.ACTION_WIFI_SETTINGS),
    BLUETOOTH("bluetooth", Settings.ACTION_BLUETOOTH_SETTINGS),
    ACCESSIBILITY("accessibility", Settings.ACTION_ACCESSIBILITY_SETTINGS),
    LANGUAGE("language", Settings.ACTION_LOCALE_SETTINGS),
    STORAGE("storage", Settings.ACTION_INTERNAL_STORAGE_SETTINGS),
    BATTERY("battery", Intent.ACTION_POWER_USAGE_SUMMARY, Settings.ACTION_BATTERY_SAVER_SETTINGS),
    BATTERY_SAVER("battery_saver", Settings.ACTION_BATTERY_SAVER_SETTINGS),
    APPS("apps", Settings.ACTION_APPLICATION_SETTINGS),
    NOTIFICATIONS("notifications", Settings.ACTION_ALL_APPS_NOTIFICATION_SETTINGS, Settings.ACTION_SETTINGS), // The first is new in Android 13.
    DATE_TIME("date_time", Settings.ACTION_DATE_SETTINGS),
    LOCATION("location", Settings.ACTION_LOCATION_SOURCE_SETTINGS),
    AIRPLANE("airplane", Settings.ACTION_AIRPLANE_MODE_SETTINGS),
    WIRELESS("wireless", Settings.ACTION_WIRELESS_SETTINGS),
    DATA_USAGE("data_usage", Settings.ACTION_DATA_USAGE_SETTINGS),
    NIGHT_DISPLAY("night_display", Settings.ACTION_NIGHT_DISPLAY_SETTINGS),
    VOLUME_PANEL("volume_panel", Settings.Panel.ACTION_VOLUME),
    INTERNET_PANEL("internet_panel", Settings.Panel.ACTION_INTERNET_CONNECTIVITY),
    WIFI_PANEL("wifi_panel", Settings.Panel.ACTION_WIFI),
    ALARMS("alarms", AlarmClock.ACTION_SHOW_ALARMS);

    /** What opens this page, or null if this phone does not have it. */
    fun intent(context: Context): Intent? = actions.asSequence().map(::Intent).firstOrNull { opener(context, it) != null }

    private fun opener(context: Context, intent: Intent): ActivityInfo? = runCatching {
        context.packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo
            // Some clock apps let only apps with a permission in, and Madad asks for none.
            ?.takeIf { it.exported && (it.permission == null || context.checkSelfPermission(it.permission) == PackageManager.PERMISSION_GRANTED) }
    }.getOrNull()

    companion object {
        /** Null for anything that is not in the list above. */
        fun fromKey(key: String): SettingDestination? = entries.firstOrNull { it.key == key }

        /** The keys of the pages that this phone has. */
        fun availableSettingsIntents(context: Context): List<String> = entries.filter { it.intent(context) != null }.map { it.key }

        /**
         * The apps that hold this phone's settings. Brands move some pages, such as the battery, into apps of
         * their own, so the phone is asked instead of keeping a list of all brands.
         */
        fun settingsApps(context: Context): Set<String> =
            // The panels can belong to the system's own screen parts, and the alarms to a clock app.
            (entries - setOf(VOLUME_PANEL, INTERNET_PANEL, WIFI_PANEL, ALARMS))
                .mapNotNull { page -> page.intent(context)?.let { page.opener(context, it) }?.packageName }
                .toSet() - setOf("android", "com.android.systemui")
    }
}

/**
 * Reads the phone's state, its settings pages and its apps, without asking for any permission. Each value is read
 * on its own, because a brand may refuse one of them, and that must not end a task.
 */
class DeviceReader(private val context: Context) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val resolver = context.contentResolver

    /** Reading a ringtone's name opens the file, so it is kept until they choose another one. */
    @Volatile
    private var ringtone: Pair<String, String?>? = null

    /** Scanning all installed apps and settings intents is slow, so keep it cached briefly across turns. */
    @Volatile
    private var cachedContext: Pair<Long, DeviceContext>? = null

    fun context(): DeviceContext {
        val now = SystemClock.elapsedRealtime()
        cachedContext?.takeIf { now - it.first < CONTEXT_CACHE_MS }?.let { return it.second }
        return DeviceContext(
            info = DeviceInfo.ofThisPhone(navigation()),
            availableSettings = SettingDestination.availableSettingsIntents(context),
            installedApps = installedApps(),
        ).also { cachedContext = now to it }
    }

    private fun navigation(): String? = DeviceInfo.navigationOf(
        mode = read { Settings.Secure.getInt(resolver, "navigation_mode") },
        hasButtonsAtBottom = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) null else read {
            val bars = context.getSystemService(WindowManager::class.java).maximumWindowMetrics.windowInsets
            val pressable = bars.getInsetsIgnoringVisibility(WindowInsets.Type.tappableElement())
            // On a phone that lies on its side, the buttons are left or right.
            maxOf(pressable.bottom, pressable.left, pressable.right) > 0
        },
    )

    fun state(mediaRaisedByMadad: Boolean): DeviceState {
        val setup = context.resources.configuration
        val screen = context.resources.displayMetrics
        return DeviceState(
            // The setting is a little ahead of the configuration. It is missing until somebody changes it.
            fontScale = read { Settings.System.getFloat(resolver, Settings.System.FONT_SCALE) }?.takeIf { it > 0 } ?: setup.fontScale,
            densityScale = screen.densityDpi.toFloat() / DisplayMetrics.DENSITY_DEVICE_STABLE,
            brightness = system(Settings.System.SCREEN_BRIGHTNESS),
            autoBrightness = system(Settings.System.SCREEN_BRIGHTNESS_MODE)?.let { it == Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC },
            screenTimeoutMs = system(Settings.System.SCREEN_OFF_TIMEOUT),
            ringerMode = when (read { audio.ringerMode }) {
                AudioManager.RINGER_MODE_SILENT -> "silent"
                AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
                else -> "normal"
            },
            ringVolume = read { audio.getStreamVolume(AudioManager.STREAM_RING) },
            ringVolumeMax = read { audio.getStreamMaxVolume(AudioManager.STREAM_RING) },
            mediaVolume = read { audio.getStreamVolume(AudioManager.STREAM_MUSIC) },
            mediaVolumeMax = read { audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC) },
            mediaRaisedByMadad = mediaRaisedByMadad,
            alarmVolume = read { audio.getStreamVolume(AudioManager.STREAM_ALARM) },
            alarmVolumeMax = read { audio.getStreamMaxVolume(AudioManager.STREAM_ALARM) },
            dndOn = read { context.getSystemService(NotificationManager::class.java).currentInterruptionFilter }
                ?.takeIf { it != NotificationManager.INTERRUPTION_FILTER_UNKNOWN }
                ?.let { it != NotificationManager.INTERRUPTION_FILTER_ALL },
            airplaneMode = global(Settings.Global.AIRPLANE_MODE_ON)?.let { it == 1 },
            // Asking the Wi-Fi and Bluetooth services instead would need permissions.
            wifiEnabled = global(Settings.Global.WIFI_ON)?.let { it != 0 },
            bluetoothEnabled = global(Settings.Global.BLUETOOTH_ON)?.let { it != 0 },
            batterySaver = read { context.getSystemService(PowerManager::class.java).isPowerSaveMode },
            darkMode = setup.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES,
            freeStorageMb = read { StatFs(Environment.getDataDirectory().path).availableBytes / (1024 * 1024) },
            ringtoneTitle = ringtoneTitle(),
        )
    }

    /** All apps, or [only] this one. */
    private fun installedApps(only: String? = null): List<InstalledApp> = read {
        val packages = context.packageManager
        val icons = packages.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(only), 0)
        // The icon can have another name than the app. ScreenReader goes by the app's, so neither may be for money.
        val found = icons.filterNot { icon ->
            val app = icon.activityInfo.applicationInfo
            AppGuard.isMoneyApp(app.packageName, read { app.loadLabel(packages).toString() }.orEmpty())
        }.mapNotNull { icon ->
            read { InstalledApp(icon.activityInfo.packageName, icon.loadLabel(packages).toString().trim()) }
        }
        InstalledApp.shareable(found, own = context.packageName)
    }.orEmpty()

    /** What starts [packageName], or null if Madad must not open it, or cannot. The same apps as in [installedApps]. */
    fun appToOpen(packageName: String): Intent? {
        if (packageName.isEmpty() || installedApps(only = packageName).isEmpty()) return null
        return read { context.packageManager.getLaunchIntentForPackage(packageName) }
    }

    /**
     * Asks a music app (Spotify, YouTube Music) to play or search for [query] directly, falling back to
     * opening the app normally if it does not expose MEDIA_PLAY_FROM_SEARCH.
     */
    fun playMediaIntent(packageName: String, query: String): Intent? {
        if (packageName.isEmpty() || installedApps(only = packageName).isEmpty()) return null
        if (query.isNotBlank()) {
            val play = Intent(MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH).apply {
                setPackage(packageName)
                putExtra(SearchManager.QUERY, query)
                putExtra(MediaStore.EXTRA_MEDIA_FOCUS, "vnd.android.cursor.item/*")
            }
            if (read { context.packageManager.resolveActivity(play, PackageManager.MATCH_DEFAULT_ONLY) } != null) {
                return play
            }
        }
        return appToOpen(packageName)
    }

    /**
     * Creates an explicit Clock alarm intent for [hour]:[minute] (24-hour clock) with optional repeating [days]
     * (Android Calendar constants 1=Sun..7=Sat) when a Clock app handles ACTION_SET_ALARM.
     */
    fun setAlarmIntent(hour: Int, minute: Int, days: List<Int> = emptyList(), message: String = ""): Intent? {
        if (hour !in 0..23 || minute !in 0..59) return null
        val validDays = days.filter { it in 1..7 }.distinct()
        val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
            putExtra(AlarmClock.EXTRA_HOUR, hour)
            putExtra(AlarmClock.EXTRA_MINUTES, minute)
            putExtra(AlarmClock.EXTRA_SKIP_UI, false)
            if (validDays.isNotEmpty()) putIntegerArrayListExtra(AlarmClock.EXTRA_DAYS, ArrayList(validDays))
            if (message.isNotBlank()) putExtra(AlarmClock.EXTRA_MESSAGE, message)
        }
        return intent.takeIf { read { context.packageManager.resolveActivity(it, PackageManager.MATCH_DEFAULT_ONLY) } != null }
    }

    private fun ringtoneTitle(): String? = read {
        val chosen = RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_RINGTONE) ?: return null
        val known = ringtone?.takeIf { it.first == chosen.toString() }
            ?: (chosen.toString() to RingtoneManager.getRingtone(context, chosen)?.getTitle(context)).also { ringtone = it }
        known.second
    }

    private fun system(name: String): Int? = read { Settings.System.getInt(resolver, name) }
    private fun global(name: String): Int? = read { Settings.Global.getInt(resolver, name) }
    private inline fun <T> read(value: () -> T): T? = runCatching(value).getOrNull()

    private companion object {
        const val CONTEXT_CACHE_MS = 60_000L
    }
}

/** Only what the server needs to open one of them, or to say its name. */
fun List<InstalledApp>.toJson() = JSONArray(map { JSONObject().put("app", it.packageName).put("name", it.label) })
