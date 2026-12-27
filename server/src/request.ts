import { config } from "./config.ts";
import { listed } from "./earlier.ts";
import { isMessaging, opensMessagesDirectly } from "./errand.ts";
import { type Named, whoFits, withoutDots } from "./names.ts";
import { isSettingTopic, matchInstalledApp, resolveSettingGuide, SETTING_TOPICS, type SettingTopic } from "./playbooks.ts";
import type { DeviceContext, Earlier, Screen } from "./protocol.ts";
import { askTwice, BadReply, chatJson } from "./sarvam.ts";
import { asksAboutMessage, asksWhatItMeans, wantsLinkOpened } from "./sms.ts";
import type { Turn } from "./steps.ts";

/** Explicit words for an address or copy/paste errand, so we still plan one even if the model missed it. */
const ERRAND_HINT = /पता(?!\s+(?:नहीं|नही|चल|कर|लग))|पते|एड्रेस|अड्रेस|लोकेशन|कॉपी|कापी|पेस्ट|चिपका|\b(?:address|location|copy|paste)/iu;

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
  /** The package name of the app this task targets (even if it is already open), or "". */
  targetApp: string;
  /** Display name of targetApp on the phone, or "". */
  targetAppName: string;
  /** What to search or play inside the app, if stated (e.g. "Shubham", "Kesariya"). */
  searchQuery: string;
  /** Exact message/reply/comment text dictated by the user to send, preserved verbatim, or "". */
  messageText: string;
  /** True when they want to play a song, artist, album or playlist on a music app. */
  playMedia: boolean;
  /** True only when they want an on-screen message/SMS explained or checked for fraud (not sent/unsent/opened). */
  asksMessageMeaning: boolean;
  /** True when the words/info must be fetched from a different app (e.g. WhatsApp address -> Rapido). */
  needsOtherApp: boolean;
  /** False for calls, papers, settings, links, message explanations, and opening messages directly. */
  mayBeErrand: boolean;
  /** Says back what was understood, in Hindi. Empty when there is nothing new. */
  say: string;
  /** Short Hindi permission question before acting autonomously, ending with "?". */
  confirmSay: string;
}

const SYSTEM = `A person in India pressed a voice assistant button on their phone and spoke. Work out what they want to do on their phone.

Reply with JSON:
- "only_going_on": true only if their last words carry no wish of their own, such as "आगे", "हाँ", "हो गया", "अब?" or "नहीं मिल रहा". False if they ask for something, or correct or change what they asked for, such as "नहीं, सिर्फ़ उसको" or "वीडियो वाला", or if they answer with a name.
- "goal": what they want now, in English, in one short sentence, including the app and person/song/item if known. Use the whole conversation and the currently open app if they refer to it ("इसपे", "इसमें", "यहाँ"). If it is a call, say whether it is a voice or a video call, and whether it is to one person or to a group. If they did not say video, it is a voice call.
- "call": "voice" or "video" if they want to call somebody, otherwise "none".
- "who": the name of the person or group to call, message, or view messages from, as they said it, otherwise "". A family word such as "पोते" or "छोटी बेटी" counts as a name. It is "" if they give neither, such as "इसको" or "इनको".
- "is_group": true only if they clearly want a whole group, such as "पूरी फ़ैमिली को" or "ग्रुप में".
- "is_about_person": true if the task is to call, message, or open/read the messages of "who". False for a group and for everything else.
- "is_about_paper": true if they want to know what a real paper says, one that they hold or that came to their home, such as "यह कागज़ क्या कह रहा है", "चिट्ठी पढ़ दो", "पर्ची में क्या लिखा है" or "बिजली का बिल आया है, कितना है". A bill, a letter, a notice, a card, a form or a prescription is a paper, unless they say that it is on the phone. False for a message, an SMS, WhatsApp, Instagram, a photo or anything else on the phone's screen. False too if they want to send or pay something, and not to know what it says.
- "setting": the setting of the phone that this is about. Always choose one when they want something of the phone switched on or off, or made bigger, smaller, louder, quieter, brighter or darker: "ब्लूटूथ बंद कर दो" is "bluetooth", "हॉटस्पॉट चालू करो" is "hotspot", "टॉर्च जला दो" is "torch", "काली स्क्रीन कर दो" is "dark_mode". Often they only tell you the trouble:
  - The phone does not ring, or too quietly: "ring_volume". It only shakes: "silent_or_vibrate". Another tune: "ringtone". Videos, songs or YouTube are too quiet or too loud: "media_volume".
  - The text is too small: "font_size". Everything on the screen is too small: "display_size". The screen is too dark or too bright: "brightness". It turns off too soon: "screen_timeout".
  - The battery empties quickly: "battery_saver". The phone is full: "storage". To be woken or reminded at a time: "alarms". Do not ring at night: "dnd". No internet: "wifi", or "mobile_data" if they say so. The phone in another language: "language". The clock is wrong: "date_time".
  - It is "none" for calling or messaging somebody, for using an app such as Spotify, YouTube Music, Instagram or WhatsApp, for a message or a paper, and for trouble in a call that is running, such as "कैमरा उल्टा हो गया" or "उनकी आवाज़ नहीं आ रही".
- "app_name": the app that they want to open or use, in English as it is called on the phone, such as "Instagram", "WhatsApp", "Spotify", "YouTube Music", "YouTube", "Camera" or "Clock". It is "Gallery" if they want to look at their photos.
  - If they refer to the currently open app ("इसपे", "इसमें", "यहाँ"), set "app_name" to that open app's name.
  - ALWAYS set "app_name" when they name an app together with a person (for example, "Instagram पे शुभम के मैसेज खोलो" -> "Instagram", "WhatsApp पे शुभम को मैसेज भेजो" -> "WhatsApp").
  - Leave it "" if they mean no certain app, if something went wrong in a call (such as "कैमरा उल्टा हो गया"), or if they ask what a message on screen means ("यह मैसेज क्या है").
- "search_query": the song, artist, playlist, person, place, or item to search for or play inside the app, if they said it (such as "Kesariya", "Arijit Singh", "Shubham", "Lal Qila"). Write names in English letters if commonly searched that way (e.g. "Shubham", "Kesariya"). Otherwise "".
- "message_text": ONLY when they want to send, write, reply, or comment with specific words to someone — write the EXACT message text they dictated, preserving their original words and English phrases verbatim (for example, "आप बहुत अच्छा काम कर रहे हो। Keep it up." or "All the best"), without wrapper words like "उन्हें बोलो कि" or "send a message saying". ALWAYS "" for unsending, deleting, opening, searching, or reading messages.
- "is_asking_message_meaning": true ONLY if they want you to explain, read out, or check whether a message/SMS on screen is real or a scam (such as "यह मैसेज क्या कह रहा है", "क्या यह मैसेज सच है", "इस मैसेज में लिखा है स्टोरेज भर गया, सच है?"). ALWAYS false if they want to send, unsend, delete, open, reply to, forward, or copy a message (such as "क्या आप इन्हें message भेज सकते हो?", "इस message को unsend कर दो", "शुभम के messages खोलो").
- "play_media": true only if they want to play music, a song, artist, album, or playlist (for example on Spotify or YouTube Music). Otherwise false.
- "needs_other_app": true ONLY if they need words (such as an address) taken from a message in ONE app to enter into a DIFFERENT app (such as "जो address आया है वहाँ Rapido करो"). ALWAYS false if they simply want to open, read, search, or reply to someone's messages in an app (such as "Instagram पे शुभम के मैसेज खोलो" or "WhatsApp पे नेहा के मैसेज दिखाओ").
- "say": one short Hindi sentence in Devanagari script, at most 8 words, that says back what you will now do together, such as "इंस्टाग्राम में शुभम के मैसेज खोलते हैं।" or "यह मैसेज समझते हैं।". No question, and no instructions.
- "confirm_say": one short polite Hindi question in Devanagari script, at most 14 words, asking permission before doing this for them, ending with "?", such as "मैं Instagram खोलकर शुभम के मैसेज खोल दूँ?" or "मैं Spotify पर Kesariya चला दूँ?". Empty "" if only_going_on is true, or if they only ask what a message or paper means.`;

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
      search_query: { type: "string" },
      message_text: { type: "string" },
      is_asking_message_meaning: { type: "boolean" },
      play_media: { type: "boolean" },
      needs_other_app: { type: "boolean" },
      say: { type: "string" },
      confirm_say: { type: "string" },
    },
    required: [
      "only_going_on", "goal", "call", "who", "is_group", "is_about_person", "is_about_paper",
      "setting", "app_name", "search_query", "message_text", "is_asking_message_meaning",
      "play_media", "needs_other_app", "say", "confirm_say",
    ],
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
  search_query?: string;
  message_text?: string;
  is_asking_message_meaning?: boolean;
  play_media?: boolean;
  needs_other_app?: boolean;
  say: string;
  confirm_say?: string;
}

const isWhatsApp = (pkg: string) => /whatsapp/i.test(pkg);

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
 * Runs once after they speak. It knows the currently open app name so references like "इसपे" / "इसमें" resolve cleanly.
 * [earlier] has the requests that these words go on with, or nothing.
 */
export async function understand(
  turns: Turn[], people: Named[], signal: AbortSignal, device?: DeviceContext, earlier: Earlier[] = [], screen?: Screen,
): Promise<Request> {
  const talk = turns.map((t) => `${t.who === "user" ? "Them" : "Helper"}: ${t.text}`).join("\n");
  const openNow = screen?.appName ? `\nThe app open on the screen right now: ${screen.appName.replace(/[<>]/g, " ").trim()}` : "";
  const raw = await askTwice(async () => {
    const reply = (await chatJson({
      model: config.stepModel,
      system: SYSTEM,
      user: `${earlier.length ? goesOnWith(earlier) : ""}Conversation:\n${talk}${openNow}`,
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
  const lastWords = turns.findLast(({ who }) => who === "user")?.text ?? "";
  const rawAppName = typeof raw.app_name === "string" ? raw.app_name.trim() : "";
  const appName = /camera|कैमरा/i.test(rawAppName) && FLIPPED.test(lastWords) ? "" : rawAppName;
  const matchedApp = device ? matchInstalledApp(appName, device.installedApps) : "";
  const needsOtherApp = raw.needs_other_app !== false || ERRAND_HINT.test(lastWords);
  // Don't hijack to WhatsApp (wa.me) when the user explicitly asked for a different app for a non-call, same-app task
  // (e.g. "Instagram पे शुभम के मैसेज खोलो"). Keep WhatsApp shortcut for calls and cross-app errands ("Neha ने जो पता भेजा है वहाँ Rapido करो").
  const isOtherChatApp = (pkg: string) => /instagram|telegram|signal|messag|\bsms\b|snapchat|facebook\.orca|discord/i.test(pkg);
  const explicitOtherApp =
    matchedApp !== "" && !isWhatsApp(matchedApp) && raw.call === "none" && (!needsOtherApp || isOtherChatApp(matchedApp));
  const fitting = raw.is_about_person && !raw.is_group && !explicitOtherApp ? whoFits(raw.who, people) : [];
  const saved = fitting.length === 1 ? fitting[0]! : "";
  // Two people saved under one name cannot be told apart by asking, so then nothing is opened or asked.
  const different = [...new Set(fitting)];
  const who = saved || raw.who.trim();
  const isCall = raw.call !== "none" && who !== "";
  const aboutPaper = raw.is_about_paper === true && !isCall && turns.some(({ who, text }) => who === "user" && saysPaper(text));
  // Explicit model intent + tightened plain-code safety net: fraud/meaning checks stay read-only and never open settings/apps,
  // while actions on messages (send, unsend, delete, open) are NOT treated as SMS fraud checks.
  const regexAboutMessage = asksAboutMessage(lastWords);
  const asksMessageMeaning =
    !isCall &&
    !aboutPaper &&
    !wantsLinkOpened(lastWords) &&
    (raw.is_asking_message_meaning === true ||
      (raw.is_asking_message_meaning === undefined && regexAboutMessage) ||
      (asksWhatItMeans(lastWords) && regexAboutMessage));
  // Calls, chats, papers and messages come first for settings. "इस मैसेज में लिखा है स्टोरेज भर गया,
  // सच है?" is about the message: opening the storage would take it away, and with it the fraud check.
  const isNonSetting = raw.call !== "none" || raw.is_about_person || aboutPaper || asksMessageMeaning;
  const setting = !isNonSetting && isSettingTopic(raw.setting) ? raw.setting : "";
  const chatWith = isNew ? saved : "";
  // Allow opening an explicitly named app even when a person is mentioned (e.g. "Instagram पे शुभम के मैसेज खोलो"),
  // while keeping calls, papers, and SMS fraud checks protected.
  const mayOpenApp = !chatWith && !aboutPaper && !asksMessageMeaning && raw.call === "none" && (!raw.is_about_person || matchedApp !== "");
  const wanted = mayOpenApp ? appName : "";
  const { openSetting, openApp } = isNew ? whatToOpen(setting, wanted, device) : { openSetting: "", openApp: "" };
  const targetApp = openApp || (mayOpenApp ? matchedApp : "") || (chatWith ? "com.whatsapp" : "") || (screen && !setting && !aboutPaper ? screen.app : "");
  const targetAppName = device?.installedApps.find(({ app }) => app === targetApp)?.name ?? (chatWith ? "WhatsApp" : screen?.app === targetApp ? screen.appName : "");
  const searchQuery = typeof raw.search_query === "string" ? raw.search_query.replace(/\s+/g, " ").trim() : "";
  const rawMessageText = typeof raw.message_text === "string" ? raw.message_text.replace(/\s+/g, " ").trim() : "";
  const isDestructiveOrView = /\b(?:unsend|delete|remove)\b|अनसेंड|डिलीट|मिटा|हटा/iu.test(lastWords) && !/\b(?:send|reply|comment|write)\b|भेज|लिख|बोल/iu.test(lastWords);
  const messageText = isDestructiveOrView ? "" : rawMessageText;
  const playMedia = raw.play_media === true && !isCall && !aboutPaper && !setting;
  // Preserve guide-only "use" errands (e.g. "Rapido में लाल किला जाना है") when spoken words exist for a non-messaging app,
  // while still blocking cross-app errand planning for opening someone's messages directly.
  const mayHaveErrandWords = needsOtherApp || (searchQuery !== "" && !isMessaging(targetApp) && !playMedia);
  const say = !isNew
    ? ""
    : isCall
    ? `${who} को ${raw.call === "video" ? "वीडियो" : "वॉइस"} कॉल करते हैं।`
    : raw.say.trim() || (openSetting || openApp ? "ठीक है, खोलते हैं।" : "");
  const confirmSay = !isNew
    ? ""
    : typeof raw.confirm_say === "string" && raw.confirm_say.trim()
    ? raw.confirm_say.trim()
    : isCall
    ? `मैं ${who} को ${raw.call === "video" ? "वीडियो" : "वॉइस"} कॉल लगा दूँ?`
    : targetAppName && (openApp || searchQuery || playMedia)
    ? `मैं ${targetAppName} पर यह कर दूँ?`
    : say
    ? `${say.replace(/[।.?]+$/u, "")} — कर दूँ?`
    : "";
  const request: Request = {
    isNew,
    goal: raw.goal.trim(),
    callOnly: isCall && !raw.is_group ? who : "",
    chatWith,
    askWhich: isNew && different.length > 1 ? different : [],
    aboutPaper,
    setting,
    openSetting,
    openApp,
    targetApp,
    targetAppName,
    searchQuery,
    messageText,
    playMedia,
    asksMessageMeaning,
    needsOtherApp,
    mayBeErrand:
      raw.call === "none" &&
      !aboutPaper &&
      !setting &&
      !asksMessageMeaning &&
      !asksWhatItMeans(lastWords) &&
      !wantsLinkOpened(lastWords) &&
      !opensMessagesDirectly(lastWords) &&
      mayHaveErrandWords,
    say,
    confirmSay,
  };
  console.log(`  understood: ${request.isNew ? "" : "(same task) "}${request.goal}${request.chatWith ? " [open chat]" : ""}${request.aboutPaper ? " [paper]" : ""}${setting ? ` [${setting}]` : ""}${openSetting || openApp ? ` [open ${openSetting || openApp}]` : ""}${searchQuery ? ` [query: ${searchQuery}]` : ""}${messageText ? ` [msg: ${messageText}]` : ""}${request.asksMessageMeaning ? " [explain sms]" : ""}${request.askWhich.length ? " [ask which]" : ""}`);
  return request;
}
