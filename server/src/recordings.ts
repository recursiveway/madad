import { mkdirSync, writeFileSync } from "node:fs";
import { config } from "./config.ts";
import type { Decision, Kind, Question } from "./steps.ts";

/** A screen with the right answer for it. `bun run eval` replays these. See evals/run.ts. */
export interface Case {
  about: string;
  question: Question;
  /** Where the picture is, next to the JSON file. */
  picture?: string;
  expect: {
    kind: Kind | Kind[];
    /** How the text of the right label starts. For an icon without a name, its number. Leave it out if it does not matter. */
    target?: string | number | (string | number)[];
    /** Set it to false where no call may start. */
    startsCall?: boolean;
  };
  /** Recordings start as false. Correct `expect`, then set it to true. */
  checked: boolean;
}

/**
 * With RECORD=1, keeps every screen and what the model answered in server/recordings, so that it can
 * become a test. These are real screens with real messages, so the folder is not in git.
 */
export function record({ screen, ...rest }: Question, { kind, target, startsCall }: Decision): void {
  if (!config.recordTo) return;
  const { screenshot, ...labels } = screen;
  const file = new Date().toISOString().replace(/[:.]/g, "-");
  const label = screen.labels[target - 1];
  const entry: Case = {
    about: "",
    question: { ...rest, screen: labels },
    ...(screenshot && { picture: `${file}.jpg` }),
    expect: { kind, ...(target && { target: label?.text || target }), startsCall },
    checked: false,
  };
  mkdirSync(config.recordTo, { recursive: true });
  if (screenshot) writeFileSync(`${config.recordTo}/${file}.jpg`, Buffer.from(screenshot, "base64"));
  writeFileSync(`${config.recordTo}/${file}.json`, `${JSON.stringify(entry, null, 2)}\n`);
}
