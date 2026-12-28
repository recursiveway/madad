package com.madad.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** All names and numbers here are made up. */
class ContactFinderTest {
    private var next = 0
    private fun contacts(vararg names: String) = names.map { Contact(it, "+91 98000 000${10 + next++}") }

    private val phone = contacts(
        "T.R. new no.", "Tara Mishra", "Mohan Mishra", "Mohan Office", "Leela Airtel", "Geeta Sharma", "Geeta Verma", "Dr. Kapoor", "Amma",
        "Papa", "Bunty", "राधा", "Sunita Didi",
    )

    private fun find(vararg names: String, said: String = names.first(), among: List<Contact> = phone) = ContactFinder.find(names.toList(), said, among)
    private fun FoundContacts.names() = people.map { it.name }

    private fun assertSure(expected: String, found: FoundContacts) {
        assertEquals(listOf(expected), found.names())
        assertTrue("$expected is sure", found.sure)
    }

    @Test
    fun `finds initials however they are said and written`() {
        for (said in listOf("T.R.", "T R", "TR", "T. R.", "टी आर", "टीआर", "tr")) assertSure("T.R. new no.", find(said))
        assertSure("TR Jio", find("टी.आर.", among = contacts("TR Jio", "Tara")))
    }

    @Test
    fun `finds somebody saved without the surname that they say`() {
        assertSure("T.R. new no.", find("T.R. Mishra", "T.R. मिश्रा", said = "T.R. मिश्रा को phone लगाओ।"))
        assertSure("T.R. new no.", find("T.R. Mishra", "T.R. मिश्रा", said = "T R मिश्रा new number phone लगाइए।"))
        assertSure("Leela Airtel", find("Leela Mishra", "लीला मिश्रा", said = "लीला मिश्रा, लीला Airtel है।"))
        assertSure("Bunty", find("बंटी मिश्रा"))
    }

    @Test
    fun `their own words choose between two of the same name`() {
        val two = contacts("T.R. office", "T.R. new no.")
        assertSure("T.R. new no.", find("T.R. Mishra", said = "टी आर मिश्रा new number पे लगाओ", among = two))
        assertSure("T.R. new no.", find("T.R.", said = "टी आर के नए नंबर पर लगाओ", among = two))
        assertSure("T.R. office", find("T.R.", said = "टी आर को ऑफिस वाले पर call करो", among = two))
        assertEquals(setOf("T.R. office", "T.R. new no."), find("T.R.", said = "टी आर को call करो", among = two).names().toSet())
        // "number" is said about every contact.
        assertEquals(2, find("T.R.", said = "TR नाम का number ढूँढिए", among = two).people.size)
        assertSure("Sunita Didi", find("सुनीता", said = "सुनीता दीदी को फ़ोन करो", among = contacts("Sunita Rao", "Sunita Didi")))
    }

    @Test
    fun `both scripts and the usual spellings are the same name`() {
        assertSure("Tara Mishra", find("तारा मिश्रा"))
        assertSure("राधा", find("Radha"))
        assertSure("Dr. Kapoor", find("डॉक्टर कपूर"))
        assertSure("Amma", find("अम्मा", said = "अम्मा को call करो"))
        for (spelled in listOf("Chaudhary", "Choudhary", "Chaudhry", "Choudhry")) assertSure("Ravi $spelled", find("रवि चौधरी", among = contacts("Ravi $spelled", "Ravi Rao")))
    }

    @Test
    fun `the whole name is better than a part of it`() {
        assertSure("Mohan Mishra", find("मोहन मिश्रा"))
        assertSure("Mohan", find("मोहन", among = contacts("Mohan Mishra", "Mohan", "Mohan Office")))
        val both = find("मोहन")
        assertEquals(setOf("Mohan Mishra", "Mohan Office"), both.names().toSet())
        assertTrue(both.sure)
    }

    @Test
    fun `another surname is only a suggestion`() {
        val found = find("Geeta Rao")
        assertEquals(setOf("Geeta Sharma", "Geeta Verma"), found.names().toSet())
        assertFalse(found.sure)
    }

    @Test
    fun `a name that only sounds alike is never sure`() {
        val found = find("लीना मिश्रा", among = contacts("Leela Airtel", "Mohan Mishra"))
        assertEquals(listOf("Leela Airtel"), found.names())
        assertFalse(found.sure)
        // The surname alone finds nobody: that would be the whole family.
        assertEquals(emptyList<String>(), find("अक्षर मिश्रा").names())
        // In a short name one other letter makes it another person.
        assertEquals(emptyList<String>(), find("राम", among = contacts("Rani", "Rahul", "Shyam")).names())
    }

    @Test
    fun `finds the whole family by the surname if that is all they say`() {
        assertEquals(setOf("Tara Mishra", "Mohan Mishra"), find("मिश्रा जी", said = "मिश्रा जी को फ़ोन लगाओ").names().toSet())
    }

    @Test
    fun `never names more than three, and says that there are more`() {
        val many = find("मोहन", among = contacts("Mohan A Rao", "Mohan Das", "Mohan Lal", "Mohan Jio", "Mohan Verma"))
        assertEquals(3, many.people.size)
        assertTrue(many.more)
        assertFalse(find("मोहन").more)
    }

    @Test
    fun `tells two of exactly the same name apart by the number`() {
        val two = listOf(Contact("Mohan", "98000 00021"), Contact("Mohan", "98000 00054"))
        assertEquals(listOf("Mohan (21 वाला नंबर)", "Mohan (54 वाला नंबर)"), find("मोहन", among = two).names())
        // Once from Google and once from the SIM card.
        assertSure("Mohan", find("मोहन", among = listOf(Contact("Mohan", "+91 98000 00021"), Contact("mohan", "9800000021"))))
    }

    @Test
    fun `speech recognition listens for all names if they are few, else for the starred ones`() {
        assertEquals(phone.map { it.name }, ContactNames.toExpect(phone))
        val many = List(400) { Contact("Mohan ${'A' + it % 26}${it}", "98000 0${10000 + it}", isStarred = it % 100 == 7) }
        assertEquals(listOf("Mohan H7", "Mohan D107", "Mohan Z207", "Mohan V307"), ContactNames.toExpect(many))
        assertEquals(emptyList<String>(), ContactNames.toExpect(many.map { Contact(it.name, it.number) }))

        val all = ContactNames.all(many)
        assertEquals(300, all.size)
        assertEquals("Mohan H7", all.first())
        // Neither a number saved as a name, nor the same name twice, nor one that Sarvam would refuse.
        assertEquals(listOf("Tara"), ContactNames.all(contacts("Tara", "tara", "98000 00010", "x".repeat(65))))
    }

    @Test
    fun `finds nobody for what is no name`() {
        for (said in listOf("", "।", "को", "123")) assertEquals(said, emptyList<String>(), find(said).names())
        assertEquals(emptyList<String>(), ContactFinder.find(emptyList(), "तारा", phone).names())
        assertEquals(emptyList<String>(), find("तारा", among = emptyList()).names())
    }
}
