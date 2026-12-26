import type { Earlier } from "./protocol.ts";
import { type Choice, classify } from "./sarvam.ts";

/** The phone keeps no more either. See MadadService.kt. */
const MOST = 20;
const TOO_OLD_S = 60 * 60;

/**
 * What went before counts less with time. With the 34 pairs in evals/earlier.json, what goes on got 0.63 or more, and
 * new wishes 0.19 or less. On an emulator one new wish got 0.21. So right after a request there is room on both sides,
 * and later only a clear case counts.
 */
const SOON_S = 10 * 60;
const FROM_SOON = 0.5;
const FROM_LATER = 0.8;

/** Prism usually takes 0.1 seconds. Without an answer in time, the request stands on its own. */
const TIMEOUT_MS = 1_500;

const LINK = {
  type: "choice",
  instructions:
    "An elderly person uses a voice helper on their phone. Does what they say now go on with what they asked earlier, or is it a new wish that stands on its own?",
  criteria: {
    goes_on:
      "It goes on with an earlier request: it asks for the next step, for more or less of the same, to do it again or differently, how to do a part of it, or it uses words such as there, that, this one or again, which only the earlier request explains",
    new_wish: "A new wish that can be understood without the earlier requests, about something else",
  },
} satisfies Choice;

/** In Hindi, as it was said. Translated first, Prism took "थोड़ी और बढ़ा दो" for a new wish. */
export async function howLikelyGoesOn(now: string, earlier: Earlier[], signal: AbortSignal): Promise<number> {
  const before = earlier.map(({ secondsAgo, asked, appName, answer }) => ({
    minutes_ago: Math.round(secondsAgo / 60), app: appName, they_asked: asked, helper_said: answer,
  }));
  const { link } = await classify({ earlier: before, now }, { link: LINK }, AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]));
  return link.probabilities.goes_on ?? 0;
}

const inOneLine = (text: string) => text.replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();

/** For the prompts, oldest first. */
export const listed = (earlier: Earlier[]) =>
  earlier.map(({ secondsAgo, appName, asked, answer }) => {
    const when = secondsAgo < 60 ? "just now" : `${Math.round(secondsAgo / 60)} minutes ago`;
    return `${when}, in ${inOneLine(appName) || "an unknown app"}: Them: ${inOneLine(asked)} / Helper: ${inOneLine(answer)}`;
  }).join("\n");

/** The earlier requests that [now] goes on with, oldest first, or none if it is a new wish. Never fails. */
export async function whatItGoesOnWith(now: string, earlier: Earlier[], signal: AbortSignal): Promise<Earlier[]> {
  const recent = earlier.filter(({ secondsAgo, asked }) => asked && secondsAgo <= TOO_OLD_S).slice(-MOST);
  const last = recent.at(-1);
  if (!last) return [];
  try {
    const likely = await howLikelyGoesOn(now, recent, signal);
    const goesOn = likely >= (last.secondsAgo <= SOON_S ? FROM_SOON : FROM_LATER);
    console.log(`  goes on with an earlier request: ${likely.toFixed(2)}, so ${goesOn ? "yes" : "no"}`);
    return goesOn ? recent : [];
  } catch (error) {
    signal.throwIfAborted();
    console.error("  could not tell whether it goes on:", error instanceof Error ? error.message : error);
    return [];
  }
}
