import { config } from "./config.ts";
import { BadReply, type Choice, classify, isHindi, translateToEnglish } from "./sarvam.ts";

/** "fraud" gets a warning instead of an explanation. "unsure" is explained, with the advice to ask the family. */
export type Verdict = "fraud" | "clear" | "unsure";

export interface Check {
  verdict: Verdict;
  /** How a fraud tries to trick them. "other" unless Prism is sure. */
  trick: Trick;
}

/**
 * Measured with evals/messages.json: nearly all scams got 0.85 or more. Ordinary messages mostly got less than
 * 0.1, but a real bank alert in Hindi got up to 0.79. A false "fraud" hides a real message, while a scam that is
 * only "unsure" still gets the advice to ask the family. So the limit is just above the ordinary ones.
 */
const FRAUD_FROM = 0.8;
const CLEAR_BELOW = 0.1;
const SURE_OF_TRICK = 0.6;

/**
 * "Is this a scam?" with yes or no gave 0.95 to real bank messages. Choosing between a scam and the ordinary
 * kinds of message tells them apart.
 */
const KIND = {
  type: "choice",
  instructions: "An elderly person in India got this message on their phone. Which one describes it best?",
  criteria: {
    scam: "A scam: it tries to get money, an OTP, a PIN, card or bank details, or to make the reader open a link, install an app or contact a cheat",
    money:
      "A bank's information about money that came in or went out, a balance, a loan, a card or a deposit. It is still this when it says to call the bank's helpline at once or to visit the bank if the reader did not do it",
    code: "A one-time code, with a warning not to share it",
    notice:
      "A notice from a company or an office, such as a bill, a booking, a delivery, a reminder or an appointment, also when something is to be paid at the office, in the official app or on delivery, or when a bill has a last date and then a late fee or a fine",
    advertisement: "An ordinary advertisement of a shop or company",
    advice: "Advice on how to stay safe from fraud",
    personal: "An ordinary message from family, a friend or a neighbour, such as news, plans, a greeting or a forwarded joke",
    other: "Any other harmless message",
  },
} satisfies Choice;

const TRICK = {
  type: "choice",
  instructions: "Suppose that this message is a scam. How does it try to trick the reader?",
  criteria: {
    blocked: "It says that an account, a KYC, a SIM card, electricity, a pension or a service will be blocked or stopped",
    prize: "It promises a prize, a lottery win, a refund, reward points, a government benefit, a cheap loan or easy money",
    secret: "It asks them to tell or send an OTP, a PIN, a password or card details",
    threat: "It threatens them with the police, a court, an arrest or a fine",
    relative: "It pretends to be a relative or a friend, or to speak for one, who needs money",
    other: "In another way",
  },
} satisfies Choice;

export type Trick = keyof typeof TRICK.criteria;

/** Asks Sarvam Prism about one message. Never fails: without an answer in time, it is "unsure". */
export async function checkMessage(message: string, sender: string, signal: AbortSignal): Promise<Check> {
  const inTime = AbortSignal.any([signal, AbortSignal.timeout(config.checkTimeoutMs)]);
  try {
    // Prism took real Hindi bills and bank messages for scams. In English it does not.
    const text = isHindi(message) ? await translateToEnglish(message, inTime) : message;
    const { kind, trick } = await classify({ ...(sender && { sender }), message: text }, { kind: KIND, trick: TRICK }, inTime);

    const scam = kind.probabilities.scam;
    if (typeof scam !== "number") throw new BadReply("Prism gave no probability for a scam");
    const verdict = scam >= FRAUD_FROM ? "fraud" : scam < CLEAR_BELOW ? "clear" : "unsure";
    const isSure = (trick.probabilities[trick.choice] ?? 0) >= SURE_OF_TRICK;
    console.log(`  scam ${scam.toFixed(2)}, so ${verdict} (${kind.choice}, ${trick.choice})`);
    return { verdict, trick: isSure ? trick.choice : "other" };
  } catch (error) {
    signal.throwIfAborted();
    console.error("  fraud check failed:", error);
    return { verdict: "unsure", trick: "other" };
  }
}
