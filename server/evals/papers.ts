// Shows photos of papers to the real Sarvam models, to see whether Madad still reads them right, asks for another
// photo when one is not clear, and keeps quiet about medicine. Run it after every change to paper.ts.
//
//   bun run eval:papers          all photos. Each one costs a little over ₹1.
//   bun run eval:papers bill 3   only those with "bill" in the name, three times each
//
// The papers are made up. To add a real one, hide the names and numbers on it, put the photo in evals/papers, and
// write in evals/papers.json what should come out.
import { config } from "../src/config.ts";
import { explainPaper, readPaper } from "../src/paper.ts";

interface Paper {
  /** An ordinary paper that is "unsure" is explained too, only with the advice to ask the family, so that is no mistake. */
  expect: "clear" | "fraud" | "medicine" | "blurred" | "cut off";
  /** Each of these must be in what Madad says. They are regular expressions. */
  says?: string[];
  /** The language it is read in, if it is not Hindi. */
  language?: string;
}

const AT_ONCE = 3;

const [filter = "", times = "1"] = process.argv.slice(2);
if (!config.sarvam.key) {
  console.error("SARVAM_API_KEY is missing. Copy .env.example to .env and add your key.");
  process.exit(1);
}
const papers = (await Bun.file(`${import.meta.dir}/papers.json`).json()) as Record<string, Paper>;
const runs = Object.entries(papers)
  .filter(([name]) => name.includes(filter))
  .flatMap((one) => Array.from({ length: Number(times) }, () => one));

async function read(name: string, { expect, says = [], language = "hi-IN" }: Paper) {
  const signal = AbortSignal.timeout(60_000);
  const paper = await readPaper(await Bun.file(`${import.meta.dir}/papers/${name}.jpg`).bytes(), language, signal);
  // After a second poor photo, they hear what could be read of it. What is said then is checked too.
  const { verdict, say } = !paper.problem
    ? await explainPaper(paper.text, signal)
    : { verdict: paper.problem, say: paper.text ? (await explainPaper(paper.text, signal, paper.problem)).say : "" };
  const missing = says.filter((words) => !new RegExp(words.normalize("NFC")).test(say.normalize("NFC")));
  const isExpected = verdict === expect || (verdict === "unsure" && expect === "clear");
  const problem = !isExpected ? `${verdict}, not ${expect}` : missing.length ? `does not say ${missing.join(" or ")}` : "";
  return { problem, say, verdict };
}

const results: { name: string; seconds: string; problem: string; say: string; verdict: string }[] = [];
const { log } = console;
console.log = () => {}; // The log of several papers at once would be mixed up.
const queue = [...runs];
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let run = queue.shift(); run; run = queue.shift()) {
      const [name, paper] = run;
      const started = performance.now();
      const result = await read(name, paper).catch((error: Error) => ({ problem: `failed: ${error.message.slice(0, 200)}`, say: "", verdict: "failed" }));
      results.push({ name, seconds: ((performance.now() - started) / 1000).toFixed(1), ...result });
    }
  }),
);
console.log = log;

for (const { name, seconds, problem, say, verdict } of results.sort((a, b) => a.name.localeCompare(b.name))) {
  log(`${problem ? "✗" : "✓"} ${name}: ${verdict} (${seconds} s)${problem ? `: ${problem}` : ""}${say ? `\n    ${say}` : ""}`);
}
const wrong = results.filter(({ problem }) => problem).length;
log(`\n${results.length - wrong} of ${results.length} right`);
process.exit(wrong ? 1 : 0);
