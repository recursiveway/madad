package com.madad.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SettingDestinationTest {
    @Test
    fun `knows the pages that may be opened`() {
        assertEquals(SettingDestination.DISPLAY, SettingDestination.fromKey("display"))
        assertEquals(SettingDestination.SOUND, SettingDestination.fromKey("sound"))
        assertEquals(SettingDestination.WIFI, SettingDestination.fromKey("wifi"))
        assertEquals(SettingDestination.VOLUME_PANEL, SettingDestination.fromKey("volume_panel"))
        for (page in SettingDestination.entries) assertEquals(page, SettingDestination.fromKey(page.key))
    }

    @Test
    fun `knows nothing else`() {
        for (key in listOf(
            "", " ", "Display", "display ", "factory_reset", "security", "tel:123", "https://example.com",
            "android.settings.FACTORY_RESET", "android.settings.DISPLAY_SETTINGS", "com.android.settings",
        )) assertNull(key, SettingDestination.fromKey(key))
    }

    @Test
    fun `guesses the brand's own Android`() {
        for ((maker, brand, skin) in listOf(
            Triple("samsung", "samsung", "oneui"),
            Triple("Xiaomi", "Redmi", "hyperos_or_miui"),
            Triple("Xiaomi", "POCO", "hyperos_or_miui"),
            Triple("OPPO", "OPPO", "coloros"),
            Triple("realme", "realme", "coloros"),
            Triple("vivo", "vivo", "funtouch"),
            Triple("vivo", "iQOO", "funtouch"),
            Triple("Nothing", "Nothing", "nothingos"),
            Triple("Google", "google", "aosp"),
        )) assertEquals(brand, skin, DeviceInfo.skinOf(maker, brand))
    }
}
