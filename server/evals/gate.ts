// Evaluates Sarvam Prism's action confirmation gate (gate.ts) on real cases from live testing.
//
//   bun run eval:gate
import { readFileSync } from "node:fs";
import { checkActionGate } from "../src/gate.ts";
import type { Label, Screen } from "../src/protocol.ts";

interface GateCase {
  name: string;
  expectAsk: boolean;
  goal: string;
  app: string;
  appName: string;
  title: string;
  button: string;
  more?: string;
  note: string;
  confirmSay: string;
  startsCall: boolean;
  approvedSummary: string;
  visible: string[];
}

const cases: GateCase[] = JSON.parse(readFileSync(new URL("gate.json", import.meta.url), "utf8"));
const print = console.log;
console.log = () => {};

const rows: object[] = [];
let passed = 0;

for (const one of cases) {
  const item: Label = { text: one.button, more: one.more, role: "button", box: [0, 800, 1000, 900], tappable: true };
  const labels: Label[] = [
    ...one.visible.filter((v) => v !== one.button).map((text, i): Label => ({
      text, role: "text", box: [0, 100 + i * 60, 1000, 150 + i * 60], tappable: false,
    })),
    item,
  ];
  const screen: Screen = { app: one.app, appName: one.appName, title: one.title, labels };
  const verdict = await checkActionGate(
    {
      goal: one.goal,
      screen,
      item,
      note: one.note,
      confirmSay: one.confirmSay,
      startsCall: one.startsCall,
      approvedSummary: one.approvedSummary,
    },
    AbortSignal.timeout(15_000),
  );
  const ok = verdict.ask === one.expectAsk;
  if (ok) passed++;
  const p = verdict.probabilities;
  rows.push({
    ok: ok ? "yes" : "NO",
    case: one.name.slice(0, 48),
    want: one.expectAsk ? "ask" : "skip",
    got: verdict.ask ? "ask" : "skip",
    reason: verdict.reason,
    commit: p ? (p.irreversible_commit ?? 0).toFixed(2) : "-",
    interm: p ? (p.intermediate_step ?? 0).toFixed(2) : "-",
    cont: p ? (p.already_confirmed_continuation ?? 0).toFixed(2) : "-",
    pref: p ? (p.user_preference_choice ?? 0).toFixed(2) : "-",
  });
}

console.log = print;
console.table(rows);
console.log(`\nPassed ${passed}/${cases.length}`);
if (passed < cases.length) process.exit(1);
