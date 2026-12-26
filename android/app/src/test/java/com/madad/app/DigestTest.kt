package com.madad.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DigestTest {
    private fun assertSame(one: String, other: String, keepNumbers: Boolean = true) =
        assertEquals(normalizeForDigest(one, keepNumbers), normalizeForDigest(other, keepNumbers))

    private fun assertDiffer(one: String, other: String, keepNumbers: Boolean = true) =
        assertNotEquals(normalizeForDigest(one, keepNumbers), normalizeForDigest(other, keepNumbers))

    private fun slider(current: Float, state: String = "", inSettings: Boolean = true) =
        digestOf("Brightness", emptyList(), state, ValueRange(0f, 2f, current), inSettings)

    @Test
    fun `a clock or a call timer is no change`() {
        for (keepNumbers in listOf(true, false)) {
            assertSame("01:23", "01:24", keepNumbers)
            assertSame("Ringing 1:02:03", "Ringing 1:02:04", keepNumbers)
            assertSame("12:45 PM", "12:46 PM", keepNumbers)
        }
        assertSame("9:59 am", "10:00 pm")
        assertSame("59:59", "1:00:00")
        assertSame("12:45\u202FPM", "1:05\u202FPM") // Newer Androids put a narrow space there.
    }

    @Test
    fun `numbers count in the settings`() {
        assertDiffer("30%", "80%")
        assertDiffer("30 seconds", "2 minutes")
        assertDiffer("30 seconds", "15 seconds")
    }

    @Test
    fun `numbers do not count elsewhere`() {
        assertSame("Resend in 29 s", "Resend in 28 s", keepNumbers = false)
        assertSame("4 new messages", "5 new messages", keepNumbers = false)
        assertDiffer("Calling", "Ringing", keepNumbers = false)
    }

    @Test
    fun `a moved slider counts in the settings, and not in a video`() {
        assertNotEquals(slider(1.0f), slider(1.3f))
        assertEquals(slider(1.0f), slider(1.01f)) // No finger is that steady.
        assertEquals(slider(1.0f, inSettings = false), slider(1.3f, inSettings = false))
        assertNotEquals(slider(1f, state = "50%"), slider(1f, state = "60%"))
        assertNotEquals(slider(1f, state = "On", inSettings = false), slider(1f, state = "Off", inSettings = false))
    }

    @Test
    fun `a changed setting counts`() {
        val before = DeviceState(fontScale = 1f, brightness = 100, autoBrightness = false, ringVolume = 3, mediaVolume = 5, dndOn = false, wifiEnabled = true)
        assertEquals(before.stateDigest(), before.copy().stateDigest())
        for (after in listOf(
            before.copy(fontScale = 1.3f), before.copy(brightness = 200), before.copy(ringVolume = 4), before.copy(mediaVolume = 6),
            before.copy(dndOn = true), before.copy(wifiEnabled = false), before.copy(wifiEnabled = null),
        )) assertNotEquals(after.toString(), before.stateDigest(), after.stateDigest())
    }

    @Test
    fun `the digest of a whole screen follows the settings and the scrolling`() {
        val before = Screen("com.whatsapp", "WhatsApp", "Ashu 01:23", 1080, 2400, emptyList(), deviceState = DeviceState())
        assertEquals(before.digest, before.copy(title = "Ashu 01:24").digest)
        assertEquals(before.digest, before.copy(deviceState = DeviceState(freeStorageMb = 5)).digest)
        for (after in listOf(
            before.copy(deviceState = DeviceState(fontScale = 1.3f)), before.copy(canScrollDown = true), before.copy(canScrollUp = true),
            before.copy(title = "Neha 01:23"),
        )) assertNotEquals(before.digest, after.digest)

        val settings = before.copy(app = "com.android.settings", title = "30 seconds", isSettings = true)
        assertNotEquals(settings.digest, settings.copy(title = "15 seconds").digest)
    }

    @Test
    fun `what moves by itself does not count`() {
        val before = DeviceState(brightness = 100, autoBrightness = true, mediaVolume = 8, mediaRaisedByMadad = true, freeStorageMb = 900)
        assertEquals(before.stateDigest(), before.copy(brightness = 140, freeStorageMb = 899).stateDigest())
        // In the quick settings they may be dragging the slider for it.
        assertNotEquals(before.stateDigest(inQuickSettings = true), before.copy(brightness = 140).stateDigest(inQuickSettings = true))
        // As soon as they change the volume themselves, it is theirs again.
        assertNotEquals(before.stateDigest(), before.copy(mediaVolume = 9, mediaRaisedByMadad = false).stateDigest())
    }

    @Test
    fun `the brightness counts in the quick settings, also while the phone chooses it`() {
        fun screen(app: String, brightness: Int) =
            Screen(app, "", "", 1080, 2400, emptyList(), deviceState = DeviceState(brightness = brightness, autoBrightness = true)).digest
        assertNotEquals(screen("com.android.systemui", 100), screen("com.android.systemui", 200))
        assertEquals(screen("com.whatsapp", 100), screen("com.whatsapp", 200))
    }

    @Test
    fun `tells a slider from a bar that only shows something`() {
        assertTrue(isDraggable("SeekBar", hasRange = false, canSet = false, canStep = false)) // Google's newer one.
        assertTrue(isDraggable("View", hasRange = true, canSet = true, canStep = false))
        assertTrue(isDraggable("BrightnessView", hasRange = true, canSet = false, canStep = true)) // A brand's own.
        assertFalse(isDraggable("ProgressBar", hasRange = true, canSet = false, canStep = false))
        assertFalse(isDraggable("View", hasRange = true, canSet = false, canStep = false))
        assertFalse(isDraggable("RatingBar", hasRange = true, canSet = false, canStep = true)) // Stars that others gave.
        assertFalse(isDraggable("RecyclerView", hasRange = false, canSet = false, canStep = true)) // A list.
    }

    @Test
    fun `the ring stays on a slider while it is dragged`() {
        assertTrue(isSameName("Brightness, 50%", "Brightness, 62%", role = "slider"))
        assertTrue(isSameName("", "62%", role = "slider")) // Some have no name at all.
        assertFalse(isSameName("Brightness", "Volume", role = "slider"))
        assertFalse(isSameName("Wi-Fi (off)", "Wi-Fi (on)", role = "switch")) // It was pressed, so the ring goes.
    }
}
