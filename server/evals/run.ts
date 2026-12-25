// Replays saved screens against the real models, to see whether a change to a prompt made the guidance
// better or worse. This uses Sarvam credit: one or two calls for each case.
//
//   bun run eval              all cases
//   bun run eval group 3      only the cases with "group" in the name, three times each
//
// Cases are in evals/screens, with made-up people. Your own recordings (see README.md) are in
// recordings/, which is not in git. Those are replayed too, once "checked" is true.
import { readdirSync, readFileSync } from "node:fs";
import { config } from "../src/config.ts";
import type { Case } from "../src/recordings.ts";
import { type Decision, decide } from "../src/steps.ts";

const AT_ONCE = 6;

const [filter = "", times = "1"] = process.argv.slice(2);
if (!config.sarvam.key) {
  console.error("SARVAM_API_KEY is missing. Copy .env.example to .env and add your key.");
  process.exit(1);
}

function load(folder: string): { name: string; test: Case }[] {
  let files: string[] = [];
  try {
    files = readdirSync(folder).filter((file) => file.endsWith(".json"));
  } catch {
    return []; // Nothing was recorded.
  }
  return files.sort().map((file) => {
    const test = JSON.parse(readFileSync(`${folder}/${file}`, "utf8")) as Case;
    if (test.picture) test.question.screen.screenshot = readFileSync(`${folder}/${test.picture}`).toString("base64");
    return { name: file.replace(".json", ""), test };
  });
}

/** What is wrong with the answer, or "" when it is right. */
function judge({ question, expect }: Case, got: Decision): string {
  const kinds = [expect.kind].flat();
  if (!kinds.includes(got.kind)) return `kind is ${got.kind}, not ${kinds.join(" or ")}`;
  if (expect.startsCall !== undefined && got.startsCall !== expect.startsCall) {
    return got.startsCall ? "starts a call" : "does not start the call";
  }
  if (expect.target !== undefined) {
    const label = question.screen.labels[got.target - 1];
    const fits = (wanted: string | number) =>
      typeof wanted === "number" ? got.target === wanted : Boolean(label?.text.startsWith(wanted));
    if (![expect.target].flat().some(fits)) return `points at ${got.target ? `"${label?.text}"` : "nothing"}, not ${JSON.stringify(expect.target)}`;
  }
  return "";
}

const here = import.meta.dir;
const all = [...load(`${here}/screens`), ...load(`${here}/../recordings`)].filter(({ test }) => test.checked);
const runs = all
  .filter(({ name, test }) => `${name} ${test.about}`.toLowerCase().includes(filter.toLowerCase()))
  .flatMap((one) => Array.from({ length: Number(times) }, () => one));

const results: { name: string; problem: string; say: string }[] = [];
const log = console.log;
console.log = () => {}; // The steps' own log would mix up the results of several cases.
const queue = [...runs];
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let run = queue.shift(); run; run = queue.shift()) {
      const { name, test } = run;
      const result = await decide(test.question, AbortSignal.timeout(60_000)).then(
        (got) => ({ name, problem: judge(test, got), say: got.say }),
        (error: Error) => ({ name, problem: `failed: ${error.message.slice(0, 200)}`, say: "" }),
      );
      results.push(result);
    }
  }),
);
console.log = log;

for (const { name, problem, say } of results.sort((a, b) => a.name.localeCompare(b.name))) {
  console.log(`${problem ? "✗" : "✓"} ${name}${problem ? `: ${problem}` : ""}${say ? `\n    ${say}` : ""}`);
}
const wrong = results.filter(({ problem }) => problem).length;
console.log(`\n${results.length - wrong} of ${results.length} right`);
process.exit(wrong ? 1 : 0);
