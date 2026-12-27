import { config } from "./config.ts";
import { listed } from "./earlier.ts";
import { isMessaging, opensMessagesDirectly } from "./errand.ts";
import { type Named, whoFits, withoutDots } from "./names.ts";
import { isSettingTopic, matchInstalledApp, resolveSettingGuide, SETTING_TOPICS, type SettingTopic } from "./playbooks.ts";
import type { DeviceContext, Earlier, Screen } from "./protocol.ts";
import { askTwice, BadReply, chatJson } from "./sarvam.ts";
import { asksAboutMessage, asksWhatItMeans, isBrowserOrNewsApp, wantsLinkOpened } from "./sms.ts";
import { isInCall, type Turn } from "./steps.ts";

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
  /** True when the entire request is just opening an app (no search, message, call, setting, or media). */
  openOnly: boolean;
  /** True only when they want an on-screen message/SMS explained or checked for fraud (not sent/unsent/opened). */
  asksMessageMeaning: boolean;
  /** True when they want to immediately read/translate text currently visible on screen (no app switch/search first). */
  readsScreenText: boolean;
  /** True when they asked to navigate/open/search first (e.g. "Instagram पे X का latest post खोलकर पढ़ो") and then read it. */
  readAfterNavigate: boolean;
  /** Whether to read one specific block/caption, the whole visible page/article, or scroll further down ("more"). */
  readScope: "block" | "page" | "more" | "";
  /** Whether they asked for a faithful read-through ("full") or a concise explanation ("summary"). */
  readDetail: "summary" | "full";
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
- "is_about_paper": true if they want to know what a real physical paper, document, or product package says, one that they hold or that came to their home, such as "यह कागज़ क्या कह रहा है", "चिट्ठी पढ़ दो", "पर्ची में क्या लिखा है", "बिजली का बिल आया है, कितना है", or "मेरे पास एक document है, हिंदी में बताओ". In Hindi, "मेरे पास एक document / कागज़ / बिल / चिट्ठी है" (without saying "फ़ोन में", "स्क्रीन पर", "WhatsApp पे", or "इसपे") means a real physical paper in their hand — set "is_about_paper" to true and "app_name" to "", EVEN IF WhatsApp or another app happens to be open on the phone screen! Keep "is_about_paper" false when they are clearly asking about something ON THE PHONE SCREEN (such as "यह न्यूज़ पेपर पढ़ दो", "स्क्रीन पे ये document पढ़ो", "WhatsApp पे जो document आया है", "यह article हिंदी में समझाओ", "यह blog पढ़कर सुनाओ"), or if they want to send or pay something.
- "setting": the setting of the phone that this is about. Always choose one when they want something of the phone switched on or off, or made bigger, smaller, louder, quieter, brighter or darker: "ब्लूटूथ बंद कर दो" is "bluetooth", "हॉटस्पॉट चालू करो" is "hotspot", "टॉर्च जला दो" is "torch", "काली स्क्रीन कर दो" is "dark_mode". Often they only tell you the trouble:
  - The phone does not ring, or too quietly: "ring_volume". It only shakes: "silent_or_vibrate". Another tune: "ringtone". Videos, songs or YouTube are too quiet or too loud: "media_volume".
  - The text is too small: "font_size". Everything on the screen is too small: "display_size". The screen is too dark or too bright: "brightness". It turns off too soon: "screen_timeout".
  - The battery empties quickly: "battery_saver". The phone is full: "storage". To be woken or reminded at a time: "alarms". Do not ring at night: "dnd". No internet: "wifi", or "mobile_data" if they say so. The phone in another language: "language". The clock is wrong: "date_time".
  - It is "none" for calling or messaging somebody, for using an app such as Spotify, YouTube Music, Instagram or WhatsApp, for a message or a paper, and for trouble in a call that is running, such as "कैमरा उल्टा हो गया" or "उनकी आवाज़ नहीं आ रही".
- "app_name": the app that they want to open or use, in English as it is called on the phone, such as "Instagram", "WhatsApp", "Spotify", "YouTube Music", "YouTube", "Chrome", "Google", "Rapido", "Camera" or "Clock". It is "Gallery" if they want to look at their photos.
  - ONLY set "app_name" to the currently open app if they actually refer to it ("इसपे", "इसमें", "यहाँ", "ये वीडियो", "इस पेज पे") OR ask for an action inside that app (like reading what is on screen or replying in an open chat).
  - NEVER default "app_name" to an open social, chat, or taxi app (such as Instagram, WhatsApp, or Rapido) when they ask for a general web, news, newspaper, or article search without naming that app (for example, "Trump के बारे में US के किसी newspaper ने कोई article publish किया है? Search करना" while Instagram is open -> set "app_name" to "Chrome" or "", NEVER "Instagram"!).
  - ALWAYS set "app_name" when they name an app together with a person (for example, "Instagram पे नेहा के मैसेज खोलो" -> "Instagram", "WhatsApp पे रोहन को मैसेज भेजो" -> "WhatsApp").
  - Leave it "" if they mean no certain app, if it is about a physical paper in hand, if something went wrong in a call (such as "कैमरा उल्टा हो गया"), or if they ask what a message on screen means ("यह मैसेज क्या है").
- "search_query": the song, artist, playlist, person, destination/drop place (ALWAYS extract the destination for ride/taxi/maps apps like Rapido, Uber, Ola, or Google Maps — e.g. "D-Mart", "Neelam Bagh Palace", "Lal Qila"), or topic/item to search for inside the app, if they said it. Write clean search keywords: for English or mixed Hindi-English searches (news, articles, places, products), write the ENTIRE search_query in clean English (translate time words like "कल" -> "yesterday", "नया/ताज़ा" -> "latest", and drop Hindi fillers like "के बारे में", "अभी", "कुछ"). Only keep Hindi words if they specifically want Hindi content (like "भजन" or "हिंदी समाचार"). Otherwise "".
- "message_text": ONLY when they want to send, write, reply, or comment with specific words to someone — write the EXACT message text they dictated, preserving their original words and English phrases verbatim (for example, "आप बहुत अच्छा काम कर रहे हो। Keep it up." or "All the best"), without wrapper words like "उन्हें बोलो कि" or "send a message saying". ALWAYS "" for unsending, deleting, opening, searching, or reading messages.
- "is_asking_message_meaning": true ONLY if they want you to explain, read out, or check whether an SMS, WhatsApp message, or potential scam on screen is real or a fraud (such as "यह मैसेज क्या कह रहा है", "क्या यह मैसेज सच है", "इस मैसेज में लिखा है स्टोरेज भर गया, सच है?"). ALWAYS false for sending/unsending/opening messages, AND false for general Instagram/YouTube captions, English blogs, news articles, or webpages (use "is_reading_screen_text" for those).
- "is_reading_screen_text": true if they want you to read, translate, summarize, or explain general text, a caption, a title, a post, an English blog, a news article, an e-paper/newspaper, or a webpage in Hindi — either what is already on screen ("ये क्या लिखा हुआ है video के नीचे?", "यह न्यूज़ पेपर पढ़ दो", "आगे पढ़ो") OR after navigating to a post/article ("Instagram पे The Tatva India का latest post खोल के पढ़ के सुनाओ"). ALWAYS false if they only want to open, search, send, or tap something without reading text aloud.
- "play_media": true only if they want to play music, a song, artist, album, or playlist (for example on Spotify or YouTube Music). Otherwise false.
- "needs_other_app": true ONLY if they need words (such as an address) taken from a message in ONE app to enter into a DIFFERENT app (such as "जो address आया है वहाँ Rapido करो"). ALWAYS false if they simply want to open, read, search, or reply to someone's messages in an app (such as "Instagram पे नेहा के मैसेज खोलो" or "WhatsApp पे नेहा के मैसेज दिखाओ").
- "say": one short Hindi sentence in Devanagari script, at most 6 words, that says back what you will now do together, such as "Instagram खोलते हैं।" or "यह मैसेज समझते हैं।". No question, no instructions, and NEVER invent a person's name the user did not say.
- "confirm_say": one short polite Hindi question in Devanagari script, at most 11 words, asking permission before doing this for them, ending with "?", such as "मैं Instagram खोल दूँ?" or "मैं Instagram पर The Tatva India का लेटेस्ट पोस्ट खोलकर पढ़ दूँ?". NEVER invent a person's name the user did not say. Empty "" ONLY if only_going_on is true, or if they only ask to read what is ALREADY open on screen or a paper.`;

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
      is_reading_screen_text: { type: "boolean" },
      play_media: { type: "boolean" },
      needs_other_app: { type: "boolean" },
      say: { type: "string" },
      confirm_say: { type: "string" },
    },
    required: [
      "only_going_on", "goal", "call", "who", "is_group", "is_about_person", "is_about_paper",
      "setting", "app_name", "search_query", "message_text", "is_asking_message_meaning", "is_reading_screen_text",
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
/**
 * Digital newspaper / e-paper terms that should NOT accidentally match the physical paper word "पेपर"/"paper"
 * and open the camera when the user is reading news on their phone.
 */
const DIGITAL_NEWS_TERM = /न्यूज\s*पेपर|news\s*paper|e[-\s]?paper|ई[-\s]?पेपर/iu;
const DIGITAL_NEWS_TERM_ALL = new RegExp(DIGITAL_NEWS_TERM.source, "giu");
const PHYSICAL_PAPER_ONLY = /हाथ\s+में|कागज|कागद|चिट्ठ|पर्च|बिल|असली|physical|real\s+paper/iu;
const IN_HAND_PAPER = /मेरे\s+पास\s+(?:एक\s+)?(?:document|डॉक्यूमेंट|कागज|कागद|चिट्ठि|चिट्ठी|पर्च|बिल|दस्तावेज|लेटर|नोटिस|फॉर्म|फार्म|रिपोर्ट|रसीद|paper)|हाथ\s+में/iu;
const ON_PHONE_CUE = /(?:फोन|phone|स्क्रीन|screen)\s+(?:में|पर|पे)(?!\s*(?:नहीं|नही))|इसपे|इस\s+पर|इसमें|\b(?:on\s+(?:my\s+)?phone|on\s+screen|in\s+(?:this\s+)?app)\b/iu;
const READ_OR_EXPLAIN_CUE = /समझ|बता|पढ|डिटेल|detail|हिंदी|hindi|explain|read|translate|क्या\s+लिखा/iu;
const saysPaper = (text: string) => PAPER_WORD.test(withoutDots(text).replace(DIGITAL_NEWS_TERM_ALL, " "));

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
  is_reading_screen_text?: boolean;
  play_media?: boolean;
  needs_other_app?: boolean;
  say: string;
  confirm_say?: string;
}

const isWhatsApp = (pkg: string) => /whatsapp/i.test(pkg);
/** Apps that can be launched directly for a call when the person is not in Madad's saved Family list. */
const isCallCapableApp = (pkg: string) => /whatsapp|dialer|phone|telegram|signal/i.test(pkg);
/** Explicit cues that the user is asking about a message/SMS or scam/fraud (not a social-media video caption). */
const SMS_OR_SCAM_CUE = /(?<![\p{L}\p{M}])(?:मैसेज|मेसेज|संदेश|एसएमएस|लिंक|धोखा|फ्रॉड|फर्जी|ठगी|सच|सच्चा|असली|नकली|बैंक|messages?|sms|link|scam|fraud|fake|real|true|bank)(?![\p{L}\p{M}])/iu;
/** General "read / translate / explain what is on screen" cues on non-messaging apps (captions, blogs, news, webpages). */
const READ_SCREEN_CUE =
  /(?:क्या\s+लिखा|लिखा\s+हुआ|कैप्शन|caption|पढ\s*(?:दो|कर|के|सुना|लो|दीजिए)|पढो|पढिए|हिंदी\s+में\s+(?:बता|पढ|समझा|सुना|अनुवाद)|translate|अनुवाद|सारांश|summary|किस\s+बारे\s+में|क्या\s+खबर|बताओ\s+क्या\s+लिखा|\bread\s+(?:this|the|it|more|further|aloud|what))/iu;
/** Navigation/action verbs that rule out a regex-only screen-read fallback and signal navigate-first before reading. */
const NON_READ_ACTION = /खोल|खुल|चला|सर्च|खोज|ढूंढ|ढूँढ|भेज|कॉल|\b(?:open|search|find|play|send|call)\b/iu;
/** Web/news search cues that can launch Chrome directly when the requested site/news brand is not an installed app. */
const WEB_SEARCH_CUE =
  /\b(?:bbc|cnn|ndtv|wikipedia|wiki|google|website|web|article|blog|news|newspaper|news\s*paper|times of india|the hindu|indian express|reuters|nyt|new york times|washington post|guardian)\b|आर्टिकल|ब्लॉग|वेबसाइट|गूगल|न्यूज|खबर|अखबार/iu;
/** Unambiguous web/print cues that should NOT be hijacked by an unmentioned open social/chat/taxi app like Instagram. */
const WEB_OVERRIDE_CUE =
  /\b(?:bbc|cnn|ndtv|wikipedia|wiki|website|web|article|blog|newspaper|news\s*paper|times of india|the hindu|indian express|reuters|nyt|new york times|washington post|guardian)\b|आर्टिकल|ब्लॉग|वेबसाइट|अखबार/iu;
const WEB_BRAND = /\b(?:bbc|cnn|ndtv|wikipedia|wiki|google|times of india|the hindu|indian express|reuters|forbes|medium|substack)\b/iu;
/** Demonstratives that explicitly point at the currently open app ("इसपे", "इसमें", "यहाँ"). */
const REFERS_OPEN_APP = /(?<![\p{L}\p{M}])(?:इसपे|इस\s+पर|इसमें|यहा|यहाँ|इसी\s+में|इसी\s+पर|इसी\s+पे)(?![\p{L}\p{M}])|\b(?:here|on\s+this|in\s+this)\b/iu;
const HINDI_CONTENT_QUERY = /हिंदी|हिन्दी|भजन|गाने|गाना|गीत|कविता|कहानी|शायरी|समाचार|आज\s*तक/u;

/** True when [text] explicitly names [app]/[appName] (in English or Hindi transliteration). */
function mentionsApp(text: string, app: string, appName: string): boolean {
  if (!app || !appName) return false;
  const normalized = withoutDots(text).normalize("NFC");
  if (normalized.toLowerCase().includes(appName.toLowerCase())) return true;
  const target = [{ app, name: appName }];
  const tokens = normalized.replace(/[^\p{L}\p{M}\p{N}\s.&+-]+/gu, " ").split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    if (matchInstalledApp(tokens[i]!, target) === app) return true;
    if (i + 1 < tokens.length && matchInstalledApp(`${tokens[i]} ${tokens[i + 1]}`, target) === app) return true;
  }
  return false;
}

/** Strips stray Hindi glue/time words accidentally mixed into a predominantly English search query. */
export function cleanMixedSearchQuery(query: string): string {
  const trimmed = query.replace(/\s+/g, " ").trim();
  if (!trimmed || !/[A-Za-z]{2,}/.test(trimmed) || !/[\u0900-\u097F]/.test(trimmed) || HINDI_CONTENT_QUERY.test(trimmed)) {
    return trimmed;
  }
  let cleaned = trimmed.replace(/(?<![\p{L}\p{M}])(?:के|की|का)\s+बारे\s+में(?![\p{L}\p{M}])/gu, " ");
  const tokens = cleaned.trim().split(/\s+/).filter(Boolean);
  const latinCount = tokens.filter((t) => /[A-Za-z]/.test(t)).length;
  if (latinCount >= 2 && latinCount / Math.max(tokens.length, 1) >= 0.5) {
    cleaned = cleaned
      .replace(/(?<![\p{L}\p{M}])कल(?![\p{L}\p{M}])/gu, "yesterday")
      .replace(/(?<![\p{L}\p{M}])(?:नया|नई|नए|ताजा|ताज़ा)(?![\p{L}\p{M}])/gu, "latest")
      .replace(/(?<![\p{L}\p{M}])(?:अभी|कुछ|कोई)(?![\p{L}\p{M}])/gu, " ");
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  return cleaned || trimmed;
}
/** Cues that the user wants Madad to scroll down and continue reading the same article. */
export const READ_MORE_CUE =
  /(?:आगे|नीचे)\s*(?:का\s*)?(?:पढ|सुना|बता)|और\s+(?:पढ|सुना)|(?:read|continue)\s+(?:more|further|reading|next)|next\s+(?:paragraph|part|section)/iu;
/** Cues that the user wants the whole visible article/blog/news/page rather than one tiny label. */
const WHOLE_PAGE_CUE =
  /(?:पूरा|सारा|पूरी|सारी)\s*(?:पेज|आर्टिकल|ब्लॉग|न्यूज|खबर|अखबार|लेख|पढ|सुना|बता|समझा)?|आर्टिकल|article|ब्लॉग|blog|न्यूज\s*पेपर|newspaper|news\s*paper|अखबार|ई[-\s]?पेपर|e[-\s]?paper|वेबपेज|webpage|सारांश|summary|किस\s+बारे\s+में|क्या\s+खबर|whole\s+(?:page|article|post)|entire\s+(?:page|article)/iu;
/** Cues that the user is pointing at one specific block (caption, title, heading, or top/bottom text). */
const SPECIFIC_BLOCK_CUE =
  /कैप्शन|caption|हेडिंग|headline|टाइटल|title|पैराग्राफ|paragraph|(?:वीडियो|video|पोस्ट|post|फोटो)\s+के\s+नीचे|ऊपर\s+(?:वाला|वाली|क्या\s+लिखा)|नीचे\s+(?:वाला|वाली)/iu;
/** Cues that the user wants a full read-through rather than a short summary. */
const FULL_READ_CUE = /पढ\s*(?:दो|कर\s*सुना|के\s*सुना|सुना|दीजिए)|पढो|पढिए|सुनाओ|सुनाइए|पूरा\s+पढ|translate|अनुवाद|\bread\s+(?:it|this|the|out|aloud|more|further)/iu;

/** Verbs and courtesy words that can surround an app name in a pure "open <App>" command. */
const OPEN_UTTERANCE_VERB = /खोल|खुल|चला|चालू|ऑन|\b(?:open|launch|start)\b/iu;
const EXTRA_ACTION_JOINER = /(?<![\p{L}\p{M}])(?:और|फिर|ताकि|जिससे|and|then|to|in|on|from|my|मेरी|मेरा|मेरे|उसमें|इसमें|पर|पे|में|से|का|की|यह|ये|वह|वो|this|that)(?![\p{L}\p{M}])/iu;
const OPEN_FILLERS = new RegExp(
  "(?<![\\p{L}\\p{M}])(?:" +
    "खोल\\s+के|खोल(?:ो|िए|िये|ना|नी|ने|कर|दे|दें|दो|दीजिए|दीजिये|लो|ले|लें|लीजिए)?|" +
    "चला(?:ओ|इए|िये|दो)?|चालू|ऑन|" +
    "कर(?:ो|िए|िये|ना|दो|दीजिए|दीजिये)?|दो|दीजिए|दीजिये|लो|लीजिए|देना|लेना|" +
    "तुम|आप|मुझे|हमको|ज़रा|जरा|कृपया|प्लीज|प्लीज़|भाई|बेटा|अब|अभी|एक|बार|जल्दी|" +
    "for\\s+me|open|launch|start|please|plz|just|now|can|could|you|the" +
    ")(?![\\p{L}\\p{M}])",
  "giu",
);
/** Generic nouns that can mean an in-app UI button (e.g. "मैसेज खोलो" inside Instagram) rather than launching a separate app. */
const AMBIGUOUS_IN_APP_NAME = /^(?:messages?|मैसेज|मेसेज|संदेश|photos?|फ़ोटो|फोटो|camera|कैमरा|phone|फ़ोन|फोन|files?|फ़ाइल|फ़ाइल्स)$/iu;

/**
 * Matches an utterance that asks purely to open an installed app (e.g. "Instagram खोलो", "WhatsApp खोल लो"),
 * returning its package and display name, or null if the utterance has any extra target/action or is ambiguous.
 */
export function matchPlainOpenAppUtterance(
  lastWords: string,
  installedApps: DeviceContext["installedApps"],
): { app: string; name: string } | null {
  if (!installedApps.length) return null;
  if (ERRAND_HINT.test(lastWords) || asksAboutMessage(lastWords) || wantsLinkOpened(lastWords) || saysPaper(lastWords)) {
    return null;
  }
  const plainWords = withoutDots(lastWords).normalize("NFC").replace(/[^\p{L}\p{M}\p{N}\s.&+-]+/gu, " ").replace(/\s+/g, " ").trim();
  if (!OPEN_UTTERANCE_VERB.test(plainWords) || EXTRA_ACTION_JOINER.test(plainWords)) return null;

  const spokenRemainder = plainWords.replace(OPEN_FILLERS, " ").replace(/\s+/g, " ").trim();
  if (!spokenRemainder || AMBIGUOUS_IN_APP_NAME.test(spokenRemainder)) return null;

  const app = matchInstalledApp(spokenRemainder, installedApps);
  if (!app) return null;
  const name = installedApps.find((item) => item.app === app)?.name ?? spokenRemainder;
  return { app, name };
}

/**
 * True ONLY when both the user's own words and the model's goal ask purely to open [openApp]
 * with no extra destination or in-app step (such as "profile", "Reels", "history", "settings", or "selfie").
 */
export function isPureOpenAppRequest(
  lastWords: string,
  goal: string,
  openApp: string,
  installedApps: DeviceContext["installedApps"],
): boolean {
  if (!openApp || !installedApps.length) return false;
  const matched = matchPlainOpenAppUtterance(lastWords, installedApps);
  if (!matched || matched.app !== openApp) return false;

  const goalMatch = /^(?:open|launch|start)\s+(?:the\s+)?(.+?)(?:\s+app)?[.!]?$/iu.exec(goal.trim());
  if (!goalMatch) return false;
  const goalRemainder = goalMatch[1]!.trim();
  return matchInstalledApp(goalRemainder, installedApps) === openApp;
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

Their last words go on with these, mostly with the newest one. Use them only to fill in what the last words leave open, such as which setting, which app, whom, or what topic/item ("थोड़ा और" after brightness is "brightness" again; "फिर से लगाओ" after a call is the same person; "Google पे इसके बारे में search करो" after reading a paper or post about Boroline means search_query "Boroline" on Google, NOT whatever unrelated app is open on screen). What the last words do say always counts more.

`;

/**
 * Runs once after they speak. It knows the currently open app name so references like "इसपे" / "इसमें" resolve cleanly.
 * [earlier] has the requests that these words go on with, or nothing.
 */
export async function understand(
  turns: Turn[], people: Named[], signal: AbortSignal, device?: DeviceContext, earlier: Earlier[] = [], screen?: Screen,
): Promise<Request> {
  // Deterministic fast-path for pure "<App> खोलो" requests: skips ~500ms LLM latency, avoids vague or
  // hallucinated confirmation questions, and guarantees the openOnly shortcut triggers reliably.
  if (turns.length === 1 && earlier.length === 0 && device?.installedApps.length && (!screen || !isInCall(screen))) {
    const plainOpen = matchPlainOpenAppUtterance(turns[0]!.text, device.installedApps);
    if (plainOpen) {
      const request: Request = {
        isNew: true,
        goal: `Open ${plainOpen.name}.`,
        callOnly: "",
        chatWith: "",
        askWhich: [],
        aboutPaper: false,
        setting: "",
        openSetting: "",
        openApp: plainOpen.app,
        targetApp: plainOpen.app,
        targetAppName: plainOpen.name,
        searchQuery: "",
        messageText: "",
        playMedia: false,
        openOnly: true,
        asksMessageMeaning: false,
        readsScreenText: false,
        readAfterNavigate: false,
        readScope: "",
        readDetail: "summary",
        needsOtherApp: false,
        mayBeErrand: false,
        say: `${plainOpen.name} खोलते हैं।`,
        confirmSay: `मैं ${plainOpen.name} खोल दूँ?`,
      };
      console.log(`  understood (direct): ${request.goal} [open ${request.openApp}] [openOnly]`);
      return request;
    }
  }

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
  const inBrowserOrNews = Boolean(screen && isBrowserOrNewsApp(screen.app, screen.appName));
  const plainLastWords = withoutDots(lastWords).normalize("NFC");
  // In Hindi, "मेरे पास एक document/कागज़ है" (without "फ़ोन में"/"स्क्रीन पर"/"इसपे" or naming the open app)
  // refers to a physical paper in hand even if WhatsApp or another app happens to be open on screen.
  const saysPaperInHand =
    IN_HAND_PAPER.test(plainLastWords) &&
    !ON_PHONE_CUE.test(plainLastWords) &&
    (!screen?.app || !mentionsApp(lastWords, screen.app, screen.appName)) &&
    (READ_OR_EXPLAIN_CUE.test(plainLastWords) || raw.is_reading_screen_text === true || raw.is_asking_message_meaning === true);
  // When a browser/news/reading app is open, "news paper" / "अखबार" / "पेपर पढ़ दो" refers to the screen unless they
  // explicitly mention a physical paper in hand (कागज़ / चिट्ठी / बिल / हाथ में).
  const aboutPaper =
    !isCall &&
    turns.some(({ who, text }) => who === "user" && saysPaper(text)) &&
    !(inBrowserOrNews && !PHYSICAL_PAPER_ONLY.test(plainLastWords)) &&
    (raw.is_about_paper === true || saysPaperInHand);
  // Explicit model intent + tightened plain-code safety net:
  // - Inside messaging apps or when asking about an SMS/message/scam -> asksMessageMeaning (full Prism fraud check + bank explainer).
  // - On non-messaging apps (Instagram, YouTube, X, Chrome, news/blog apps) asking to read/translate/summarize -> readsScreenText.
  const regexAboutMessage = asksAboutMessage(lastWords);
  const inMessagingScreen = Boolean(screen && isMessaging(screen.app));
  const hasSmsOrScamCue = SMS_OR_SCAM_CUE.test(plainLastWords);
  const regexReadScreen =
    !inMessagingScreen &&
    READ_SCREEN_CUE.test(plainLastWords) &&
    !NON_READ_ACTION.test(plainLastWords);
  const wantsReadAnything =
    !isCall &&
    !aboutPaper &&
    !wantsLinkOpened(lastWords) &&
    (raw.is_reading_screen_text === true ||
      raw.is_asking_message_meaning === true ||
      (raw.is_asking_message_meaning === undefined && regexAboutMessage) ||
      (asksWhatItMeans(lastWords) && regexAboutMessage) ||
      regexReadScreen ||
      (inBrowserOrNews && DIGITAL_NEWS_TERM.test(plainLastWords) && !NON_READ_ACTION.test(plainLastWords)));
  const searchQuery = typeof raw.search_query === "string" ? cleanMixedSearchQuery(raw.search_query) : "";
  const asksMessageMeaning =
    wantsReadAnything && (inMessagingScreen || hasSmsOrScamCue || (raw.is_asking_message_meaning === true && !screen?.app));
  const wantsScreenRead = wantsReadAnything && !asksMessageMeaning;
  // Don't let an unrelated open social/chat/taxi app (like Instagram) hijack an explicit web/newspaper/article search
  // when the user never mentioned that app or "इसपे"/"इसमें"/"यहाँ".
  const hijackedByOpenApp = Boolean(
    isNew &&
      !inBrowserOrNews &&
      screen?.app &&
      matchedApp === screen.app &&
      raw.call === "none" &&
      !raw.is_about_person &&
      !aboutPaper &&
      !asksMessageMeaning &&
      WEB_OVERRIDE_CUE.test(plainLastWords) &&
      (searchQuery !== "" || NON_READ_ACTION.test(plainLastWords)) &&
      !REFERS_OPEN_APP.test(plainLastWords) &&
      !mentionsApp(lastWords, screen.app, screen.appName),
  );
  const effectiveAppName = hijackedByOpenApp ? "" : appName;
  const effectiveMatchedApp = hijackedByOpenApp ? "" : matchedApp;
  // If the user asked to switch apps, search for an account/article, or open a post first ("Instagram पे X खोल के पढ़ो"),
  // navigate autonomously first and read once the target content is open — never hijack into reading the current screen!
  const needsNavigationFirst = Boolean(
    (effectiveMatchedApp !== "" && effectiveMatchedApp !== screen?.app) ||
      hijackedByOpenApp ||
      searchQuery !== "" ||
      NON_READ_ACTION.test(plainLastWords),
  );
  const readsScreenText = wantsScreenRead && !needsNavigationFirst;
  const readAfterNavigate = wantsScreenRead && needsNavigationFirst;
  const readScope: Request["readScope"] = !readsScreenText
    ? ""
    : READ_MORE_CUE.test(plainLastWords)
    ? "more"
    : SPECIFIC_BLOCK_CUE.test(plainLastWords)
    ? "block"
    : WHOLE_PAGE_CUE.test(plainLastWords) || inBrowserOrNews
    ? "page"
    : "block";
  const readDetail: Request["readDetail"] = FULL_READ_CUE.test(plainLastWords) ? "full" : "summary";
  // Calls, chats, papers and messages come first for settings. "इस मैसेज में लिखा है स्टोरेज भर गया,
  // सच है?" is about the message: opening the storage would take it away, and with it the fraud check.
  const isNonSetting = raw.call !== "none" || raw.is_about_person || aboutPaper || asksMessageMeaning || readsScreenText || readAfterNavigate;
  const setting = !isNonSetting && isSettingTopic(raw.setting) ? raw.setting : "";
  const chatWith = isNew ? saved : "";
  // Allow opening an explicitly named app for non-call tasks, AND allow opening a calling/messaging app
  // (e.g. WhatsApp) when calling someone not saved in Madad's Family contacts (never Camera/unrelated apps).
  const mayOpenApp =
    !chatWith &&
    !aboutPaper &&
    !asksMessageMeaning &&
    !readsScreenText &&
    ((raw.call === "none" && (!raw.is_about_person || effectiveMatchedApp !== "")) ||
      (raw.call !== "none" && isCallCapableApp(effectiveMatchedApp)));
  const wanted = mayOpenApp ? effectiveAppName : "";
  const initialOpen = isNew ? whatToOpen(setting, wanted, device) : { openSetting: "", openApp: "" };
  // Direct Chrome launch for web/news/article searches (e.g. "BBC पे Trump का article ढूंढो") when the site isn't an installed app.
  const wantsWebInChrome =
    isNew &&
    mayOpenApp &&
    !initialOpen.openSetting &&
    !initialOpen.openApp &&
    !effectiveMatchedApp &&
    !inBrowserOrNews &&
    raw.call === "none" &&
    !raw.is_about_person &&
    Boolean(device) &&
    (WEB_BRAND.test(effectiveAppName) || (WEB_SEARCH_CUE.test(plainLastWords) && (searchQuery !== "" || NON_READ_ACTION.test(plainLastWords))));
  const chromeApp = wantsWebInChrome ? matchInstalledApp("Chrome", device!.installedApps) : "";
  const openSetting = initialOpen.openSetting;
  const openApp = initialOpen.openApp || chromeApp;
  const targetApp = openApp || (mayOpenApp ? effectiveMatchedApp : "") || (chatWith ? "com.whatsapp" : "") || (screen && !setting && !aboutPaper ? screen.app : "");
  const targetAppName = device?.installedApps.find(({ app }) => app === targetApp)?.name ?? (chatWith ? "WhatsApp" : screen?.app === targetApp ? screen.appName : "");
  const rawMessageText = typeof raw.message_text === "string" ? raw.message_text.replace(/\s+/g, " ").trim() : "";
  const isDestructiveOrView = /\b(?:unsend|delete|remove)\b|अनसेंड|डिलीट|मिटा|हटा/iu.test(lastWords) && !/\b(?:send|reply|comment|write)\b|भेज|लिख|बोल/iu.test(lastWords);
  const messageText = isDestructiveOrView ? "" : rawMessageText;
  const playMedia = raw.play_media === true && !isCall && !aboutPaper && !setting;
  const openOnly =
    isNew &&
    earlier.length === 0 &&
    openApp !== "" &&
    !chatWith &&
    !setting &&
    !aboutPaper &&
    !asksMessageMeaning &&
    !playMedia &&
    !searchQuery &&
    !messageText &&
    !who &&
    !raw.is_about_person &&
    !needsOtherApp &&
    !ERRAND_HINT.test(lastWords) &&
    isPureOpenAppRequest(lastWords, raw.goal, openApp, device?.installedApps ?? []);
  // Preserve guide-only "use" errands (e.g. "Rapido में लाल किला जाना है") when spoken words exist for a non-messaging app,
  // while still blocking cross-app errand planning for opening someone's messages directly.
  const mayHaveErrandWords = needsOtherApp || (searchQuery !== "" && !isMessaging(targetApp) && !playMedia);
  const escapedOpenName = screen?.appName ? screen.appName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "";
  const goal =
    hijackedByOpenApp && escapedOpenName
      ? raw.goal.trim().replace(new RegExp(`\\s+(?:on|in)\\s+${escapedOpenName}(?=\\b|[.!?]|$)`, "gi"), chromeApp ? " on Chrome" : "")
      : raw.goal.trim();
  const say = !isNew
    ? ""
    : isCall
    ? `${who} को ${raw.call === "video" ? "वीडियो" : "वॉइस"} कॉल करते हैं।`
    : hijackedByOpenApp && targetAppName
    ? `${targetAppName} पर खोजते हैं।`
    : raw.say.trim() || (openSetting || openApp ? "ठीक है, खोलते हैं।" : "");
  const rawConfirm = typeof raw.confirm_say === "string" ? raw.confirm_say.trim() : "";
  const usableRawConfirm = Boolean(rawConfirm && !hijackedByOpenApp);
  const confirmSay = !isNew
    ? ""
    : usableRawConfirm
    ? rawConfirm
    : isCall
    ? `मैं ${who} को ${raw.call === "video" ? "वीडियो" : "वॉइस"} कॉल लगा दूँ?`
    : targetAppName && openApp && !searchQuery && !playMedia && !messageText && !raw.is_about_person && !readAfterNavigate
    ? `मैं ${targetAppName} खोल दूँ?`
    : targetAppName && searchQuery && readAfterNavigate
    ? `मैं ${targetAppName} पर ${searchQuery} खोलकर पढ़ दूँ?`
    : targetAppName && searchQuery
    ? `मैं ${targetAppName} पर ${searchQuery} ${playMedia ? "चला" : "खोज"} दूँ?`
    : targetAppName && (openApp || playMedia)
    ? `मैं ${targetAppName} पर यह कर दूँ?`
    : say
    ? `${say.replace(/[।.?]+$/u, "")} — कर दूँ?`
    : "";
  const request: Request = {
    isNew,
    goal,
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
    openOnly,
    asksMessageMeaning,
    readsScreenText,
    readAfterNavigate,
    readScope,
    readDetail,
    needsOtherApp,
    mayBeErrand:
      raw.call === "none" &&
      !aboutPaper &&
      !setting &&
      !asksMessageMeaning &&
      !readsScreenText &&
      !readAfterNavigate &&
      !asksWhatItMeans(lastWords) &&
      !wantsLinkOpened(lastWords) &&
      !opensMessagesDirectly(lastWords) &&
      mayHaveErrandWords,
    say,
    confirmSay,
  };
  console.log(`  understood: ${request.isNew ? "" : "(same task) "}${request.goal}${request.chatWith ? " [open chat]" : ""}${request.aboutPaper ? " [paper]" : ""}${setting ? ` [${setting}]` : ""}${openSetting || openApp ? ` [open ${openSetting || openApp}]` : ""}${searchQuery ? ` [query: ${searchQuery}]` : ""}${messageText ? ` [msg: ${messageText}]` : ""}${request.asksMessageMeaning ? " [explain sms]" : ""}${request.readsScreenText ? " [read screen]" : ""}${request.readAfterNavigate ? " [nav+read]" : ""}${request.askWhich.length ? " [ask which]" : ""}`);
  return request;
}
