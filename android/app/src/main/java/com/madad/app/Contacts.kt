package com.madad.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.util.Log
import java.text.Normalizer

// Finds whom they mean among the phone's own contacts. The server sends a name, and gets back at most three names. The
// other names go to it only so that speech recognition can listen for them. The numbers are not sent with them.

/** Whom [ContactFinder] found. [sure] is false if the names only sound alike, and [more] is true if even more people fit. */
class FoundContacts(val people: List<Person>, val sure: Boolean, val more: Boolean = false)

/** A name in the contacts, with the number to call. */
class Contact(val name: String, val number: String, val isStarred: Boolean = false) {
    /** Kept, because working out the sounds of hundreds of names takes a moment on a slow phone. */
    internal val words by lazy { ContactFinder.wordsOf(name) }
}

class ContactReader(private val context: Context) {
    val isAllowed: Boolean
        get() = context.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED

    @Volatile
    private var lastRead: List<Contact>? = null

    /** The contacts as they were when Madad last listened, which was only moments ago. */
    fun all(): List<Contact> = lastRead ?: read()

    /** Reads everything anew and gets it ready for the search. It is done while they speak, so that nobody waits for it. */
    fun read(): List<Contact> = load().onEach { it.words }.also { lastRead = it }

    /** Everybody with a number, each with the one to call: the one they chose for calls, else a mobile, else the first. */
    private fun load(): List<Contact> {
        if (!isAllowed) return emptyList()
        class Row(val name: String, val number: String, val starred: Boolean, val rank: Int)

        val columns = arrayOf(Phone.CONTACT_ID, Phone.DISPLAY_NAME_PRIMARY, Phone.NUMBER, Phone.STARRED, Phone.IS_SUPER_PRIMARY, Phone.TYPE)
        val byContact = LinkedHashMap<Long, MutableList<Row>>()
        runCatching {
            context.contentResolver.query(Phone.CONTENT_URI, columns, null, null, null)?.use {
                while (it.moveToNext()) {
                    val name = it.getString(1)?.trim().orEmpty()
                    val number = it.getString(2)?.trim().orEmpty()
                    if (name.isEmpty() || number.none(Char::isDigit)) continue
                    val rank = if (it.getInt(4) != 0) 0 else if (it.getInt(5) == Phone.TYPE_MOBILE) 1 else 2
                    byContact.getOrPut(it.getLong(0)) { mutableListOf() } += Row(name, number, it.getInt(3) != 0, rank)
                }
            }
        }.onFailure { Log.w(TAG, "The contacts could not be read", it) }
        return byContact.values.map { rows -> rows.minBy(Row::rank).run { Contact(name, number, starred) } }
    }
}

/** The names that speech recognition listens for, so that they are not mistaken for others. */
object ContactNames {
    private const val FEW = 20
    private const val MOST = 300
    private const val LONGEST = 64

    /** For every request: all names if they are few, else only the starred ones. A part of a long list would make others sound like them. */
    fun toExpect(contacts: List<Contact>): List<String> =
        cleaned(contacts).let { all -> if (all.size <= FEW) all else cleaned(contacts.filter { it.isStarred }).take(FEW) }

    /** To listen once more, after nobody was found. The starred ones come first. */
    fun all(contacts: List<Contact>): List<String> = cleaned(contacts.sortedBy { !it.isStarred }).take(MOST)

    private fun cleaned(contacts: List<Contact>) =
        contacts.map { it.name }.filter { name -> name.length <= LONGEST && name.any(Char::isLetter) }.distinctBy { it.lowercase() }
}

/** Plain code and not a model's guess, because it decides who is called. They are still asked before the call. */
object ContactFinder {
    const val MOST = 3

    private enum class Fit {
        /** Every word that they said is in the name. */
        FULL,

        /** The first name fits, and in place of the surname is nothing, or only words such as "new" or "Airtel". */
        FIRST_NAME,

        /** The first name fits, but the surname is another one. */
        OTHER_SURNAME,

        /** The first name only sounds alike. */
        SIMILAR,
    }

    private class Match(val contact: Contact, val fit: Fit, val hints: Int, val extra: Int)

    /** [names] is one name, in one or two scripts, and [said] are their own words, which can hold more than the name. */
    fun find(names: List<String>, said: String, contacts: List<Contact>): FoundContacts {
        val asked = names.map { nameWords(it) }.filter { it.isNotEmpty() }
        if (asked.isEmpty()) return FoundContacts(emptyList(), sure = false)
        val hints = wordsOf(said).filter { word -> word.sounds.none(COMMANDS::contains) && asked.none { name -> name.any(word::sameAs) } }

        val matches = contacts.mapNotNull { contact -> asked.mapNotNull { match(it, hints, contact) }.minByOrNull { it.fit } }
        val best = matches.minOfOrNull { it.fit } ?: return FoundContacts(emptyList(), sure = false)
        var fitting = matches.filter { it.fit == best }
        // "new number" in their words tells "T.R. new no." from "T.R. office".
        val mostHints = fitting.maxOf { it.hints }
        if (mostHints > 0) fitting = fitting.filter { it.hints == mostHints }
        // "प्रिया" is "Priya" rather than "Priya Sharma".
        if (fitting.any { it.extra == 0 }) fitting = fitting.filter { it.extra == 0 }

        val people = fitting.map { it.contact }
            // One person can be there twice, from Google and from the SIM card.
            .distinctBy { it.name.lowercase() to lastDigits(it.number, 10) }
            .sortedWith(compareBy({ !it.isStarred }, { it.name.length }, { it.name.lowercase() }))
        val shown = people.take(MOST)
        return FoundContacts(told(shown, people), sure = best <= Fit.FIRST_NAME, more = people.size > MOST)
    }

    /** Two people with one name are told apart by the end of their number. */
    private fun told(shown: List<Contact>, all: List<Contact>) = shown.map { one ->
        val isAlone = all.count { it.name.equals(one.name, ignoreCase = true) } == 1
        Person(if (isAlone) one.name else "${one.name} (${lastDigits(one.number, 2)} वाला नंबर)", one.number)
    }.distinctBy { it.name }

    private fun lastDigits(number: String, count: Int) = number.filter(Char::isDigit).takeLast(count)

    private fun match(asked: List<Word>, hints: List<Word>, contact: Contact): Match? {
        val saved = contact.words
        val rest = saved.filter { word -> asked.none(word::sameAs) }
        val isFirst = saved.any(asked.first()::sameAs)
        val fit = when {
            asked.all { word -> saved.any(word::sameAs) } -> Fit.FULL
            isFirst && rest.all(Word::isNote) -> Fit.FIRST_NAME
            isFirst -> Fit.OTHER_SURNAME
            saved.any(asked.first()::isLike) -> Fit.SIMILAR
            else -> return null
        }
        return Match(contact, fit, hints = hints.count { hint -> rest.any(hint::sameAs) }, extra = rest.size)
    }

    /** The words of the name itself. "दीदी" counts only if nothing else is left. */
    private fun nameWords(name: String): List<Word> {
        val all = wordsOf(name).filter { word -> word.sounds.none(COMMANDS::contains) }
        return all.filterNot { word -> word.sounds.any(ADDED::contains) }.ifEmpty { all }
    }

    /** A word can be said and written in more than one way, so it has more than one sound. */
    internal class Word(val sounds: Set<String>) {
        val isNote get() = sounds.any { it in NOTES || it in ADDED } || sounds.all { sound -> sound.all(Char::isDigit) }

        fun sameAs(other: Word) = sounds.any(other.sounds::contains)

        /** "लीला" and "लीना" are mixed up easily. In a very short word, one other letter makes it another name. */
        fun isLike(other: Word) = sounds.any { one ->
            other.sounds.any { two ->
                val (a, b) = plain(one) to plain(two)
                minOf(a.length, b.length) >= 4 && editsBetween(a, b) <= maxOf(a.length, b.length) / 4
            }
        }

        /** "Kh" and "k", or "v" and "w", are heard alike. */
        private fun plain(sound: String) = sound.replace(BREATH, "").replace("sh", "s").replace("f", "p")
    }

    internal fun wordsOf(text: String): List<Word> {
        val words = WORD.findAll(Normalizer.normalize(text, Normalizer.Form.NFC)).map { it.value }.toList()
        val found = mutableListOf<Word>()
        var i = 0
        while (i < words.size) {
            // "T.R.", "T R" and "टी आर" are one name.
            val letters = words.drop(i).map(::letterOf).takeWhile { it != null }
            if (letters.size >= 2) {
                found += Word(setOf(letters.joinToString("")))
                i += letters.size
            } else {
                found += Word(soundsOf(words[i]))
                i++
            }
        }
        return found
    }

    /** The letter that this word is, or null: "S", and "एस". */
    private fun letterOf(word: String): String? =
        if (word.length == 1 && word[0].lowercaseChar() in 'a'..'z') word.lowercase() else HINDI_LETTERS[Normalizer.normalize(word, Normalizer.Form.NFD).replace("\u093C", "")]

    private fun soundsOf(word: String): Set<String> = buildSet {
        val sound = NameSound.of(word)
        add(SAME[sound] ?: sound)
        // Before को or का, a word that ends in आ is said with ए: मुन्ना is "मुन्ने को".
        if (word.endsWith("े")) add(sound.dropLast(1) + "a")
        // "TR" without dots, and "टीआर" in one word.
        if (word.length in 2..3 && word.all { it in 'A'..'Z' || it in 'a'..'z' }) add(word.lowercase())
        spelled(Normalizer.normalize(word, Normalizer.Form.NFD).replace("\u093C", ""))?.let(::add)
        if (word.all(Char::isDigit)) add(word)
    }.filter { it.isNotEmpty() }.toSet()

    private fun spelled(word: String): String? {
        if (word.isEmpty()) return ""
        for ((name, letter) in HINDI_LETTERS) {
            if (word.startsWith(name)) spelled(word.removePrefix(name))?.let { return letter + it }
        }
        return null
    }

    private fun editsBetween(a: String, b: String): Int {
        var above = IntArray(b.length + 1) { it }
        for (i in a.indices) {
            val row = IntArray(b.length + 1)
            row[0] = i + 1
            for (j in b.indices) row[j + 1] = minOf(row[j] + 1, above[j + 1] + 1, above[j] + if (a[i] == b[j]) 0 else 1)
            above = row
        }
        return above[b.length]
    }

    private val BREATH = Regex("(?<=[bcdgjkpt])h")
    private val WORD = Regex("[\\p{L}\\p{M}]+|\\d+")
    private val HINDI_LETTERS = mapOf(
        "ए" to "a", "बी" to "b", "सी" to "c", "डी" to "d", "ई" to "e", "एफ" to "f", "जी" to "g", "एच" to "h", "आई" to "i",
        "जे" to "j", "के" to "k", "एल" to "l", "एम" to "m", "एन" to "n", "ओ" to "o", "पी" to "p", "क्यू" to "q", "आर" to "r",
        "एस" to "s", "टी" to "t", "यू" to "u", "वी" to "v", "डब्ल्यू" to "w", "एक्स" to "x", "वाई" to "y", "जेड" to "z",
    )

    private fun sounds(words: String) = words.split(" ").map(NameSound::of).toSet()

    /** English words that people save next to a name, and how they say them. */
    private val SAME = listOf(
        "new न्यू नया नई नए नये", "old ओल्ड पुराना पुरानी पुराने", "home होम घर", "office ऑफिस दफ्तर", "airtel एयरटेल", "jio जियो",
        "number no num नंबर नम्बर", "shop शॉप दुकान",
    ).flatMap { line -> line.split(" ").map(NameSound::of).let { all -> all.map { it to all.first() } } }.toMap()

    /** Words that say more about a contact, but are no name. */
    private val NOTES = sounds("new old home office airtel jio number shop vi idea vodafone bsnl sim mobile mob phone ph work personal whatsapp wa dual") +
        SAME.values

    /** Added to a name out of respect, love or habit, so it may be missing from the saved name. The server has the same list, in names.ts. */
    private val ADDED = sounds(
        "जी दीदी भैया भाई बेटा बेटी साहब सर मैडम अंकल आंटी चाचा चाची मामा मामी मौसी बुआ डॉक्टर वाला वाली वाले को मेरा मेरी अपना अपनी हमारा हमारी " +
            "Dr Doctor Bhaiyya Uncle Aunty Auntie Sir Madam",
    )

    /** What they say around a name. "number" tells nothing either, because they also say "का number ढूँढो". */
    private val COMMANDS = sounds(
        "को का की के से में है हैं नाम फोन फ़ोन phone call कॉल number नंबर नम्बर contact लगाओ लगाइए लगाना लगा लगानी करो करना करिए कर दो दीजिए ढूँढो ढूंढो ढूँढिए " +
            "ढूंढिए ढूँढ खोजो खोजिए search find निकालो बताओ दिखाओ मुझे हमें चाहिए पर पे normal एक और यह वो",
    )
}

/**
 * How a name sounds, the same for "मीना" and "Meena". An "a" inside a word is written too freely to compare.
 * The server has the same rules, in names.ts.
 */
object NameSound {
    private val CONSONANTS = mapOf(
        'क' to "k", 'ख' to "kh", 'ग' to "g", 'घ' to "gh", 'ङ' to "n", 'च' to "ch", 'छ' to "ch", 'ज' to "j", 'झ' to "jh", 'ञ' to "n",
        'ट' to "t", 'ठ' to "th", 'ड' to "d", 'ढ' to "dh", 'ण' to "n", 'त' to "t", 'थ' to "th", 'द' to "d", 'ध' to "dh", 'न' to "n",
        'प' to "p", 'फ' to "f", 'ब' to "b", 'भ' to "bh", 'म' to "m", 'य' to "y", 'र' to "r", 'ल' to "l", 'ळ' to "l", 'व' to "v",
        'श' to "sh", 'ष' to "sh", 'स' to "s", 'ह' to "h",
    )
    private val VOWELS = mapOf(
        'अ' to "a", 'आ' to "a", 'इ' to "i", 'ई' to "i", 'उ' to "u", 'ऊ' to "u", 'ऋ' to "ri", 'ए' to "e", 'ऐ' to "e", 'ओ' to "o", 'औ' to "o",
        'ऑ' to "o", 'ऍ' to "e", 'ा' to "a", 'ि' to "i", 'ी' to "i", 'ु' to "u", 'ू' to "u", 'ृ' to "ri", 'े' to "e", 'ै' to "e", 'ो' to "o",
        'ौ' to "o", 'ॉ' to "o", 'ॅ' to "e",
    )
    private const val HALANT = '्'
    private val UNHEARD = Regex("[\u093C\u0903\u200C\u200D]")
    private val INNER_A = Regex("(?<=.)a(?=.)")
    private val HINDI = Regex("[\u0900-\u097F]")

    fun of(word: String): String = (if (HINDI.containsMatchIn(word)) ofHindi(word) else ofEnglish(word)).replace(INNER_A, "")

    private fun ofHindi(word: String): String {
        val letters = Normalizer.normalize(word, Normalizer.Form.NFD).replace(UNHEARD, "")
        return buildString {
            letters.forEachIndexed { i, letter ->
                val next = letters.getOrNull(i + 1)
                when (letter) {
                    in VOWELS -> append(VOWELS[letter])
                    'ं', 'ँ' -> append(if (next == null) "" else if (next in "पफबभम") "m" else "n")
                    in CONSONANTS -> {
                        append(CONSONANTS[letter])
                        // An unwritten "a" follows, except at the end of a word: राज is "raj", but कृष्ण is "krishna".
                        val isSpoken = if (next != null) next !in VOWELS && next != HALANT else letters.getOrNull(i - 1) == HALANT
                        if (isSpoken) append('a')
                    }
                }
            }
        }
    }

    private fun ofEnglish(word: String): String =
        ENGLISH.fold(Normalizer.normalize(word, Normalizer.Form.NFD).lowercase().filter { it in 'a'..'z' }) { sound, (from, to) -> sound.replace(from, to) }

    private val ENGLISH = listOf(
        "u(?=mm|nt)" to "a", // "Mummy" is मम्मी, "Bunty" is बंटी.
        "er(?=[^aeiou])" to "ar", // "Verma" is वर्मा.
        "aa+" to "a",
        "ee+|ie$" to "i",
        "oo+" to "u",
        "ai|ae" to "e",
        "au|ou" to "o",
        "chh" to "ch",
        "ph" to "f",
        "ck|c(?!h)|q" to "k",
        "x" to "ksh",
        "w" to "v",
        "z" to "j",
        "(?<=[^aeiou])y$" to "i",
    ).map { (from, to) -> Regex(from) to to }
}
