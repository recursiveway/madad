import type { Label, Screen } from "./protocol.ts";
import { type Choice, classify } from "./sarvam.ts";
import { isUnnamedRiskyIcon } from "./steps.ts";

/**
 * Buttons that are ALWAYS hard-gated behind a fresh single-use confirmation — never delegated to Prism:
 * payments/purchases, sending/posting/sharing messages, destructive actions (unsend/delete/block/logout/cancel),
 * and unnamed action icons right beside a bottom chat compose box.
 */
export const HARD_RISKY_BUTTON = new RegExp(
  "^(?:send|भेजें|भेजो|post|पोस्ट|share\\s+(?:now|post|to\\s+story|publicly)|forward|फ़ॉरवर्ड|comment|कमेंट|टिप्पणी|reply|जवाब|" +
    "buy|खरीदें|pay|भुगतान|checkout|place order|" +
    "unsend|अनसेंड|delete|मिटाएं|मिटाओ|remove(?!\\s+stops?\\b)|हटाएं|block|ब्लॉक|report|रिपोर्ट|uninstall|" +
    "log ?out|sign ?out|leave group|exit group|cancel (?:ride|order|booking))(?:\\b|\\s|$)|" +
    "\\bsend\\s+(?:message|now|photo|video|voice)|\\b(?:unsend|delete|remove)\\s+(?:for|chat|message|post)|" +
    "\\b(?:proceed|continue)\\s+to\\s+pay",
  "iu",
);

export function isHardRiskyButton(item: Label | undefined, screen: Screen): boolean {
  if (!item) return false;
  if (HARD_RISKY_BUTTON.test(item.text.trim())) return true;
  if (item.more && HARD_RISKY_BUTTON.test(item.more.trim())) return true;
  return isUnnamedRiskyIcon(item, screen);
}

/** Prism usually responds in ~100ms. On timeout/error we fail-safe and ask the user. */
const GATE_TIMEOUT_MS = 1_500;

/**
 * Only skip asking when Prism is strongly confident the tap is reversible or already confirmed,
 * and puts very low probability on both irreversible commit and user preference choice.
 * Calibrated on evals/gate.json: true skips score skip>=0.88, commit<=0.10, pref<=0.02;
 * true asks score commit>=0.36 or pref>=0.16.
 */
const SKIP_FROM = 0.8;
const MAX_COMMIT_PROB = 0.2;
const MAX_PREF_PROB = 0.1;

export type GateChoice =
  | "irreversible_commit"
  | "intermediate_step"
  | "already_confirmed_continuation"
  | "user_preference_choice";

const GATE = {
  type: "choice",
  instructions:
    "An autonomous Android assistant is about to tap a UI button to fulfill the user's voice request. Decide whether this specific tap needs user confirmation right now or can proceed automatically.",
  criteria: {
    irreversible_commit:
      "Tapping this button immediately executes a real-world external, financial, or hard-to-reverse action right now — such as placing/booking a ride or order, immediately dialing/starting a voice or video call, sending a message/reply, posting/liking/following/subscribing, paying, or deleting — and the user has NOT already confirmed these exact terms (same person, or same destination and same or lower fare)",
    intermediate_step:
      "Tapping this button is only a reversible navigation or preparation step inside a flow — such as confirming or updating a pickup pin on a map, opening an app's Share sheet (e.g. tapping 'Share' on a YouTube video or article before choosing an app or recipient), opening a contact's details or phone number chooser before dialing, selecting a vehicle category before booking, opening a chat or menu, or dismissing an info popup — and does NOT by itself place the booking, start the call, publish publicly, or send anything",
    already_confirmed_continuation:
      "Tapping this button finishes or continues the exact call or booking that the user ALREADY explicitly confirmed moments ago in this same task, with the same recipient or the same destination and same or lower fare, and introduces NO new choice like selecting between multiple SIM cards (for example, tapping Confirm Pickup or tapping Book again after adjusting pickup for an already-approved ride, or tapping the single Mobile number for an already-approved call)",
    user_preference_choice:
      "The screen presents multiple distinct user-preference options that only the user should pick between — such as choosing between two SIM cards (e.g. Airtel vs Jio), choosing between two different people or phone numbers, or accepting a higher fare or different destination than what was previously confirmed",
  },
} satisfies Choice;

export interface GateInput {
  goal: string;
  screen: Screen;
  item: Label | undefined;
  note: string;
  confirmSay: string;
  startsCall: boolean;
  approvedSummary: string;
}

export interface GateVerdict {
  ask: boolean;
  reason: GateChoice | "hard_risky" | "fallback_ask";
  probabilities?: Partial<Record<GateChoice, number>>;
}

const clean = (text: string) => text.replace(/\s+/g, " ").trim();

function visibleContextOf(screen: Screen): string {
  return screen.labels
    .map((l) => clean([l.text, l.more].filter(Boolean).join(" — ")))
    .filter(Boolean)
    .slice(0, 18)
    .join(" | ")
    .slice(0, 600);
}

/**
 * Uses Sarvam Prism (~110ms) to separate true final irreversible commits and real user choices
 * from reversible intermediate UI steps and continuations of an already-approved commit.
 * Hard-risky actions (payments, sending messages, deleting/unsending, unnamed chat send icons)
 * ALWAYS return ask=true deterministically without calling Prism.
 * Fails safe to ask=true on any error or timeout.
 */
export async function checkActionGate(input: GateInput, signal: AbortSignal): Promise<GateVerdict> {
  if (isHardRiskyButton(input.item, input.screen)) {
    return { ask: true, reason: "hard_risky" };
  }

  const state = {
    user_goal: clean(input.goal),
    app: clean(input.screen.appName || input.screen.app),
    screen_title: clean(input.screen.title),
    button_to_tap: clean(input.item?.text || "(unnamed button)"),
    button_details: clean(input.item?.more || ""),
    starts_call_flag: input.startsCall,
    assistant_note: clean(input.note),
    visible_screen_items: visibleContextOf(input.screen),
    already_confirmed_by_user: clean(input.approvedSummary) || "nothing confirmed yet",
  };

  try {
    const { gate } = await classify(state, { gate: GATE }, AbortSignal.any([signal, AbortSignal.timeout(GATE_TIMEOUT_MS)]));
    const probs = gate.probabilities as Partial<Record<GateChoice, number>>;
    const skipProb = (probs.intermediate_step ?? 0) + (probs.already_confirmed_continuation ?? 0);
    const commitProb = probs.irreversible_commit ?? 0;
    const prefProb = probs.user_preference_choice ?? 0;
    const canProceed = skipProb >= SKIP_FROM && commitProb < MAX_COMMIT_PROB && prefProb < MAX_PREF_PROB;
    const choice = gate.choice as GateChoice;
    console.log(
      `  gate (${choice}): skip=${skipProb.toFixed(2)}, commit=${commitProb.toFixed(2)}, pref=${prefProb.toFixed(2)} -> ${canProceed ? "proceed" : "ask"}`,
    );
    return { ask: !canProceed, reason: choice, probabilities: probs };
  } catch (error) {
    signal.throwIfAborted();
    console.error("  action gate failed, asking user:", error instanceof Error ? error.message : error);
    return { ask: true, reason: "fallback_ask" };
  }
}
