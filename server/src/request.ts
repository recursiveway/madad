import { config } from "./config.ts";
import { type Named, whoFits } from "./names.ts";
import { askTwice, BadReply, chatJson } from "./sarvam.ts";
import type { Turn } from "./steps.ts";

export interface Request {
  /** False when they only answered or commented, such as "आगे" or "नहीं मिला". Then the task goes on as it was. */
  isNew: boolean;
  /** What they want, in English, for choosing the steps. */
  goal: string;
  /** Whom to call, when it is one person and not a group. The name as they said it. */
  callOnly: string;
  /** One of the saved people whose WhatsApp chat this needs, or "". */
  chatWith: string;
  /** Saved people who fit equally well, so they must be asked which one they mean. Otherwise empty. */
  askWhich: string[];
  /** Says back what was understood, in Hindi. Empty when there is nothing new. */
  say: string;
}

const SYSTEM = `An elderly person in India pressed a help button on their phone and spoke. Work out what they want.

Reply with JSON:
- "only_going_on": true only if their last words carry no wish of their own, such as "आगे", "हाँ", "हो गया", "अब?" or "नहीं मिल रहा". False if they ask for something, or correct or change what they asked for, such as "नहीं, सिर्फ़ उसको" or "वीडियो वाला", or if they answer with a name.
- "goal": what they want now, in English, in one short sentence. Use the whole conversation. If it is a call, say whether it is a voice or a video call, and whether it is to one person or to a group. If they did not say video, it is a voice call.
- "call": "voice" or "video" if they want to call somebody, otherwise "none".
- "who": the name of the person or group to call or message, as they said it, otherwise "". A family word such as "पोते" or "छोटी बेटी" counts as a name. It is "" if they give neither, such as "इसको" or "इनको".
- "is_group": true only if they clearly want a whole group, such as "पूरी फ़ैमिली को" or "ग्रुप में".
- "is_about_person": true if the task is to call, message, or read the messages of "who". False for a group and for everything else.
- "say": one short Hindi sentence in Devanagari script, at most 8 words, that says back what you will now do together, such as "कैमरा सीधा करते हैं।" or "यह मैसेज समझते हैं।". No question, and no instructions.`;

const SCHEMA = {
  name: "request",
  schema: {
    type: "object",
    properties: {
      only_going_on: { type: "boolean" },
      goal: { type: "string" },
      call: { type: "string", enum: ["voice", "video", "none"] },
      who: { type: "string" },
      is_group: { type: "boolean" },
      is_about_person: { type: "boolean" },
      say: { type: "string" },
    },
    required: ["only_going_on", "goal", "call", "who", "is_group", "is_about_person", "say"],
    additionalProperties: false,
  },
};

interface Reply {
  only_going_on: boolean;
  goal: string;
  call: "voice" | "video" | "none";
  who: string;
  is_group: boolean;
  is_about_person: boolean;
  say: string;
}

/** Runs once after they speak. It needs only their words, so it is quick and does not wait for the screen. */
export async function understand(turns: Turn[], people: Named[], signal: AbortSignal): Promise<Request> {
  const talk = turns.map((t) => `${t.who === "user" ? "Them" : "Helper"}: ${t.text}`).join("\n");
  const raw = await askTwice(async () => {
    const reply = (await chatJson({
      model: config.stepModel,
      system: SYSTEM,
      user: `Conversation:\n${talk}`,
      schema: SCHEMA,
      maxTokens: 1000,
      signal,
    })) as unknown as Reply;
    // The models follow the schema nearly always, but not always.
    if ([reply.goal, reply.who, reply.say].some((text) => typeof text !== "string")) {
      throw new BadReply(`Not a request: ${JSON.stringify(reply)}`);
    }
    return reply;
  });

  // The first thing they say is always a request.
  const isNew = !raw.only_going_on || turns.length === 1;
  const fitting = raw.is_about_person && !raw.is_group ? whoFits(raw.who, people) : [];
  const saved = fitting.length === 1 ? fitting[0]! : "";
  // Two people saved under one name cannot be told apart by asking, so then nothing is opened or asked.
  const different = [...new Set(fitting)];
  const who = saved || raw.who.trim();
  const isCall = raw.call !== "none" && who !== "";
  const request: Request = {
    isNew,
    goal: raw.goal.trim(),
    callOnly: isCall && !raw.is_group ? who : "",
    chatWith: isNew ? saved : "",
    askWhich: isNew && different.length > 1 ? different : [],
    // Calls are worded here, so that the name and the kind of call are always both in it.
    say: !isNew ? "" : isCall ? `${who} को ${raw.call === "video" ? "वीडियो" : "वॉइस"} कॉल करते हैं।` : raw.say.trim(),
  };
  console.log(`  understood: ${request.isNew ? "" : "(same task) "}${request.goal}${request.chatWith ? " [open chat]" : ""}${request.askWhich.length ? " [ask which]" : ""}`);
  return request;
}
