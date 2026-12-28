package com.madad.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SwipeTest {
    private val width = 1080
    private val height = 2400

    private fun assertLine(expected: List<Float>, line: List<Float>?) =
        expected.zip(line!!).forEach { (wanted, got) -> assertEquals(wanted, got, 0.5f) }

    @Test
    fun `without a keyboard it goes over the middle half of the screen`() {
        assertLine(listOf(540f, 1800f, 540f, 600f), swipeLine("up", width, height, null))
        assertLine(listOf(540f, 600f, 540f, 1800f), swipeLine("down", width, height, null))
        assertLine(listOf(864f, 1200f, 216f, 1200f), swipeLine("left", width, height, null))
        assertLine(listOf(216f, 1200f, 864f, 1200f), swipeLine("right", width, height, null))
        assertLine(listOf(540f, 1872f, 540f, 432f), swipeLine("up", width, height, null, readScroll = true))
    }

    @Test
    fun `a slow one goes further, because the list does not roll on by itself`() {
        assertLine(listOf(540f, 1872f, 540f, 480f), swipeLine("up", width, height, null, isSlow = true))
        assertLine(listOf(540f, 480f, 540f, 1872f), swipeLine("down", width, height, null, isSlow = true))
        assertEquals(swipeLine("up", width, height, 1450), swipeLine("up", width, height, 1450, isSlow = true))
    }

    @Test
    fun `it never touches the keyboard`() {
        for (direction in listOf("up", "down", "left", "right")) {
            for (top in listOf(1300, 1450, 1600)) {
                val (_, y1, _, y2) = swipeLine(direction, width, height, top)!!
                assertTrue("$direction above $top", maxOf(y1, y2) < top - 100)
                if (direction in listOf("up", "down")) assertTrue(maxOf(y1, y2) - minOf(y1, y2) >= height * 0.2f)
            }
        }
    }

    @Test
    fun `with too little room above the keyboard there is no line`() {
        assertNull(swipeLine("up", width, height, 1000))
        assertNull(swipeLine("up", 2400, 1080, 400)) // Held sideways.
    }
}
