import { config } from "./config.ts";
import { listed } from "./earlier.ts";
import { type Named, whoFits, withoutDots } from "./names.ts";
import { isSettingTopic, matchInstalledApp, resolveSettingGuide, SETTING_TOPICS, type SettingTopic } from "./playbooks.ts";
import type { DeviceContext, Earlier } from "./protocol.ts";
import { askTwice, BadReply, chatJson } from "./sarvam.ts";
import { asksAboutMessage, asksWhatItMeans, wantsLinkOpened } from "./sms.ts";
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
  /** True if this is about a paper in their hand. Then a photo of it is needed, and no step on the screen. */
  aboutPaper: boolean;
  /** Which setting of the phone this is about, or "". */
  setting: SettingTopic | "";
  /** The page of the settings that the phone can open for it, or "". At most one of chatWith, openSetting and openApp is set. */
  openSetting: string;
  /** The package name of an app on the phone that they want, or "". */
  openApp: string;
  /** False for calls, papers, settings, links, and for the question what a message means. Those never become an errand. */
  mayBeErrand: boolean;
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
- "is_about_paper": true if they want to know what a real paper says, one that they hold or that came to their home, such as "यह कागज़ क्या कह रहा है", "चिट्ठी पढ़ दो", "पर्ची में क्या लिखा है" or "बिजली का बिल आया है, कितना है". A bill, a letter, a notice, a card, a form or a prescription is a paper, unless they say that it is on the phone. False for a message, an SMS, WhatsApp, a photo or anything else on the phone's screen. False too if they want to send or pay something, and not to know what it says.
- "setting": the setting of the phone that this is about. Always choose one when they want something of the phone switched on or off, or made bigger, smaller, louder, quieter, brighter or darker: "ब्लूटूथ बंद कर दो" is "bluetooth", "हॉटस्पॉट चालू करो" is "hotspot", "टॉर्च जला दो" is "torch", "काली स्क्रीन कर दो" is "dark_mode". Often they only tell you the trouble:
  - The phone does not ring, or too quietly: "ring_volume". It only shakes: "silent_or_vibrate". Another tune: "ringtone". Videos, songs or YouTube are too quiet or too loud: "media_volume".
  - The text is too small: "font_size". Everything on the screen is too small: "display_size". The screen is too dark or too bright: "brightness". It turns off too soon: "screen_timeout".
  - The battery empties quickly: "battery_saver". The phone is full: "storage". To be woken or reminded at a time: "alarms". Do not ring at night: "dnd". No internet: "wifi", or "mobile_data" if they say so. The phone in another language: "language". The clock is wrong: "date_time".
  - It is "none" for calling or messaging somebody, for a message or a paper, and for trouble in a call that is running, such as "कैमरा उल्टा हो गया" or "उनकी आवाज़ नहीं आ रही".
- "app_name": the app that they clearly want to open or use, in English as it is called on the phone, such as "YouTube", "Camera" or "Clock". It is "Gallery" if they want to look at their photos. It is "" if they mean no certain app, if something in an app went wrong, such as "कैमरा उल्टा हो गया", if they want to call or message a person, and if they ask about something that is on the screen already, such as "यह मैसेज क्या है".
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
      is_about_paper: { type: "boolean" },
      // With "" in place of "none", the model left it empty for some wishes that name the setting, such as "टॉर्च जला दो".
      setting: { type: "string", enum: [...SETTING_TOPICS, "none"] },
      app_name: { type: "string" },
      say: { type: "string" },
    },
    required: ["only_going_on", "goal", "call", "who", "is_group", "is_about_person", "is_about_paper", "setting", "app_name", "say"],
    additionalProperties: false,
  },
};

/**
 * "यह क्या लिखा है" is about the screen, but the model took it for a paper. So the camera opens only if they also said
 * one of these. They are written without the dots under letters.
 */
const PAPER_WORD = new RegExp(
  "(?<![\\p{L}\\p{M}])(?:" +
    "(?:कागज|कागद|चिट्ठि|चिट्ठी|चिट्टी|पर्च|लेटर|नोटिस|फॉर्म|फार्म|कार्ड|रसीद|दस्तावेज|डॉक्यूमेंट|पेपर|लिफाफ|रिपोर्ट|निमंत्रण|न्योत|प्रिस्क्रिप्शन)[\\p{L}\\p{M}]*|" +
    "बिल|बिलों|खत|पत्र|" +
    "(?:paper|letter|bill|notice|form|card|receipt|document|prescription|report|slip|envelope|invitation)s?" +
    ")(?![\\p{L}\\p{M}])",
  "iu",
);
const saysPaper = (text: string) => PAPER_WORD.test(withoutDots(text));

/** "कैमरा उल्टा हो गया" is said in a video call. The model took it for a wish to open the camera, which would leave the call. */
const FLIPPED = /उल्ट|उलट|पलट|घूम|घुम|सीधा|सीधी|\b(?:flip|revers|upside|switch|turn(?:ed)? around)/iu;

interface Reply {
  only_going_on: boolean;
  goal: string;
  call: "voice" | "video" | "none";
  who: string;
  is_group: boolean;
  is_about_person: boolean;
  is_about_paper: boolean;
  setting?: string;
  app_name?: string;
  say: string;
}

/**
 * What the phone can open by itself for this: one page of its settings, or one app. The model says only what they
 * want, and plain code finds it among what this phone has.
 */
function whatToOpen(setting: SettingTopic | "", appName: string, device: DeviceContext | undefined): { openSetting: string; openApp: string } {
  if (!device) return { openSetting: "", openApp: "" };
  if (!setting) return { openSetting: "", openApp: matchInstalledApp(appName, device.installedApps) };
  // While Do Not Disturb is on, the sliders for the ringing are grey. It is turned off in the quick settings, which are
  // there on every screen. The volume cannot tell whether that is the only cause: until then the phone reports 0.
  if (device.state?.dndOn && (setting === "ring_volume" || setting === "silent_or_vibrate")) return { openSetting: "", openApp: "" };
  const openSetting = resolveSettingGuide(setting, device)?.openSetting ?? "";
  // Some clock apps do not let others open their list of alarms, but the app itself can be opened.
  const openApp = setting === "alarms" && !openSetting ? matchInstalledApp("Clock", device.installedApps) : "";
  return { openSetting, openApp };
}

/** Added only when their words go on with an earlier request. See earlier.ts. */
const goesOnWith = (earlier: Earlier[]) => `Before this, they asked for these things, oldest first:
${listed(earlier)}

Their last words go on with these, mostly with the newest one. Use them only to fill in what the last words leave open, such as which setting, which app or whom. "थोड़ा और" after the brightness is "brightness" again, and "फिर से लगाओ" after a call is a call to the same person. What the last words do say always counts more.

`;

/**
 * Runs once after they speak. It needs only their words, so it is quick and does not wait for the screen.
 * [earlier] has the requests that these words go on with, or nothing.
 */
export async function understand(
  turns: Turn[], people: Named[], signal: AbortSignal, device?: DeviceContext, earlier: Earlier[] = [],
): Promise<Request> {
  const talk = turns.map((t) => `${t.who === "user" ? "Them" : "Helper"}: ${t.text}`).join("\n");
  const raw = await askTwice(async () => {
    const reply = (await chatJson({
      model: config.stepModel,
      system: SYSTEM,
      user: `${earlier.length ? goesOnWith(earlier) : ""}Conversation:\n${talk}`,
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
  const aboutPaper = raw.is_about_paper === true && !isCall && turns.some(({ who, text }) => who === "user" && saysPaper(text));
  // Calls, chats, papers and messages come first, and work as if there were no settings. "इस मैसेज में लिखा है स्टोरेज भर गया,
  // सच है?" is about the message: opening the storage would take it away, and with it the fraud check.
  const lastWords = turns.findLast(({ who }) => who === "user")?.text ?? "";
  const isOther = raw.call !== "none" || raw.is_about_person || aboutPaper || asksAboutMessage(lastWords);
  const setting = !isOther && isSettingTopic(raw.setting) ? raw.setting : "";
  const wanted = !isOther && typeof raw.app_name === "string" ? raw.app_name : "";
  const appName = /camera|कैमरा/i.test(wanted) && FLIPPED.test(lastWords) ? "" : wanted;
  const { openSetting, openApp } = isNew ? whatToOpen(setting, appName, device) : { openSetting: "", openApp: "" };
  const request: Request = {
    isNew,
    goal: raw.goal.trim(),
    callOnly: isCall && !raw.is_group ? who : "",
    chatWith: isNew ? saved : "",
    askWhich: isNew && different.length > 1 ? different : [],
    aboutPaper,
    setting,
    openSetting,
    openApp,
    mayBeErrand: raw.call === "none" && !aboutPaper && !setting && !asksWhatItMeans(lastWords) && !wantsLinkOpened(lastWords),
    // Calls are worded here, so that the name and the kind of call are always both in it.
    say: !isNew ? "" : isCall ? `${who} को ${raw.call === "video" ? "वीडियो" : "वॉइस"} कॉल करते हैं।` : raw.say.trim() || (openSetting || openApp ? "ठीक है, खोलते हैं।" : ""),
  };
  console.log(`  understood: ${request.isNew ? "" : "(same task) "}${request.goal}${request.chatWith ? " [open chat]" : ""}${request.aboutPaper ? " [paper]" : ""}${setting ? ` [${setting}]` : ""}${openSetting || openApp ? ` [open ${openSetting || openApp}]` : ""}${request.askWhich.length ? " [ask which]" : ""}`);
  return request;
}
