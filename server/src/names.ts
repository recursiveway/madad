// Finds which saved people a spoken name can mean. This is plain code and not a model's guess,
// because it decides whose chat opens. When in doubt it finds nobody, and the usual steps go on.

const CONSONANTS: Record<string, string> = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "n", च: "ch", छ: "ch", ज: "j", झ: "jh", ञ: "n",
  ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n", त: "t", थ: "th", द: "d", ध: "dh", न: "n",
  प: "p", फ: "f", ब: "b", भ: "bh", म: "m", य: "y", र: "r", ल: "l", ळ: "l", व: "v",
  श: "sh", ष: "sh", स: "s", ह: "h",
};
const VOWELS: Record<string, string> = {
  अ: "a", आ: "a", इ: "i", ई: "i", उ: "u", ऊ: "u", ऋ: "ri", ए: "e", ऐ: "e", ओ: "o", औ: "o", ऑ: "o", ऍ: "e",
  "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "ृ": "ri", "े": "e", "ै": "e", "ो": "o", "ौ": "o", "ॉ": "o", "ॅ": "e",
};
const HALANT = "्";

function soundOfHindi(word: string): string {
  const letters = [...word.normalize("NFD").replace(/[़ः‌‍]/g, "")];
  let sound = "";
  letters.forEach((letter, i) => {
    const next = letters[i + 1];
    if (letter in VOWELS) sound += VOWELS[letter];
    else if (letter === "ं" || letter === "ँ") sound += !next ? "" : "पफबभम".includes(next) ? "m" : "n";
    else if (letter in CONSONANTS) {
      sound += CONSONANTS[letter];
      // An unwritten "a" follows, except at the end of a word: राज is "raj", but कृष्ण is "krishna".
      const spoken = next ? !(next in VOWELS) && next !== HALANT : letters[i - 1] === HALANT;
      if (spoken) sound += "a";
    }
  });
  return sound;
}

function soundOfEnglish(word: string): string {
  return word
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^a-z]/g, "")
    .replace(/u(?=mm|nt)/g, "a") // "Mummy" is मम्मी, "Bunty" is बंटी.
    .replace(/er(?=[^aeiou])/g, "ar") // "Verma" is वर्मा.
    .replace(/aa+/g, "a")
    .replace(/ee+|ie$/g, "i")
    .replace(/oo+/g, "u")
    .replace(/ai|ae/g, "e")
    .replace(/au|ou/g, "o")
    .replace(/chh/g, "ch")
    .replace(/ph/g, "f")
    .replace(/ck|c(?!h)|q/g, "k")
    .replace(/x/g, "ksh")
    .replace(/w/g, "v")
    .replace(/z/g, "j")
    .replace(/(?<=[^aeiou])y$/, "i");
}

/** The same for "मीना" and "Meena", but not for "मीनाक्षी". An "a" inside a word is written too freely to compare. */
export function soundOf(word: string): string {
  const sound = /[ऀ-ॿ]/.test(word) ? soundOfHindi(word) : soundOfEnglish(word);
  return sound.replace(/(?<=.)a(?=.)/g, "");
}

/** A saved person, and the other words they use for that person, such as "पोता" or "छोटू". */
/** The words of [after] that were not heard before, such as "T R" if "अक्षर मिश्रा को call करो" now is "T.R. Mishra को call करो". */
export function newWords(before: string, after: string): string {
  const wordsOf = (text: string) => text.normalize("NFC").split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  const known = new Set(wordsOf(before).map(soundOf));
  return wordsOf(after).filter((word) => !known.has(soundOf(word))).join(" ");
}

export interface Named {
  name: string;
  alsoCalled?: string[];
}

const wordsOf = (name: string): string[] => name.match(/[\p{L}\p{M}]+/gu) ?? [];
const soundsOf = (name: string) => [...new Set(wordsOf(name).map(soundOf).filter(Boolean))];

/** Before को, से or का, a word that ends in आ is said with ए: बेटा is "बेटे को", and मुन्ना is "मुन्ने को". */
function spokenSounds(word: string): string[] {
  const sound = soundOf(word);
  return word.endsWith("े") ? [sound, sound.replace(/e$/, "a")] : [sound];
}

/** Added to a name out of respect, love or habit, so it may be missing from the saved name. */
const ADDED = new Set(
  "जी दीदी भैया भाई बेटा बेटी साहब सर मैडम अंकल आंटी चाचा चाची मामा मामी मौसी बुआ डॉक्टर वाला वाली वाले को मेरा मेरी अपना अपनी हमारा हमारी Dr Doctor Bhaiyya Uncle Aunty Auntie Sir Madam"
    .split(" ")
    .map(soundOf),
);

/** The names of the saved people whom [said] can mean. More than one when it cannot be told which. */
export function whoFits(said: string, people: Named[]): string[] {
  const spoken = wordsOf(said).map(spokenSounds).filter(([sound]) => sound);
  const candidates = people.flatMap((person) =>
    [person.name, ...(person.alsoCalled ?? [])].map((name) => {
      const saved = soundsOf(name);
      const isIn = (sounds: string[]) => sounds.some((sound) => saved.includes(sound));
      const shared = new Set(spoken.filter(isIn).map((sounds) => sounds.find((sound) => saved.includes(sound))!)).size;
      const missing = spoken.some((sounds) => !isIn(sounds) && !sounds.some((sound) => ADDED.has(sound)));
      return { person, shared, extra: saved.length - shared, fits: shared > 0 && !missing };
    }),
  ).filter(({ fits }) => fits);

  // "नेहा दीदी" is "Neha Didi" rather than "Neha", and "प्रिया" is "Priya" rather than "Priya Sharma".
  const most = Math.max(...candidates.map(({ shared }) => shared));
  const best = candidates.filter(({ shared }) => shared === most);
  const exact = best.filter(({ extra }) => extra === 0);
  // One person can fit by two of their names. Two people can also share one name, and stay two.
  return [...new Set((exact.length ? exact : best).map(({ person }) => person))].map(({ name }) => name);
}

/** Leaves out the dots under Hindi letters, as in "कागज़", because speech to text and print do not always have them. */
export const withoutDots = (text: string) => text.normalize("NFD").replaceAll("\u093c", "");
