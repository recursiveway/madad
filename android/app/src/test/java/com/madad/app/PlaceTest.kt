package com.madad.app

import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaceTest {
    private val area = IntRect(0, 100, 1000, 2000)
    private val button = IntRect(800, 900, 1000, 1100)

    private fun spot(vararg taken: IntRect, bothSides: Boolean = true) =
        clearSpot(button, area, taken.toList(), gap = 20, bothSides = bothSides)

    private fun rect(spot: IntOffset) = IntRect(spot.x, spot.y, spot.x + button.width, spot.y + button.height)

    @Test
    fun `stays when nothing is in the way`() = assertEquals(button.topLeft, spot(IntRect(0, 200, 300, 400)))

    @Test
    fun `moves just above or below what it would cover`() {
        assertEquals(IntOffset(800, 740), spot(IntRect(850, 960, 950, 1060)))
        val low = IntRect(0, 1050, 1000, 1150) // Going up is nearer.
        assertEquals(IntOffset(800, 830), spot(low))
        val high = IntRect(0, 850, 1000, 950) // Going down is nearer.
        assertEquals(IntOffset(800, 970), spot(high))
    }

    @Test
    fun `goes to the other side when its own side is full`() {
        val wall = IntRect(700, 100, 1000, 2000)
        assertEquals(IntOffset(0, 900), spot(wall))
    }

    @Test
    fun `keeps clear of everything at once`() {
        val target = IntRect(800, 1000, 1000, 1100)
        val card = IntRect(0, 1300, 1000, 2000)
        val free = rect(spot(target, card))
        assertFalse(free.overlaps(target) || free.overlaps(card))
    }

    @Test
    fun `the first matters most when there is no room for all`() {
        val target = IntRect(0, 900, 1000, 1200)
        val rest = listOf(IntRect(0, 100, 1000, 899), IntRect(0, 1201, 1000, 2000))
        assertFalse(rect(spot(target, *rest.toTypedArray())).overlaps(target))
    }

    @Test
    fun `a box and its words are one thing, and the box right above it is not`() {
        val drop = IntRect(60, 420, 1020, 540)
        assertTrue(isSameBox(drop, IntRect(140, 450, 500, 510))) // The words in it.
        assertTrue(isSameBox(IntRect(0, 400, 1080, 560), drop)) // The row around it.
        assertFalse(isSameBox(drop, IntRect(60, 290, 1020, 410))) // Where they are, only 10 pixels above.
        assertFalse(isSameBox(drop, IntRect(60, 310, 1020, 430))) // The edges may overlap a little.
        assertFalse(isSameBox(drop, IntRect.Zero))
    }
}
