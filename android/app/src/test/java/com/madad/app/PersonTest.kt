package com.madad.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PersonTest {
    @Test
    fun `reads other names as people type them`() {
        assertEquals(listOf("पोता", "छोटू"), Person("Ashu", "", " पोता, छोटू ,").otherNames)
        assertEquals(emptyList<String>(), Person("Ashu", "").otherNames)
    }

    @Test
    fun `knows a full number`() {
        for (number in listOf("98765 43210", "098765 43210", "+91 98765 43210", "0091 9876543210")) {
            assertTrue(number, Person("Ashu", number).canOpen)
        }
        for (number in listOf("", "12345", "987654321")) assertFalse(number, Person("Ashu", number).canOpen)
    }
}
