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
function soundOf(word: string): string {
  const sound = /[ऀ-ॿ]/.test(word) ? soundOfHindi(word) : soundOfEnglish(word);
  return sound.replace(/(?<=.)a(?=.)/g, "");
}

const wordsOf = (name: string) => [...new Set((name.match(/[\p{L}\p{M}]+/gu) ?? []).map(soundOf).filter(Boolean))];

/** Added to a name out of respect, love or habit, so it may be missing from the saved name. */
const ADDED = new Set(
  "जी दीदी भैया भाई बेटा बेटी साहब सर मैडम अंकल आंटी चाचा चाची मामा मामी मौसी बुआ डॉक्टर वाला वाली वाले को Dr Doctor Bhaiyya Uncle Aunty Auntie Sir Madam"
    .split(" ")
    .map(soundOf),
);

/** The saved people whom [said] can mean. More than one when it cannot be told which. */
export function whoFits(said: string, people: string[]): string[] {
  const spoken = wordsOf(said);
  const candidates = people
    .map((name) => {
      const saved = wordsOf(name);
      const shared = spoken.filter((word) => saved.includes(word));
      const missing = spoken.filter((word) => !saved.includes(word) && !ADDED.has(word));
      return { name, shared: shared.length, extra: saved.length - shared.length, fits: shared.length > 0 && !missing.length };
    })
    .filter(({ fits }) => fits);

  // "नेहा दीदी" is "Neha Didi" rather than "Neha", and "प्रिया" is "Priya" rather than "Priya Sharma".
  const most = Math.max(...candidates.map(({ shared }) => shared));
  const best = candidates.filter(({ shared }) => shared === most);
  const exact = best.filter(({ extra }) => extra === 0);
  return (exact.length ? exact : best).map(({ name }) => name);
}
