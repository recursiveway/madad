// Asks the real models whether a request goes on with an earlier one, and what is meant then. It uses a little Sarvam credit,
// and takes about two minutes, because of Sarvam's rate limit.
//
//   bun run eval:earlier
import { readFileSync } from "node:fs";
import { howLikelyGoesOn, whatItGoesOnWith } from "../src/earlier.ts";
import { errandFor, planErrand } from "../src/errand.ts";
import type { DeviceContext, Earlier, Screen } from "../src/protocol.ts";
import { understand } from "../src/request.ts";

interface Case {
  goesOn: boolean;
  /** Minutes ago, the app, what they asked, and what Madad answered. */
  earlier: [number, string, string, string][];
  now: string;
  /** What should come out, where it matters. */
  setting?: string;
  call?: string;
  errand?: string;
  app?: string;
}

const APPS = ["WhatsApp", "Messages", "Rapido", "Maps", "YouTube", "Phone", "Settings", "Camera", "Clock"];
const packages: Record<string, string> = { WhatsApp: "com.whatsapp", Messages: "com.google.android.apps.messaging" };
const idOf = (name: string) => packages[name] ?? `com.example.${name.toLowerCase()}`;
const device: DeviceContext = {
  info: { manufacturer: "Nothing", brand: "Nothing", model: "A142", sdkInt: 36, androidVersion: "16", locale: "en-IN", osSkin: "nothing", navigation: "gestures" },
  availableSettings: ["display", "sound"],
  installedApps: APPS.map((name) => ({ app: idOf(name), name })),
};
const home: Screen = { app: "com.nothing.launcher", appName: "Launcher", title: "", labels: [] };
const people = ["Ashu", "Priya", "Neha", "Rohit"].map((name) => ({ name, alsoCalled: [] }));

const cases: Case[] = JSON.parse(readFileSync(new URL("earlier.json", import.meta.url), "utf8"));
const rows: object[] = Array(cases.length);
const print = console.log;
console.log = () => {};

async function run({ goesOn, earlier, now, ...want }: Case) {
  const signal = AbortSignal.timeout(30_000);
  const asked: Earlier[] = earlier.map(([minutes, appName, text, answer]) => ({ secondsAgo: minutes * 60, asked: text, appName, answer }));
  const turns = [{ who: "user" as const, text: now }];
  const [likely, before] = await Promise.all([howLikelyGoesOn(now, asked, signal), whatItGoesOnWith(now, asked, signal)]);
  const request = await understand(turns, people, signal, device, before);
  const plan = request.mayBeErrand ? await planErrand(turns, before, home, device, signal) : null;
  const errand = plan && errandFor(plan, now, home.app, device);
  const app = errand?.app ?? request.openApp;
  const isRight = before.length > 0 === goesOn &&
    (want.setting === undefined || request.setting === want.setting) && (want.call === undefined || request.callOnly === want.call) &&
    (want.errand === undefined || errand?.stage === want.errand) && (want.app === undefined || app === idOf(want.app));
  return {
    ok: isRight ? "yes" : "NO", now: now.slice(0, 30), likely: likely.toFixed(2), goal: request.goal.slice(0, 50), setting: request.setting, call: request.callOnly,
    errand: errand ? `${errand.stage} "${errand.words}" ${errand.appName}` : "", source: plan?.source.split(".").at(-1) ?? "",
  };
}

const queue = cases.map((one, i) => [one, i] as const);
/** Waits and tries again when Sarvam says that it was asked too often. */
async function patiently(one: Case, tries = 5): Promise<object> {
  try {
    return await run(one);
  } catch (error) {
    if (tries === 0 || !String(error).includes("429")) throw error;
    await Bun.sleep(15_000);
    return patiently(one, tries - 1);
  }
}

await Promise.all([1, 2].map(async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    rows[next[1]] = await patiently(next[0]).catch((error) => ({ ok: "NO", now: next![0].now.slice(0, 30), goal: String(error).slice(0, 80) }));
  }
}));
console.log = print;
console.table(rows);
