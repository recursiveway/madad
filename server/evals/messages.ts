// Shows made-up messages to the real Sarvam Prism, to see whether the fraud check still tells scams from
// ordinary messages. Run it after every change to scam.ts. This uses very little Sarvam credit.
//
//   bun run eval:messages        all messages
//   bun run eval:messages bank   only those with "bank" in them
//
// All of them take about a minute, because of Sarvam's rate limit.
import { config } from "../src/config.ts";
import { checkMessage, type Verdict } from "../src/scam.ts";

interface Message {
  sender: string;
  text: string;
  scam: boolean;
}

/** Prism allows 120 requests in a minute on the smallest plan. */
const ONE_EVERY_MS = 510;

const filter = process.argv[2] ?? "";
if (!config.sarvam.key) {
  console.error("SARVAM_API_KEY is missing. Copy .env.example to .env and add your key.");
  process.exit(1);
}
const all = (await Bun.file(`${import.meta.dir}/messages.json`).json()) as Message[];
const messages = all.filter(({ sender, text }) => `${sender} ${text}`.toLowerCase().includes(filter.toLowerCase()));

const results: { message: Message; verdict: Verdict }[] = [];
const { log, error } = console;
const failures: string[] = [];
console.log = () => {}; // The check's own log would mix up the results of several messages.
console.error = (_: string, reason: unknown) => void failures.push(String(reason).slice(0, 100));
await Promise.all(
  messages.map(async (message, i) => {
    await Bun.sleep(i * ONE_EVERY_MS);
    const { verdict } = await checkMessage(message.text, message.sender, AbortSignal.timeout(20_000));
    results.push({ message, verdict });
  }),
);
Object.assign(console, { log, error });

const count = (scam: boolean, verdict: Verdict) => results.filter((r) => r.message.scam === scam && r.verdict === verdict).length;
const show = (title: string, wrong: typeof results) => {
  if (wrong.length) log(`\n${title}\n${wrong.map(({ message }) => `  ${message.sender}: ${message.text}`).join("\n")}`);
};
const missed = results.filter(({ message, verdict }) => message.scam && verdict === "clear");
const falseAlarms = results.filter(({ message, verdict }) => !message.scam && verdict === "fraud");
const unsure = results.filter(({ verdict }) => verdict === "unsure");

log("            fraud  unsure  clear");
for (const scam of [true, false]) {
  const [f, u, c] = (["fraud", "unsure", "clear"] as const).map((verdict) => String(count(scam, verdict)));
  log(`${scam ? "scams   " : "ordinary"} ${f!.padStart(8)} ${u!.padStart(7)} ${c!.padStart(6)}`);
}
show("✗ Scams that got no warning at all:", missed);
show("✗ Ordinary messages called a fraud:", falseAlarms);
show("Explained, with the advice to ask the family:", unsure);
if (failures.length) log(`\n✗ ${failures.length} checks failed and count as unsure:\n  ${[...new Set(failures)].join("\n  ")}`);
process.exit(missed.length || falseAlarms.length || failures.length ? 1 : 0);
