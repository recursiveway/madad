import { config } from "./config.ts";
import { listed } from "./earlier.ts";
import { isMessaging, opensMessagesDirectly } from "./errand.ts";
import { type Named, whoFits, withoutDots } from "./names.ts";
import { isSettingTopic, matchInstalledApp, resolveSettingGuide, SETTING_TOPICS, type SettingTopic } from "./playbooks.ts";
import type { DeviceContext, Earlier, Label, Screen } from "./protocol.ts";
import { askTwice, BadReply, chatJson } from "./sarvam.ts";
import { asksAboutMessage, asksWhatItMeans, isBrowserOrNewsApp, wantsLinkOpened } from "./sms.ts";
import { isInCall, RIDE_APP, type Turn, type Vehicle, vehicleIn, vehiclesIn } from "./steps.ts";

/** Explicit words for an address or copy/paste errand, so we still plan one even if the model missed it. */
const ERRAND_HINT = /पता(?!\s+(?:नहीं|नही|चल|कर|लग))|पते|एड्रेस|अड्रेस|लोकेशन|कॉपी|कापी|पेस्ट|चिपका|\b(?:address|location|copy|paste)/iu;
const RIDE_BOOK_CUE = /बुक|बुला|ले\s*चलो|जाना\s+है|जाने\s+के\s+लिए|राइड|\b(?:book|ride|cab|taxi|uber|ola|rapido)\b/iu;
const SHARE_CUE = /\bshare\b|शेयर/iu;
const CURRENT_CONTENT_CUE =
  /(?:इस|यह|ये|अभी\s*जो).*(?:गाने|गाना|वीडियो|पोस्ट|फोटो|फ़ोटो|रील|पेज|आर्टिकल|खबर|song|video|post|photo|reel)|\bthis\s+(?:song|video|post|photo|reel|article)\b|\bcurrently\s+playing\b|बज\s+रहा|चल\s+रहा/iu;

/** Parsed 24-hour alarm schedule: optional repeating weekdays (1=Sun..7=Sat) OR a specific one-time calendar date. */
export interface AlarmSpec {
  hour: number;
  minute: number;
  /** Android Calendar day constants (1=Sunday .. 7=Saturday) for repeating alarms (e.g. daily=[1..7]). */
  days?: number[];
  /** Specific one-time calendar date (e.g. "Friday, 1 January 2027") that must be scheduled via Clock's calendar picker. */
  date?: string;
  /** The name for it, in their own words, such as "BP की दवाई". */
  label?: string;
}

export interface Request {
  /** False when they only answered or commented, such as "आगे" or "नहीं मिला". Then the task goes on as it was. */
  isNew: boolean;
  /** What they want, in English, for choosing the steps. */
  goal: string;
  /** Whom to call, when it is one person and not a group. The name as they said it. */
  callOnly: string;
  /** One of the saved people whose WhatsApp chat this needs, or "". */
  chatWith: string;
  /** One of the saved people to dial directly in the Phone app (normal voice call), or "". */
  dialPerson: string;
  /** Somebody who is not one of the saved people, to look for in the phone's contacts: for a normal call, or for the number. */
  findContact: { names: string[]; wantsNumber: boolean } | null;
  /** Saved people who fit equally well, so they must be asked which one they mean. Otherwise empty. */
  askWhich: string[];
  /** Multiple installed ride apps when the user asked to book a ride without naming which app (e.g. ["Rapido", "Uber"]). */
  askWhichApp: string[];
  /** True if this is about a paper in their hand. Then a photo of it is needed, and no step on the screen. */
  aboutPaper: boolean;
  /** What they said about the paper before, if now they only want to take its photo again. Otherwise "". */
  paperBefore: string;
  /** Which setting of the phone this is about, or "". */
  setting: SettingTopic | "";
  /** Parsed 24-hour alarm schedule (if setting === "alarms" and user specified a clear time). Only for a further alarm. */
  alarmTime?: AlarmSpec;
  /**
   * True if they want an alarm changed that exists already. Android has no way for that from outside, and setting an
   * alarm always makes one more, so this is done in the Clock app.
   */
  changesAlarm: boolean;
  /** The name that an alarm should get, or "". */
  alarmLabel: string;
  /** The answer if they only ask what Madad itself did before, or "". */
  answer: string;
  /** The page of the settings that the phone can open for it, or "". At most one of chatWith, dialPerson, openSetting and openApp is set. */
  openSetting: string;
  /** The package name of an app on the phone that they want, or "". */
  openApp: string;
  /** The package name of the app this task targets (even if it is already open), or "". */
  targetApp: string;
  /** Display name of targetApp on the phone, or "". */
  targetAppName: string;
  /** What to search or play inside the app, if stated (e.g. "Shubham", "Kesariya"). Always English/Latin first. */
  searchQuery: string;
  /** Single Hindi/Devanagari fallback search term when `searchQuery` was transliterated from Hindi speech, or "". */
  fallbackQuery: string;
  /** The vehicle that they asked for in their own words, or "". "गाड़ी" is a car. */
  vehicle: Vehicle | "";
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
- "goal": what they want now, in English, in one short sentence, including the app and person/song/item if known. Use the whole conversation and the currently open app if they refer to it ("इसपे", "इसमें", "यहाँ"). If it is a call, say whether it is a voice or a video call, and whether it is to one person or to a group. If they did not say video, it is a voice call. If it is a ride, say which vehicle they want: "गाड़ी" means a car (cab), never a bike.
- "call": "voice" or "video" if they want to call somebody, otherwise "none".
- "who": the name of the person or group to call, message, or view messages from, as they said it, otherwise "". A family word such as "पोते" or "छोटी बेटी" counts as a name. It is "" if they give neither, such as "इसको" or "इनको".
- "is_group": true only if they clearly want a whole group, such as "पूरी फ़ैमिली को" or "ग्रुप में".
- "is_about_person": true if the task is to call, message, or open/read the messages of "who". False for a group and for everything else.
- "is_about_paper": true if they want to know what a real physical paper, document, or product package says, one that they hold or that came to their home, such as "यह कागज़ क्या कह रहा है", "चिट्ठी पढ़ दो", "पर्ची में क्या लिखा है", "बिजली का बिल आया है, कितना है", or "मेरे पास एक document है, हिंदी में बताओ". In Hindi, "मेरे पास एक document / agreement / कागज़ / बिल / चिट्ठी है" (without saying "फ़ोन में", "स्क्रीन पर", "WhatsApp पे", or "इसपे") means a real physical paper in their hand — set "is_about_paper" to true and "app_name" to "", EVEN IF WhatsApp or another app happens to be open on the phone screen! Keep "is_about_paper" false when they are clearly asking about something ON THE PHONE SCREEN (such as "यह न्यूज़ पेपर पढ़ दो", "स्क्रीन पे ये document पढ़ो", "WhatsApp पे जो document आया है", "यह article हिंदी में समझाओ", "यह blog पढ़कर सुनाओ"), or if they want to send or pay something.
- "setting": the setting of the phone that this is about. Always choose one when they want something of the phone switched on or off, or made bigger, smaller, louder, quieter, brighter or darker: "ब्लूटूथ बंद कर दो" is "bluetooth", "हॉटस्पॉट चालू करो" is "hotspot", "टॉर्च जला दो" is "torch", "काली स्क्रीन कर दो" is "dark_mode". Often they only tell you the trouble:
  - The phone does not ring, or too quietly: "ring_volume". It only shakes: "silent_or_vibrate". Another tune for incoming phone calls: "ringtone" (ONLY for phone call ringtone in Settings — NEVER say "in the Clock app" when setting is "ringtone"; changing an alarm's sound/tone inside Clock is "alarms"). Videos, songs or YouTube are too quiet or too loud: "media_volume".
  - The text is too small: "font_size". Everything on the screen is too small: "display_size". The screen is too dark or too bright: "brightness". It turns off too soon: "screen_timeout".
  - The battery empties quickly: "battery_saver". The phone is full: "storage". To be woken or reminded at a time, or to change an alarm's sound/schedule: "alarms". Do not ring at night: "dnd". No internet: "wifi", or "mobile_data" if they say so. The phone in another language: "language". The clock is wrong: "date_time".
  - It is "none" for calling or messaging somebody, for using an app such as Spotify, YouTube Music, Instagram or WhatsApp, for a message or a paper, and for trouble in a call that is running, such as "कैमरा उल्टा हो गया" or "उनकी आवाज़ नहीं आ रही".
- "app_name": the app that they want to open or use, in English as it is called on the phone, such as "Instagram", "WhatsApp", "Spotify", "YouTube Music", "YouTube", "Chrome", "Google", "Rapido", "Camera" or "Clock". It is "Gallery" if they want to look at their photos.
  - ONLY set "app_name" to the currently open app if they actually refer to it ("इसपे", "इसमें", "यहाँ", "ये वीडियो", "इस पेज पे") OR ask for an action inside that app (like reading what is on screen or replying in an open chat).
  - CRITICAL FOR SHARING ("Share X from App A to App B", e.g. "YouTube पे जो गाना बज रहा है वो WhatsApp पे आशु को share करो" or "इस गाने को WhatsApp पे share करो"): ALWAYS set "app_name" to the SOURCE app where the content lives (e.g. "YouTube" or the currently open content app), NEVER the destination messaging app ("WhatsApp")! Sharing on Android always starts from the Share button inside the source app.
  - NEVER default "app_name" to an open social, chat, or taxi app (such as Instagram, WhatsApp, or Rapido) when they ask for a general web, news, newspaper, or article search without naming that app (for example, "Trump के बारे में US के किसी newspaper ने कोई article publish किया है? Search करना" while Instagram is open -> set "app_name" to "Chrome" or "", NEVER "Instagram"!).
  - ALWAYS set "app_name" when they name an app together with a person (for example, "Instagram पे नेहा के मैसेज खोलो" -> "Instagram", "WhatsApp पे रोहन को मैसेज भेजो" -> "WhatsApp").
  - Leave it "" if they mean no certain app, if it is about a physical paper in hand, if something went wrong in a call (such as "कैमरा उल्टा हो गया"), or if they ask what a message on screen means ("यह मैसेज क्या है").
- "search_query": the song, artist, playlist, person/contact name, destination/drop place (ALWAYS extract the destination for ride/taxi/maps apps like Rapido, Uber, Ola, or Google Maps — e.g. "D-Mart", "Neelam Bagh Palace", "Lal Qila"), or topic/item to search for inside the app, if they said it. ALWAYS write person/contact names (e.g. "निहाल" -> "Nihal", "शुभम" -> "Shubham", "प्रिया" -> "Priya"), places, products, news, and general searches in clean English/Latin letters first, because Android contacts and Indian apps are almost always indexed in English (translate time words like "कल" -> "yesterday", "नया/ताज़ा" -> "latest", and drop Hindi fillers like "के बारे में", "अभी", "कुछ"). Only keep Devanagari/Hindi words in "search_query" if they specifically want Hindi-script content (like "भजन", "हनुमान चालीसा हिंदी में", or "हिंदी समाचार"). Otherwise "".
- "hindi_search_query": if "search_query" was transliterated into English from a Hindi/Devanagari word they spoke (such as "निहाल" -> "Nihal"), put only the short original Devanagari search word here (e.g. "निहाल") so Madad can try Hindi ONCE if English finds nothing. Otherwise "".
- "alarm_hour": when "setting" is "alarms" and they stated a specific clock time, the 24-hour clock hour (0 to 23 — e.g. "सुबह 7 बजे" -> 7, "शाम 6:30" -> 18, "रात 10 बजे" -> 22, "सुबह 12 बजे" -> 0, "दोपहर 12 बजे" -> 12). Otherwise -1.
- "alarm_minute": when "setting" is "alarms" and "alarm_hour" >= 0, the minute (0 to 59 — e.g. "7 बजे" -> 0, "7:30" -> 30). Otherwise -1.
- "alarm_days": when "setting" is "alarms" and they asked for a REPEATING schedule (such as "हर रोज़"/"daily" -> all seven days, "weekdays"/"सोमवार से शुक्रवार" -> ["monday","tuesday","wednesday","thursday","friday"], "every Saturday"/"हर शनिवार" -> ["saturday"]), list the names of the days in English. Leave [] for one-time alarms or specific calendar dates.
- "alarm_date": when "setting" is "alarms" and they asked for a specific one-time date or non-repeating upcoming day (e.g. "1 January", "7 January", "Saturday", "परसों"), write the exact upcoming date in English using today's date from context (e.g. "1 January 2027"). Leave "" for simple today/tomorrow next-occurrence or repeating alarms.
- "alarm_change": true if they want something done to an alarm that EXISTS already: give it a name, another time, other days or another sound, switch it on or off, or remove it. Such as "इस alarm का नाम रखो ...", "7 बजे वाला अलार्म हटा दो", "सारे alarm बंद कर दो", or correcting the alarm that the Helper has just set ("हर Tuesday के लिए" right after a one-time alarm). False if they want one more alarm, such as "सुबह 7 बजे का अलार्म लगा दो". If true, "goal" says that an existing alarm is changed, which one by its time and days, and what is different afterwards.
- "alarm_label": when "setting" is "alarms", the name for the alarm or what it is for, in their own words and script ("BP की दवाई का अलार्म लगा दो" -> "BP की दवाई", "इस alarm का नाम रखो पूजा का समय" -> "पूजा का समय"). The time and the day are NEVER a name: "सुबह 7 बजे का अलार्म लगा दो" and "हर Tuesday के लिए" have none, so "".
- "answer_from_earlier": ONLY if they ask what the Helper itself did before (such as "कौन सा alarm लगाया है तुमने?" or "किसको भेजा?") and a Helper line in the earlier requests says it: the answer in one short Hindi sentence, with nothing that is not in that line. If several lines fit, only the LAST of them counts. Otherwise "".
- "message_text": ONLY when they want to send, write, reply, or comment with specific words to someone — write the EXACT message text they dictated, preserving their original words and English phrases verbatim (for example, "आप बहुत अच्छा काम कर रहे हो। Keep it up." or "All the best"), without wrapper words like "उन्हें बोलो कि" or "send a message saying". What they say to YOU is never part of it: if they tell you what to ask or tell somebody ("ये जो message आया है, उससे पूछो कि वो कल कितने बजे आएगा"), write only the message itself, as they would write it to that person ("आप कल कितने बजे आओगे?"). Their "वो" becomes "आप", but their "मैं" stays "मैं" ("उससे पूछो कि मैं कब आऊँ" -> "मैं कब आऊँ?"). ALWAYS "" for unsending, deleting, opening, searching, or reading messages.
- "is_asking_message_meaning": true ONLY if they want you to explain, read out, or check whether an SMS, WhatsApp message, or potential scam on screen is real or a fraud (such as "यह मैसेज क्या कह रहा है", "क्या यह मैसेज सच है", "इस मैसेज में लिखा है स्टोरेज भर गया, सच है?"). ALWAYS false for sending/unsending/opening messages, AND false for general Instagram/YouTube captions, English blogs, news articles, or webpages (use "is_reading_screen_text" for those).
- "is_reading_screen_text": true if they want you to read, translate, summarize, or explain general text, a caption, a title, a post, an English blog, a news article, an e-paper/newspaper, or a webpage in Hindi — either what is already on screen ("ये क्या लिखा हुआ है video के नीचे?", "यह न्यूज़ पेपर पढ़ दो", "आगे पढ़ो") OR after navigating to a post/article ("Instagram पे The Tatva India का latest post खोल के पढ़ के सुनाओ"). ALWAYS false if they only want to open, search, send, or tap something without reading text aloud.
- "play_media": true only if they want to play music, a song, artist, album, or playlist (for example on Spotify or YouTube Music). Otherwise false.
- "needs_other_app": true ONLY if they need words (such as an address) taken from a message in ONE app to enter into a DIFFERENT app (such as "जो address आया है वहाँ Rapido करो"). ALWAYS false if they simply want to open, read, search, or reply to someone's messages in an app (such as "Instagram पे नेहा के मैसेज खोलो" or "WhatsApp पे नेहा के मैसेज दिखाओ").
- "say": one short Hindi sentence in Devanagari script, at most 6 words, that says back what you will now do together, such as "Instagram खोलते हैं।" or "यह मैसेज समझते हैं।". No question, no instructions, and NEVER invent a person's name the user did not say.
- "confirm_say": one short polite Hindi question in Devanagari script, at most 11 words, asking permission before doing this for them, ending with "?", such as "मैं Instagram खोल दूँ?" or "मैं Instagram पर The Tatva India का लेटेस्ट पोस्ट खोलकर पढ़ दूँ?". NEVER invent a person's name the user did not say. Empty "" ONLY if only_going_on is true, or if they only ask to read what is ALREADY open on screen or a paper.`;

/** In the order of Android's numbers for them, which start with 1 for Sunday. */
const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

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
      hindi_search_query: { type: "string" },
      alarm_hour: { type: "integer" },
      alarm_minute: { type: "integer" },
      // As names: with numbers, the model counted from Monday, and Tuesday's alarm was set for Monday.
      alarm_days: { type: "array", items: { type: "string", enum: DAY_NAMES } },
      alarm_date: { type: "string" },
      alarm_change: { type: "boolean" },
      alarm_label: { type: "string" },
      answer_from_earlier: { type: "string" },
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
      "setting", "app_name", "search_query", "hindi_search_query", "alarm_hour", "alarm_minute",
      "alarm_change", "alarm_label", "answer_from_earlier", "message_text", "is_asking_message_meaning", "is_reading_screen_text",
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
    "(?:कागज|कागद|चिट्ठि|चिट्ठी|चिट्टी|पर्च|लेटर|नोटिस|फॉर्म|फार्म|कार्ड|रसीद|दस्तावेज|डॉक्यूमेंट|पेपर|लिफाफ|रिपोर्ट|निमंत्रण|न्योत|प्रिस्क्रिप्शन|" +
    "एग्रीमेंट|अग्रीमेंट|कॉन्ट्रैक्ट|कांट्रैक्ट|करारनाम|इकरारनाम|अनुबंध|समझौत|सर्टिफिकेट|प्रमाणपत्र|वसीयत|हलफनाम|शपथपत्र|स्टांप|स्टाम्प|पॉलिसी|आवेदन)[\\p{L}\\p{M}]*|" +
    "बिल|बिलों|खत|पत्र|" +
    "(?:paper|letter|bill|notice|form|card|receipt|document|prescription|report|slip|envelope|invitation|" +
    "agreement|contract|certificate|affidavit|deed|stamp\\s+paper|policy|application\\s+form)s?" +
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
/**
 * Up to three words may come in between, "मेरे पास यह घर का agreement है", but not where it is: "मेरे पास WhatsApp पर एक document".
 * A bank card or an insurance policy is often not meant as a paper, so for those the model must say so.
 */
const IN_HAND_PAPER = new RegExp(
  `मेरे\\s+पास\\s+(?:(?!(?:पर|पे|में)\\s)[^\\s।,.?!]+\\s+){0,3}?${PAPER_WORD.source.replace(/कार्ड\||card\||\|पॉलिसी|policy\|/g, "")}|हाथ\\s+में`,
  "iu",
);
const ON_PHONE_CUE = /(?:फोन|phone|स्क्रीन|screen)\s+(?:में|पर|पे)(?!\s*(?:नहीं|नही))|इसपे|इस\s+पर|इसमें|\b(?:on\s+(?:my\s+)?phone|on\s+screen|in\s+(?:this\s+)?app)\b/iu;
const READ_OR_EXPLAIN_CUE = /समझ|बता|पढ|डिटेल|detail|हिंदी|hindi|explain|read|translate|क्या\s+लिखा/iu;
const TAKES_PHOTO = /(?:फोटो|फोटू|तस्वीर|photo|picture)\s+(?:फिर\s+से\s+|दोबारा\s+|और\s+)?(?:खींच|खीच|खिंच|ले(?!किन)|लो(?![\p{L}\p{M}])|लीजि|लूं|लूँ|click|क्लिक|(?:भेज|दिखा)(?:ता|ती|ते|ऊं|ऊँ|ूं|ूँ|\s+रह))/iu;
const PHOTO_AGAIN = /(?:फिर\s+से|दोबारा|दुबारा)\s+(?:एक\s+)?(?:फोटो|photo|picture)/iu;
/** They want to take a photo now, and do not mean one that is there already. */
export const wantsNewPhoto = (plainWords: string) => TAKES_PHOTO.test(plainWords) || PHOTO_AGAIN.test(plainWords);
/** All of a paper, and not only what it is about. */
export const WANTS_ALL_OF_PAPER = /(?:पूरा|पूरी|सारा|सारी|सब\s*कुछ|एक[\s-]*एक|विस्तार|डिटेल|detail)[^।?]*?(?:पढ|सुना|बता|समझा|चाहिए)|पढ\S*\s+(?:पूरा|सारा)/iu;
const saysPaper = (text: string) => PAPER_WORD.test(withoutDots(text).replace(DIGITAL_NEWS_TERM_ALL, " "));

/** "कैमरा उल्टा हो गया" is said in a video call. The model took it for a wish to open the camera, which would leave the call. */
const FLIPPED = /उल्ट|उलट|पलट|घूम|घुम|सीधा|सीधी|बदल|शिफ्ट|स्विच|\b(?:flip|revers|upside|switch|shift|turn(?:ed)? around)/iu;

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
  hindi_search_query?: string;
  alarm_hour?: number;
  alarm_minute?: number;
  alarm_days?: string[];
  alarm_date?: string;
  alarm_change?: boolean;
  alarm_label?: string;
  answer_from_earlier?: string;
  message_text?: string;
  is_asking_message_meaning?: boolean;
  is_reading_screen_text?: boolean;
  play_media?: boolean;
  needs_other_app?: boolean;
  say: string;
  confirm_say?: string;
}

const isWhatsApp = (pkg: string) => /whatsapp/i.test(pkg);
const EXPLICIT_WHATSAPP = /whatsapp|व्हाट्सएप|वाट्सएप|व्हाट्सऐप/iu;
export const isDialer = (pkg: string) => /dialer|incallui|contacts|\.phone\b/i.test(pkg);
/** Apps with calls of their own. They open only if they were named, so "video call" never opens the camera. */
const isOtherCallApp = (pkg: string) => /telegram|signal|instagram|facebook\.orca|apps\.tachyon|skype|snapchat/i.test(pkg);
/** Apps that can be launched directly for a call when the person is not in Madad's saved Family list. */
const isCallCapableApp = (pkg: string) => /whatsapp|dialer|phone/i.test(pkg) || isOtherCallApp(pkg);

/** "TR नाम का number ढूँढिए". Without a contact of that name it is a search like any other, such as for a shop's number. */
const WANTS_NUMBER = /(?:number|नंबर|नम्बर|contact|कॉन्टैक्ट|कांटेक्ट)/iu;
/** Said of a number, these want something else done with it than to see it. */
const CHANGES_NUMBER = /\b(?:save|add|delete|remove|block|edit|change|send|share)\b|सेव|जोड|हटा|मिटा|डिलीट|ब्लॉक|बदल|भेज|शेयर/iu;

const TITLE_FIRST = /^(?:dr|mr|mrs|ms|prof|shri|smt|डॉ|डॉक्टर|डाक्टर|श्री|श्रीमती)\.?$/iu;

/**
 * "T.R. Mishra" is "T.R.", and "Leela Mishra" is "Leela". The search of the Phone app finds only names with every
 * word in them, and people are often saved without the surname, or with another word such as "new" or "Airtel".
 */
export function firstNameOf(name: string): string {
  const words = name.trim().split(/\s+/);
  if (words.length < 2 || TITLE_FIRST.test(words[0]!)) return name.trim();
  const isInitial = (word: string) => word.replace(/[^\p{L}]/gu, "").length === 1 && !/\p{M}/u.test(word);
  const initials = words.findIndex((word) => !isInitial(word));
  if (initials === 1 || initials < 0) return name.trim(); // One letter alone says too little.
  return words.slice(0, Math.max(initials, 1)).join(" ");
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

const MONTHS_RE: [number, RegExp][] = [
  [0, /\bjan(?:uary)?\b|जनवरी/iu],
  [1, /\bfeb(?:ruary)?\b|फरवरी/iu],
  [2, /\bmar(?:ch)?\b|मार्च/iu],
  [3, /\bapr(?:il)?\b|अप्रैल/iu],
  [4, /\bmay\b|मई/iu],
  [5, /\bjun(?:e)?\b|जून/iu],
  [6, /\bjul(?:y)?\b|जुलाई/iu],
  [7, /\baug(?:ust)?\b|अगस्त/iu],
  [8, /\bsep(?:t(?:ember)?)?\b|सितंबर|सितम्बर/iu],
  [9, /\boct(?:ober)?\b|अक्टूबर|अक्तूबर/iu],
  [10, /\bnov(?:ember)?\b|नवंबर|नवम्बर/iu],
  [11, /\bdec(?:ember)?\b|दिसंबर|दिसम्बर/iu],
];

/** Android Calendar weekday numbers: 1=Sun, 2=Mon, 3=Tue, 4=Wed, 5=Thu, 6=Fri, 7=Sat. Written without the dots under letters. */
const WEEKDAYS_RE: [number, RegExp][] = [
  [1, /\bsun(?:day)?\b|रविवार|इतवार|संडे|सन्डे/iu],
  [2, /\bmon(?:day)?\b|सोमवार|मंडे|मन्डे/iu],
  [3, /\btue(?:s(?:day)?)?\b|मंगलवार|ट[्]?यू[जस]\s?डे/iu],
  [4, /\bwed(?:nesday)?\b|बुधवार|वेडने?स\s?डे|वेन्सडे/iu],
  [5, /\bthu(?:r(?:s(?:day)?)?)?\b|गुरुवार|गुरूवार|बृहस्पतिवार|वीरवार|थर्स\s?डे/iu],
  [6, /\bfri(?:day)?\b|शुक्रवार|फ्राइ\s?डे|फ्राई\s?डे/iu],
  [7, /\bsat(?:urday)?\b|शनिवार|सै?टर\s?डे|सेटर\s?डे/iu],
];

/** "हर मंगल", "सोम, बुध और शुक्र को". These are names and planets too, so they count only where it is clearly about days. */
const SHORT_DAYS = ["रवि", "सोम", "मंगल", "बुध", "गुरु", "शुक्र", "शनि"];
const SHORT_DAY = SHORT_DAYS.join("|");
const ABOUT_SHORT_DAYS = new RegExp(`हर\\s+(?:${SHORT_DAY})(?![\\p{L}\\p{M}])|(?<![\\p{L}\\p{M}])(?:${SHORT_DAY})\\s+(?:को|के\\s+दिन)(?![\\p{L}\\p{M}])`, "iu");

/** The days of the week that they named, as Android counts them. */
function weekdaysIn(plain: string): number[] {
  const days = WEEKDAYS_RE.filter(([, re]) => re.test(plain)).map(([day]) => day);
  if (ABOUT_SHORT_DAYS.test(plain)) {
    const words = plain.split(/[^\p{L}\p{M}]+/u);
    SHORT_DAYS.forEach((short, i) => words.includes(short) && days.push(i + 1));
  }
  return [...new Set(days)].sort((a, b) => a - b);
}

const DAILY_CUE = /हर\s*(?:रोज|दिन)|रोजाना|प्रतिदिन|डेली|(?<![\p{L}\p{M}])रोज(?![\p{L}\p{M}])|\b(?:daily|every\s*day|everyday)\b/iu;
const WEEKDAYS_CUE = /\bweekdays?\b|सोमवार\s*से\s*शुक्रवार|\bmon(?:day)?\s*(?:to|-)\s*fri(?:day)?\b/iu;
const WEEKENDS_CUE = /\bweekends?\b|शनिवार\s*(?:और|एवं|,)\s*रविवार|\bsat(?:urday)?\s*(?:and|&|,)\s*sun(?:day)?\b/iu;
const REPEAT_CUE = /हर\s+|(?<![\p{L}\p{M}])प्रत्येक(?![\p{L}\p{M}])|\b(?:every|each|repeat(?:ing)?)\b/iu;
const DAY_AFTER_TOMORROW_CUE = /परसों|\bday\s+after\s+tomorrow\b/iu;
const TOMORROW_CUE = /(?<![\p{L}\p{M}])कल(?![\p{L}\p{M}])|\btomorrow\b/iu;
const TODAY_CUE = /(?<![\p{L}\p{M}])आज(?![\p{L}\p{M}])|\btoday\b/iu;

function formatCalendarDate(d: Date): string {
  return `${WEEKDAY_NAMES[d.getDay()]}, ${d.getDate()} ${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
}

function sameCalendarDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** What Android's plain ACTION_SET_ALARM(hour, minute) schedules automatically: today if still ahead, else tomorrow. */
function nextNaturalAlarmDate(hour: number, minute: number, now: Date): Date {
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  if (hour * 60 + minute <= now.getHours() * 60 + now.getMinutes()) {
    target.setDate(target.getDate() + 1);
  }
  return target;
}

/** Parses an explicit calendar date (e.g. "1 January", "7 Jan", "15 फरवरी", "15 तारीख") into the next upcoming Date. */
function parseExplicitCalendarDate(plain: string, now: Date): Date | undefined {
  for (const [monthIndex, monthRe] of MONTHS_RE) {
    const m = monthRe.exec(plain);
    if (!m) continue;
    const before = plain.slice(Math.max(0, m.index - 12), m.index);
    const after = plain.slice(m.index + m[0].length, m.index + m[0].length + 12);
    const dayStr =
      /(\d{1,2})\s*(?:st|nd|rd|th|तारीख)?\s*$/iu.exec(before)?.[1] ??
      /^\s*(?:की\s*)?(\d{1,2})(?:st|nd|rd|th)?\b/iu.exec(after)?.[1];
    if (!dayStr) continue;
    const day = Number(dayStr);
    if (day < 1 || day > 31) continue;
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let candidate = new Date(now.getFullYear(), monthIndex, day);
    if (candidate.getMonth() !== monthIndex) continue; // Invalid date like Feb 31.
    if (candidate < todayStart) candidate = new Date(now.getFullYear() + 1, monthIndex, day);
    if (candidate.getMonth() !== monthIndex) continue;
    return candidate;
  }
  const tarikh = /\b(\d{1,2})\s*(?:तारीख|tarikh)\b/iu.exec(plain);
  if (tarikh) {
    const day = Number(tarikh[1]);
    if (day >= 1 && day <= 31) {
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      let candidate = new Date(now.getFullYear(), now.getMonth(), day);
      if (candidate.getDate() !== day || candidate < todayStart) {
        candidate = new Date(now.getFullYear(), now.getMonth() + 1, day);
      }
      if (candidate.getDate() === day) return candidate;
    }
  }
  return undefined;
}

/**
 * Resolves full alarm schedule (repeating EXTRA_DAYS or specific one-time calendar date) for an alarm time.
 * Explicit calendar dates and non-next-occurrence single weekdays return `date` so Clock's Schedule Alarm UI sets them;
 * daily / repeating weekdays return `days` (1=Sun..7=Sat) for instant native AlarmClock.EXTRA_DAYS.
 */
export function parseAlarmSchedule(
  text: string,
  time: { hour: number; minute: number },
  now = new Date(),
  llmDays?: string[],
  llmDate?: string,
): AlarmSpec {
  const plain = withoutDots(text).normalize("NFC");
  const { hour, minute } = time;
  const natural = nextNaturalAlarmDate(hour, minute, now);

  // 1) Explicit calendar date (e.g. "1 January", "7 January Monday", "15 फरवरी") always takes priority as a one-time date.
  const explicitDate = parseExplicitCalendarDate(plain, now);
  if (explicitDate) {
    return sameCalendarDay(explicitDate, natural)
      ? { hour, minute }
      : { hour, minute, date: formatCalendarDate(explicitDate) };
  }

  // 2) Repeating schedules -> native AlarmClock.EXTRA_DAYS (1=Sun..7=Sat).
  if (DAILY_CUE.test(plain)) return { hour, minute, days: [1, 2, 3, 4, 5, 6, 7] };
  if (WEEKDAYS_CUE.test(plain)) return { hour, minute, days: [2, 3, 4, 5, 6] };
  if (WEEKENDS_CUE.test(plain)) return { hour, minute, days: [1, 7] };

  const mentionedDays = weekdaysIn(plain);
  if (mentionedDays.length >= 2 || (mentionedDays.length === 1 && REPEAT_CUE.test(plain))) {
    return { hour, minute, days: mentionedDays };
  }

  // 3) Single non-repeating weekday (e.g. "Saturday का सुबह 7:30", "Friday का 1 बजे", "Tuesday का 1 बजे").
  if (mentionedDays.length === 1) {
    const jsDay = mentionedDays[0]! - 1; // Calendar (1=Sun..7=Sat) -> JS Date.getDay() (0=Sun..6=Sat).
    let delta = (jsDay - now.getDay() + 7) % 7;
    if (delta === 0 && hour * 60 + minute <= now.getHours() * 60 + now.getMinutes()) delta = 7;
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + delta);
    return sameCalendarDay(target, natural)
      ? { hour, minute }
      : { hour, minute, date: formatCalendarDate(target) };
  }

  // 4) Relative day words ("परसों", "कल", "आज").
  if (DAY_AFTER_TOMORROW_CUE.test(plain)) {
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
    return { hour, minute, date: formatCalendarDate(target) };
  }
  if (TOMORROW_CUE.test(plain)) {
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return sameCalendarDay(target, natural)
      ? { hour, minute }
      : { hour, minute, date: formatCalendarDate(target) };
  }
  if (TODAY_CUE.test(plain)) {
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return sameCalendarDay(target, natural)
      ? { hour, minute }
      : { hour, minute, date: formatCalendarDate(target) };
  }

  // 5) Fallback to LLM-extracted repeat days or date if spoken in an unusual phrasing.
  const validLlmDays = DAY_NAMES.flatMap((name, i) => (Array.isArray(llmDays) && llmDays.includes(name) ? [i + 1] : []));
  if (validLlmDays.length > 0) return { hour, minute, days: validLlmDays };
  const cleanLlmDate = typeof llmDate === "string" ? llmDate.trim() : "";
  if (cleanLlmDate) return { hour, minute, date: cleanLlmDate };

  return { hour, minute };
}

const HINDI_DAYS = ["रविवार", "सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार"];

/** "सुबह 10:45", "शाम 7 बजे" */
function spokenTime({ hour, minute }: AlarmSpec): string {
  const part = hour < 4 ? "रात" : hour < 12 ? "सुबह" : hour < 16 ? "दोपहर" : hour < 20 ? "शाम" : "रात";
  const twelve = hour % 12 || 12;
  return `${part} ${minute ? `${twelve}:${String(minute).padStart(2, "0")}` : `${twelve} बजे`}`;
}

function spokenDays(alarm: AlarmSpec, now: Date): string {
  const days = alarm.days ?? [];
  if (days.length === 7) return "हर रोज़";
  if (days.join() === "2,3,4,5,6") return "सोमवार से शुक्रवार";
  if (days.length) return `हर ${days.map((day) => HINDI_DAYS[day - 1]).join(", ").replace(/, ([^,]+)$/, " और $1")}`;
  return sameCalendarDay(nextNaturalAlarmDate(alarm.hour, alarm.minute, now), now) ? "आज" : "कल";
}

/** Says which alarm was set, so that they hear it if it is the wrong one, and so that a later question can be answered. */
export const alarmIsSet = (alarm: AlarmSpec, now = new Date()) =>
  `${spokenDays(alarm, now)} ${spokenTime(alarm)} का अलार्म लग गया है।${alarm.label ? ` इसका नाम है, ${alarm.label}।` : ""}`;

/** True if the clock shows an alarm for this time, written as "10:45", "7:00 PM" or "19:00". */
export function showsAlarm({ hour, minute, days = [] }: AlarmSpec, { labels }: Screen, onlyWithItsDays = false): boolean {
  const time = new RegExp(`(?<!\\d)0?(?:${hour}|${hour % 12 || 12})[:.]${String(minute).padStart(2, "0")}(?!\\d)`);
  const fitting = labels.filter(({ text, more }) => time.test(asciiDigits(`${text} ${more ?? ""}`)));
  // An older alarm for the same time can be there too, switched off.
  const isOff = ({ role, text, state }: Label) => role === "switch" && (/\((?:off|बंद)\)/iu.test(text) || /^(?:off|बंद)$/iu.test(state ?? ""));
  if (onlyWithItsDays) {
    // The day stands next to the time: "Alarm Friday 4:50 PM". The switch has only the time.
    const daysOf = ({ text, more }: Label) => weekdaysIn(withoutDots(`${text} ${more ?? ""}`).normalize("NFC")).join();
    if (!fitting.some((label) => label.role !== "switch" && daysOf(label) === [...days].sort((a, b) => a - b).join())) return false;
  }
  const switches = fitting.filter(({ role }) => role === "switch");
  return switches.length ? switches.some((label) => !isOff(label)) : fitting.length > 0;
}

const asciiDigits = (text: string) => text.replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966));

/** What is done to an alarm that exists already. The model decides the rest, but with these words it may not make a new one. */
const REMOVES_ALARM = /हटा|मिटा|निकाल|डिलीट|कैंसल|रद्द|बंद|\b(?:delete|remove|cancel|clear|(?:turn|switch)\s*off)\b/iu;
const RENAMES_ALARM = /नाम\s+(?:रख|बदल|दे|दो|कर)|\brename\b/iu;
const SETS_ALARM = /लगा|सेट|जगा|उठा|बना|\b(?:set|create|add|wake)\b/iu;
/** Added to what they want. Switching an alarm off can be undone, so that needs no question. */
export const ONLY_SWITCH_OFF = "Only switch alarms off, never delete one.";
const NO_FURTHER_ALARM = "This is about an alarm that exists already, so do not add one.";
/** Only these words mean that it should be gone for good. "हटा दो" is meant for an alarm that should not ring any more. */
const FOR_GOOD = /मिटा|डिलीट|\bdelete\b|हमेशा\s+के\s+लिए/iu;

/** Words that tell when an alarm rings, or which one is meant. With nothing else in it, that is no name. */
const NO_ALARM_NAME =
  /^(?:\d+|alarms?|अलार्म|a|p|am|pm|m|बजे|बजकर|मिनट|सुबह|सवेरे|शाम|रात|दोपहर|हर|रोज|रोजाना|दिन|आज|कल|परसों|से|के|का|की|को|पर|लिए|वाला|वाले|वाली|सारे|सब|सभी|एक|और|नया|लगा|लगाओ|लगाना|जगा|जगाना|जगाओ|उठा|उठाना|दो|दे|देना|इस|उस|उसी|इसी|यह|ये|वह|वो|वही|every|daily|for|at|the|all|today|tomorrow)$/iu;

/** The model likes to give "सुबह 7 बजे का अलार्म" as a name, although nobody said one. */
function nameOfAlarm(raw: unknown): string {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  const words = asciiDigits(withoutDots(name).normalize("NFC")).split(/[^\p{L}\p{M}\d]+/u).filter(Boolean);
  return words.every((word) => NO_ALARM_NAME.test(word) || SHORT_DAYS.includes(word) || weekdaysIn(word).length > 0) ? "" : name;
}

const ASKS = /क्या|कौन|किस|कब|कितन|कहां|कहाँ|\b(?:what|which|who|when|where)\b/iu;
/**
 * "कौन सा alarm लगाया है तुमने?" asks what was done. Not so "कौन से अलार्म लगे हैं?", which is about all in the phone, and
 * "क्या आप 6 बजे का alarm set कर दोगे?", which wants a new one.
 */
const ASKS_WHICH_ALARM =
  /(?:\balarm\b|अलार्म).*(?:लगाया(?!\s+(?:जा|कर))|(?:\bset\b|सेट)\s+(?:किया(?!\s+जा)|हुआ))|\b(?:which|what)\s+alarm\s+(?:did|have|was)\b/iu;

/** What Madad said after it set an alarm or gave it another name: there is a time in it. */
const TELLS_OF_ALARM = /(?=.*(?:अलार्म|\balarm\b))(?=.*(?:\d[:.]\d\d|\d\s*बजे))/iu;

/**
 * What Madad said when it set the last alarm, or "" if something else was done with an alarm since, or if they ask about
 * another one ("7 बजे वाला"). Then only the clock can tell. The model itself took an older alarm.
 */
function alarmSetLast(plain: string, earlier: Earlier[]): string {
  const last = earlier.findLast(({ asked, answer }) => /अलार्म|\balarms?\b/iu.test(`${asked} ${answer}`))?.answer ?? "";
  if (!TELLS_OF_ALARM.test(last) || REMOVES_ALARM.test(last) || last.includes("?")) return "";
  const told = withoutDots(last).normalize("NFC");
  const numbers = (text: string) => (asciiDigits(text).match(/\d+/g) ?? []).map(Number);
  const isThatOne =
    numbers(plain).every((number) => numbers(told).includes(number)) &&
    weekdaysIn(plain).every((day) => weekdaysIn(told).includes(day));
  return isThatOne ? last : "";
}

/** The model's answer about what was done before must not have a number that was not said then. */
function onlyKnownNumbers(raw: unknown, earlier: Earlier[]): string {
  const answer = typeof raw === "string" ? raw.trim() : "";
  const known = new Set(asciiDigits(listed(earlier)).match(/\d+/g));
  return (asciiDigits(answer).match(/\d+/g) ?? []).every((number) => known.has(number)) ? answer : "";
}

/** Parses an explicit Hindi/English alarm clock time (e.g. "सुबह 7 बजे", "शाम 6:30", "7:15 AM") into 24-hour { hour, minute }. */
export function parseAlarmTime(text: string): { hour: number; minute: number } | undefined {
  const plain = withoutDots(text).normalize("NFC");
  const isMorning = /सुबह|सवेरे|भोर|\bam\b|\ba\.m\./iu.test(plain);
  const isEvening = /शाम|संध्या|रात|दोपहर|\bpm\b|\bp\.m\./iu.test(plain);
  const m = /\b([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:बजे|am|a\.m\.|pm|p\.m\.)/iu.exec(plain)
    ?? /(?:सुबह|सवेरे|शाम|रात|दोपहर)\s*(?:के\s*)?([01]?\d|2[0-3])(?::([0-5]\d))?/iu.exec(plain);
  if (!m) return undefined;
  let hour = Number(m[1]);
  const minute = m[2] !== undefined ? Number(m[2]) : 0;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined;
  if (hour <= 12) {
    if (isEvening && !isMorning) {
      if (hour < 12) hour += 12;
    } else if (isMorning && !isEvening) {
      if (hour === 12) hour = 0;
    } else if (hour > 0 && hour <= 12 && !/\b(?:[01]\d|2[0-3]):[0-5]\d\b/.test(plain)) {
      // Bare "7 बजे" without AM/PM or 24h notation is ambiguous (7 AM vs 7 PM) -> let UI or LLM decide.
      return undefined;
    }
  }
  return { hour, minute };
}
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
export function mentionsApp(text: string, app: string, appName: string): boolean {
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

const TELLS_TO = /(?<![\p{L}\p{M}])(?:पूछ|बोल|कह|बता|लिख)\S*(?:\s+(?:दो|दे|दीजिए|लो|कर))?\s+(?:कि|की)\s+(\S.*)$/su;

/** The model sometimes takes all that they said for the message: "उससे पूछो कि कब आओगे" instead of "कब आओगे". */
export function onlyTheMessage(message: string, said: string): string {
  const inside = message.length >= said.trim().length * 0.8 ? TELLS_TO.exec(message)?.[1]?.trim() : "";
  return inside || message;
}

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
        dialPerson: "",
        findContact: null,
        askWhich: [],
        askWhichApp: [],
        aboutPaper: false,
        paperBefore: "",
        setting: "",
        changesAlarm: false,
        alarmLabel: "",
        answer: "",
        openSetting: "",
        openApp: plainOpen.app,
        targetApp: plainOpen.app,
        targetAppName: plainOpen.name,
        searchQuery: "",
        fallbackQuery: "",
        vehicle: "",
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
  const todayNow = `\nCurrent local date & time: ${formatCalendarDate(new Date())}, ${String(new Date().getHours()).padStart(2, "0")}:${String(new Date().getMinutes()).padStart(2, "0")}`;
  const raw = await askTwice(async () => {
    const reply = (await chatJson({
      model: config.stepModel,
      system: SYSTEM,
      user: `${earlier.length ? goesOnWith(earlier) : ""}Conversation:\n${talk}${openNow}${todayNow}`,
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
  // "Instagram पे आशु को video call करो" is a call there, even if Ashu is saved with a number for WhatsApp.
  const namesCallApp = isOtherCallApp(matchedApp) && mentionsApp(lastWords, matchedApp, appName);
  const explicitOtherApp =
    matchedApp !== "" && !isWhatsApp(matchedApp) &&
    (raw.call === "none" ? !needsOtherApp || isOtherChatApp(matchedApp) : namesCallApp);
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
  // "मैं फिर से photo खींचता हूँ", after a photo that Madad could not read. The model opened the camera app for that.
  // Without a photo, "पूरा पढ़ के बताओ" needs one too, because the text of the paper is not kept.
  const lastAsked = [earlier.at(-1)?.asked ?? "", ...turns.slice(0, -1).filter(({ who }) => who === "user").map(({ text }) => text)].join(" । ");
  const wantsPhotoAgain = TAKES_PHOTO.test(plainLastWords) || PHOTO_AGAIN.test(plainLastWords) || WANTS_ALL_OF_PAPER.test(plainLastWords);
  const paperBefore =
    !isCall && wantsPhotoAgain && saysPaper(lastAsked) && !saysPaper(lastWords) &&
    !ON_PHONE_CUE.test(plainLastWords) && !ON_PHONE_CUE.test(withoutDots(lastAsked).normalize("NFC"))
      ? lastAsked
      : "";
  const aboutPaper = paperBefore !== "" ||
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
  const rawHindiQuery = typeof raw.hindi_search_query === "string" ? raw.hindi_search_query.replace(/\s+/g, " ").trim() : "";
  const hasLatin = (s: string) => /[A-Za-z]/.test(s);
  const hasDevanagari = (s: string) => /[\u0900-\u097F]/.test(s);
  // Capture at most one Devanagari fallback when searchQuery is English/Latin (e.g. "Nihal" -> fallback "निहाल").
  const inferredWhoFallback =
    !rawHindiQuery && searchQuery && hasLatin(searchQuery) && raw.is_about_person && hasDevanagari(raw.who)
      ? raw.who.trim()
      : "";
  const candidateFallback = rawHindiQuery || inferredWhoFallback;
  const fallbackQuery =
    candidateFallback && hasDevanagari(candidateFallback) && candidateFallback.toLowerCase() !== searchQuery.toLowerCase()
      ? candidateFallback
      : "";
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
  let effectiveAppName = hijackedByOpenApp ? "" : appName;
  let effectiveMatchedApp = hijackedByOpenApp ? "" : matchedApp;
  // Cross-app Share routing: "Share X from YouTube (or current video/post) to WhatsApp" MUST open/stay in the SOURCE app
  // where the Share button lives, never jump to the destination messaging app (WhatsApp) first.
  const isCrossAppShare = Boolean(isNew && raw.call === "none" && SHARE_CUE.test(plainLastWords) && device);
  let shareSourceOverride = false;
  if (isCrossAppShare && (!effectiveMatchedApp || isMessaging(effectiveMatchedApp))) {
    const namedSource = device!.installedApps.find(
      ({ app, name }) => !isMessaging(app) && mentionsApp(lastWords, app, name),
    );
    const openSource =
      !namedSource &&
      screen?.app &&
      !isMessaging(screen.app) &&
      !/launcher|home|systemui/i.test(screen.app) &&
      CURRENT_CONTENT_CUE.test(plainLastWords)
        ? { app: screen.app, name: screen.appName }
        : undefined;
    const source = namedSource ?? openSource;
    if (source) {
      effectiveMatchedApp = source.app;
      effectiveAppName = source.name;
      shareSourceOverride = true;
    }
  }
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
  let setting: SettingTopic | "" = !isNonSetting && isSettingTopic(raw.setting) ? raw.setting : "";
  // Prevent Sound Settings vs Clock contradiction: if the goal or open Clock screen is about an alarm tone/sound
  // (not explicitly the incoming phone ringtone), stay in Clock ("alarms") instead of jumping to Phone Sound Settings.
  const isClockScreen = Boolean(screen?.app && /clock|alarm/i.test(screen.app));
  const explicitPhoneRingtone = /\bphone\s*ringtone\b|फ़ोन\s+की\s+(?:रिंगटोन|घंटी)|कॉल\s+की\s+(?:रिंगटोन|घंटी)/iu.test(plainLastWords);
  if (setting === "ringtone" && !explicitPhoneRingtone && (/\b(?:clock|alarm)\b|अलार्म/iu.test(raw.goal) || isClockScreen)) {
    setting = "alarms";
  }
  // Now and then the model takes "इस alarm का नाम रखो" for any task in the Clock app.
  if (
    !isNonSetting && !setting && /\balarms?\b|अलार्म/iu.test(plainLastWords) &&
    (raw.alarm_change === true || REMOVES_ALARM.test(plainLastWords) || RENAMES_ALARM.test(plainLastWords))
  ) {
    setting = "alarms";
  }
  // The model takes this question for a wish now and then: "Change the existing alarm to every Friday".
  const asksWhichAlarm = ASKS.test(plainLastWords) && ASKS_WHICH_ALARM.test(plainLastWords);
  if (asksWhichAlarm) setting = "alarms";
  const rawAlarmHour = typeof raw.alarm_hour === "number" && Number.isInteger(raw.alarm_hour) && raw.alarm_hour >= 0 && raw.alarm_hour <= 23 ? raw.alarm_hour : -1;
  const rawAlarmMin = typeof raw.alarm_minute === "number" && Number.isInteger(raw.alarm_minute) && raw.alarm_minute >= 0 && raw.alarm_minute <= 59 ? raw.alarm_minute : 0;
  const baseAlarmTime =
    setting === "alarms"
      ? rawAlarmHour >= 0
        ? { hour: rawAlarmHour, minute: rawAlarmMin }
        : parseAlarmTime(lastWords)
      : undefined;
  const removesAlarm = setting === "alarms" && !asksWhichAlarm && REMOVES_ALARM.test(plainLastWords) && !SETS_ALARM.test(plainLastWords);
  const changesAlarm =
    setting === "alarms" && !asksWhichAlarm && (raw.alarm_change === true || removesAlarm || (RENAMES_ALARM.test(plainLastWords) && !SETS_ALARM.test(plainLastWords)));
  const alarmLabel = setting === "alarms" && !asksWhichAlarm ? nameOfAlarm(raw.alarm_label) : "";
  const alarmTime =
    baseAlarmTime && !changesAlarm && !asksWhichAlarm
      ? { ...parseAlarmSchedule(lastWords, baseAlarmTime, new Date(), raw.alarm_days, raw.alarm_date), ...(alarmLabel && { label: alarmLabel }) }
      : undefined;
  const answer = asksWhichAlarm
    ? alarmSetLast(plainLastWords, earlier)
    : earlier.length && setting !== "alarms" && ASKS.test(plainLastWords)
      ? onlyKnownNumbers(raw.answer_from_earlier, earlier)
      : "";
  // Calling channel policy:
  // - Video call OR explicit WhatsApp voice call -> WhatsApp (open_chat for saved family, WhatsApp app otherwise).
  // - Plain voice call / "normal call" -> Normal Phone Dialer (dial for saved family via ACTION_DIAL, Phone app otherwise).
  const explicitWhatsAppCall =
    (raw.call === "video" && !namesCallApp) ||
    (raw.call === "voice" &&
      (isWhatsApp(effectiveMatchedApp) ||
        EXPLICIT_WHATSAPP.test(plainLastWords) ||
        (Boolean(screen?.app) && isWhatsApp(screen!.app) && REFERS_OPEN_APP.test(plainLastWords))));
  const wantsNormalCall = raw.call === "voice" && !explicitWhatsAppCall && !namesCallApp;
  const dialPerson = isNew && saved !== "" && wantsNormalCall ? saved : "";
  const chatWith = isNew && saved !== "" && !dialPerson && !shareSourceOverride ? saved : "";
  // Allow opening an explicitly named app for non-call tasks, AND allow opening a calling/messaging app
  // (e.g. WhatsApp or Phone dialer) when calling someone not saved in Madad's Family contacts (never Camera/unrelated apps).
  const dialerFallbackApp =
    isNew && wantsNormalCall && !dialPerson && !effectiveMatchedApp && device
      ? matchInstalledApp("Phone", device.installedApps)
      : "";
  // Somebody whom only the phone's own contacts know. The search of the Phone app needs every word of a name to fit.
  const inPhoneApp = effectiveMatchedApp === "" || isDialer(effectiveMatchedApp);
  const callsContact = isCall && !raw.is_group && wantsNormalCall && !saved && !different.length && inPhoneApp;
  const wantsNumber =
    raw.call === "none" && !saved && !different.length && !aboutPaper && !setting && !wantsReadAnything && raw.play_media !== true &&
    !(raw.message_text ?? "").trim() && !CHANGES_NUMBER.test(plainLastWords) &&
    inPhoneApp && (searchQuery !== "" || who !== "") && (WANTS_NUMBER.test(plainLastWords) || isDialer(effectiveMatchedApp));
  const contactNames = [...new Set([searchQuery, fallbackQuery, raw.who.trim()].filter((name) => /\p{L}/u.test(name)))];
  const findContact = isNew && (callsContact || wantsNumber) && contactNames.length ? { names: contactNames, wantsNumber } : null;
  const mayOpenApp =
    !chatWith &&
    !dialPerson &&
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
  // When the user asks to book a cab/auto/bike/ride without naming a specific app, route directly if 1 ride app
  // is installed on this phone, or ask which ride app to use if multiple (e.g. Rapido + Uber) are installed.
  const latestVehicle = vehicleIn(turns.findLast(({ who, text }) => who === "user" && vehiclesIn(text).length > 0)?.text ?? "");
  const inRideApp = Boolean(screen?.app && RIDE_APP.test(screen.app));
  const wantsGenericRide =
    isNew &&
    mayOpenApp &&
    !initialOpen.openSetting &&
    !initialOpen.openApp &&
    !chromeApp &&
    !dialerFallbackApp &&
    !effectiveMatchedApp &&
    !inRideApp &&
    raw.call === "none" &&
    !raw.is_about_person &&
    Boolean(device) &&
    RIDE_BOOK_CUE.test(plainLastWords) &&
    (latestVehicle !== "" || /\b(?:cab|taxi|auto|ride)\b|गाडी|गाड़ी|कैब|टैक्सी|ऑटो/iu.test(plainLastWords));
  const installedRideApps = wantsGenericRide ? device!.installedApps.filter(({ app }) => RIDE_APP.test(app)) : [];
  const rideFallbackApp = installedRideApps.length === 1 ? installedRideApps[0]!.app : "";
  const askWhichApp = installedRideApps.length > 1 ? installedRideApps.map(({ name }) => name) : [];
  const openApp = initialOpen.openApp || chromeApp || dialerFallbackApp || rideFallbackApp;
  const dialerPkg = dialPerson && device ? matchInstalledApp("Phone", device.installedApps) : "";
  const targetApp = openApp || (mayOpenApp ? effectiveMatchedApp : "") || (chatWith ? "com.whatsapp" : "") || dialerPkg || (screen && !setting && !aboutPaper ? screen.app : "");
  const targetAppName = device?.installedApps.find(({ app }) => app === targetApp)?.name ?? (chatWith ? "WhatsApp" : dialPerson ? "Phone" : screen?.app === targetApp ? screen.appName : "");
  const rawMessageText = onlyTheMessage(typeof raw.message_text === "string" ? raw.message_text.replace(/\s+/g, " ").trim() : "", lastWords);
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
      : asksWhichAlarm
      ? "Look in the Clock app and tell them which alarms are on, with their days, times and names. Change nothing."
      : removesAlarm && !FOR_GOOD.test(plainLastWords)
      ? `${raw.goal.trim().replace(/\b(?:delete|remove|clear|cancel)\b/gi, "Turn off")} ${ONLY_SWITCH_OFF}`
      : changesAlarm
      ? `${raw.goal.trim()} ${NO_FURTHER_ALARM}`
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
    dialPerson,
    findContact,
    askWhich: isNew && different.length > 1 ? different : [],
    askWhichApp,
    aboutPaper,
    paperBefore,
    setting,
    ...(alarmTime && { alarmTime }),
    changesAlarm,
    alarmLabel,
    answer,
    openSetting,
    openApp,
    targetApp,
    targetAppName,
    searchQuery: setting === "alarms" ? "" : callsContact ? firstNameOf(searchQuery) : searchQuery, // The name of an alarm is nothing to search for.
    fallbackQuery: setting === "alarms" ? "" : callsContact ? firstNameOf(fallbackQuery) : fallbackQuery,
    // The newest words with a vehicle in them count, also if they name two and so leave it open.
    vehicle: latestVehicle,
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
  console.log(`  understood: ${request.isNew ? "" : "(same task) "}${request.goal}${request.chatWith ? " [open chat]" : ""}${request.dialPerson ? " [dial]" : ""}${findContact ? ` [contact${findContact.wantsNumber ? "'s number" : ""}: ${findContact.names.join(" / ")}]` : ""}${request.aboutPaper ? " [paper]" : ""}${setting ? ` [${setting}]` : ""}${alarmTime ? ` [alarm ${String(alarmTime.hour).padStart(2, "0")}:${String(alarmTime.minute).padStart(2, "0")}${alarmTime.days?.length ? ` days=${alarmTime.days.join(",")}` : ""}${alarmTime.date ? ` date=${alarmTime.date}` : ""}${alarmTime.label ? ` "${alarmTime.label}"` : ""}]` : ""}${changesAlarm ? " [change alarm]" : ""}${answer ? " [answer]" : ""}${openSetting || openApp ? ` [open ${openSetting || openApp}]` : ""}${searchQuery ? ` [query: ${searchQuery}]` : ""}${fallbackQuery ? ` [hi-fallback: ${fallbackQuery}]` : ""}${messageText ? ` [msg: ${messageText}]` : ""}${request.asksMessageMeaning ? " [explain sms]" : ""}${request.readsScreenText ? " [read screen]" : ""}${request.readAfterNavigate ? " [nav+read]" : ""}${request.askWhich.length ? " [ask which]" : ""}`);
  return request;
}
