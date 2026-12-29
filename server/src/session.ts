import { whatItGoesOnWith } from "./earlier.ts";
import { COPY_BUTTON, type Errand, errandFor, findWords, isMessaging, isWritable, mayNeedWords, opensMessagesDirectly, type Plan, planErrand, wantsToStop, yesOrNo } from "./errand.ts";
import { checkActionGate } from "./gate.ts";
import { type Named, newWords, whoFits, withoutDots } from "./names.ts";
import { type Detail, explainPaper, type Lack, paperLanguage, readPaper } from "./paper.ts";
import type { AutoAction, ClientMessage, DeviceContext, DeviceState, Earlier, Label, Offer, Screen, ServerMessage, SwipeDirection } from "./protocol.ts";
import { record } from "./recordings.ts";
import { alarmIsSet, type AlarmSpec, isDialer, matchPlainOpenAppUtterance, mentionsApp, ONLY_SWITCH_OFF, READ_MORE_CUE, type Request, showsAlarm, understand, WANTS_ALL_OF_PAPER, wantsNewPhoto } from "./request.ts";
import { synthesize, transcribe, transcribeForNames } from "./sarvam.ts";
import { actsOnMessage, asksWhatItMeans, explainMessage, explainScreenText, extractPageText, isBrowserOrNewsApp, isInPicture, isPhotoApp, wantsLinkOpened, newestMessages, stopReply, withoutButtons } from "./sms.ts";
import { type Check, checkMessage } from "./scam.ts";
import { type Decision, decide, detectScreenBlocker, isChatComposeLabel, isInCall, mayBeCall, placeSound, type Question, RIDE_APP, titlesOf, topOf, type Turn, type Vehicle, vehiclesIn } from "./steps.ts";

/** Enough to remember the task without sending an ever longer prompt. */
const MAX_TURNS = 24;

/**
 * Maximum autonomous actions in one task before asking whether to go on. Loops are caught earlier, by what repeats, so
 * this is only for long tasks. Switching off eight alarms took 12, and so did sharing a video.
 */
const MAX_AUTO_STEPS = 20;
/** The phone itself tries several ways to write each time. After this many failures they are asked to write it. */
const MAX_FAILED_WRITINGS = 2;

/** How often in a row the model may want to press something that is not there, before Madad says that it cannot. */
const MAX_LOST_TARGETS = 2;
/** How far Madad goes down a list of alarms to find the one that it just set. */
const MAX_ALARM_PAGES = 8;

/** Number of recent autonomous steps tracked to detect multi-step cycles (e.g. A -> B -> A). */
const MAX_RECENT_AUTO = 12;

/** Maximum consecutive swipes before stopping to avoid endless chat/list scrolling. */
const MAX_CONSECUTIVE_SWIPES = 3;

const filledIn = (name: string) => `Opened the Phone app with the number of ${name}`;

const SIZE_NOT_CHANGED = "अक्षर अभी भी पहले जितने ही हैं। मुझसे यह बदला नहीं गया।";

/** The slider for the size of the text. Beside it can be one for the whole display. */
const textSlider = ({ labels }: Screen): Label | undefined => {
  const sliders = labels.filter(({ range }) => range);
  return sliders.find(({ text }) => /font|text|फॉन्ट|टेक्स्ट|अक्षर/iu.test(withoutDots(text))) ?? (sliders.length === 1 ? sliders[0] : undefined);
};

/** In the settings and the clock a swipe moves less than a page, and there is an end to the list. */
const MAX_SWIPES_IN_SETTINGS = 6;

/** Maximum consecutive autonomous wait turns before forcing an action or asking the user. */
const MAX_CONSECUTIVE_WAITS = 3;

const HAS_DEVANAGARI = /\p{Script=Devanagari}/u;
const HAS_LATIN = /[a-z]/i;
const SAVE_OR_PERMISSION_BTN = /^(?:save|ok|allow|सेव|अनुमति दें)$/iu;

function formatAlarmTime({ hour, minute }: { hour: number; minute: number }): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** Action-scoped key for repeat and multi-step cycle detection (ignores irrelevant schema fields like direction on tap). */
function autoStepKey(decision: Decision, item: Label | undefined): string {
  const target = item ? nameOf(item) : 0;
  if (decision.action === "type") return `type:${target}:${(decision.write ?? "").trim().toLowerCase()}`;
  if (decision.action === "swipe") return `swipe:${decision.direction ?? "up"}`;
  if (decision.action === "slide") return `slide:${target}:${decision.direction ?? "right"}:${decision.percent ?? ""}`;
  return `${decision.action}:${target}`;
}

function blockerPrompt(blocker: string): string {
  if (/service|deliver|unavailable|outside|area|उपलब्ध नहीं|सेवा नहीं/iu.test(blocker)) {
    return "ऐप बता रहा है कि यह लोकेशन अभी उपलब्ध नहीं है। क्या कोई दूसरी जगह बताइए?";
  }
  if (/no result|not found|couldn'?t find|no chat|कोई परिणाम नहीं|नहीं मिला/iu.test(blocker)) {
    return "यह नाम या जगह यहाँ नहीं मिल रही। क्या कोई और नाम या स्पेलिंग बताइए?";
  }
  if (blocker) {
    return "ऐप में रुकावट आ रही है और यह आगे नहीं बढ़ पा रहा। क्या कुछ और आज़माना है?";
  }
  return "यह कदम बार-बार वही आ रहा है। कृपया बताइए आगे क्या करना है?";
}

/** Words indicating the user explicitly asked to scroll or look at older items. */
const WANTS_SCROLL = /स्क्रॉल|scroll|पुराने|पुरानी|older|earlier|नीचे जाओ|ऊपर जाओ/iu;

/** Music apps that support direct MEDIA_PLAY_FROM_SEARCH intents. */
const isMusicApp = (pkg: string) => /spotify|youtube\.music/i.test(pkg);

/** App locker / biometric / PIN prompts that block opening an app. */
const APP_LOCKER_PKG = /applock|biometric|keyguard|securitycenter|safecenter|guardprovider/i;
const LOCK_PROMPT =
  /\b(?:verify (?:your )?(?:identity|it'?s you)|use (?:pin|pattern|password|passcode)|enter (?:pin|pattern|password|passcode)|draw (?:your )?pattern|touch (?:the )?fingerprint|unlock (?:app|with)|app lock(?:er)?|confirm your (?:pin|pattern|password)|fingerprint)\b|फ़िंगरप्रिंट|अनलॉक|पिन डालें|पैटर्न डालें|पासवर्ड डालें/iu;
const APP_LOCKER_SAY = "आपको ऐप अनलॉक करना होगा, फिर मुझे वापस दबाइएगा, मैं वापस काम पर लग जाऊँगा।";
const PICK_TEXT_SAY = "जो लिखा हुआ पढ़वाना है, उस पर उँगली से दबाइए।";
const LINK_IN_TEXT = /https?:\/\/|\bwww\.|\b[a-z0-9-]+\.[a-z]{2,}\/\S/i;

/** "बोलिए" stands on Madad's own card. Alone, and with nothing asked, none of these is a wish. */
const JUST_CALLING = /^(?:बोलिए|बोलिये|बोलो|हेलो|हैलो|हलो|हेल्लो|hello|सुनो|सुनिए|सुनिये)$/iu;
/** Pure single-letter / hesitation filler sounds from an accidental mic tap (never valid yes/no answers). */
const FILLER_ONLY = /^(?:अ+|आ+|इ+|उ+|ए+|ओ+|उम+|अम+|हम+|हम्म+|umm?|uhh?|err?|hmm?)$/iu;
export function isFillerNoise(text: string): boolean {
  const letters = text.replace(/[^\p{L}\p{M}\p{N}]+/gu, "").trim();
  if (!letters) return true;
  if (FILLER_ONLY.test(letters) || JUST_CALLING.test(letters)) return true;
  // Single Devanagari/Latin character without vowel/word meaning (e.g. "अ.", "a.")
  return [...letters].length <= 1;
}

/**
 * True when the screen is an app-locker / pattern / PIN / password / biometric gate blocking an app.
 * Messaging apps are excluded from the text-only check so scam SMS messages still go to the fraud check.
 */
export function isAppLockerScreen(screen: Screen): boolean {
  if (APP_LOCKER_PKG.test(screen.app)) {
    return screen.labels.some(({ text }) => LOCK_PROMPT.test(text) || /\b(?:pin|pattern|password|unlock)\b/i.test(text));
  }
  if (isMessaging(screen.app) || screen.labels.length > 25) return false;
  return screen.labels.some(({ text }) => LOCK_PROMPT.test(text));
}

/** The same step is given again, more simply, if the screen keeps changing for this long without progress. */
const SAY_AGAIN_AFTER_MS = 8_000;

/** After this many photos that cannot be used, somebody else should read the paper to them. */
const MAX_PHOTOS = 3;
/** After this many, what could be read of a poor photo is told, with what is missing in it. */
const PHOTOS_FOR_POOR = 2;

const TAKE_PHOTO = "कागज़ की फ़ोटो लेते हैं। कागज़ मेज़ पर रखिए। जब पूरा कागज़ दिखे, तब नीचे का बड़ा सफ़ेद बटन दबाइए।";
/** Often the paper was only a small part of the photo. */
const TAKE_ANOTHER = "फ़ोटो साफ़ नहीं आई। फ़ोन कागज़ के थोड़ा पास लाइए, और बिना हिलाए फिर से वही बटन दबाइए।";
/** From this many words on, there is more on a paper than was told. */
const LONG_PAPER = 60;
const SEND_BUTTON = /^(?:send|भेजें|भेजिए|भेजो)$/i;
const HEAR_ALL = "पूरा पढ़कर सुनाऊँ?";
const PICTURE_NOT_CLEAR = "इस तस्वीर के अक्षर मुझसे ठीक से नहीं पढ़े जा रहे। जो हिस्सा सुनना है, उसे दो उँगलियों से बड़ा कीजिए, और फिर से बोलिए। कागज़ पास में हो, तो बोलिए, कागज़ की फ़ोटो लो।";
const NO_CLEAR_PHOTO = "फ़ोटो साफ़ नहीं आ रही, इसलिए मैं यह कागज़ नहीं पढ़ सकता। घर में किसी से पढ़वा लीजिए।";

const PAPER_LEFT = "ठीक है, यह कागज़ रहने देते हैं।";

/**
 * "कैमरा बंद करो" or "रहने दो". The model takes this for the same task, and then the camera would open again.
 * Written without the dots under letters.
 */
const ENOUGH = new RegExp(
  "बंद\\s+(?:कर\\s+)?(?:करो|करिए|कीजिए|करना|दो|दीजिए)|रहने\\s+(?:दो|दीजिए)|छोडो|छोडिए|छोड\\s+(?:दो|दीजिए)|" +
    "(?:नहीं|मत)\\s+(?:पढना|पढाना|पढो|पढिए|लेनी|लेना|खींचनी|खींचना|खींचो|चाहिए)|(?:पढना|पढाना|लेनी|खींचनी)\\s+नहीं|" +
    "\\b(?:stop|cancel|close)\\b",
  "iu",
);

const STOPPED = "ठीक है, रुक गया।";
const COSTS_MONEY = "यहाँ पैसे वाला विकल्प आ रहा है, इसलिए मैंने उसे नहीं दबाया।";

/**
 * "1080p Premium", "Try it free", "Upgrade". Behind these is a page to pay, which nobody asked for. Only short names,
 * because the title of a video can have such words too.
 */
const PAID_OFFER = /\bpremium\b|प्रीमियम|\btry (?:it |.{0,20} )?(?:for )?free\b|\bfree trial\b|^upgrade\b|मुफ़्त\s+(?:में\s+)?आज़मा/iu;
const isPaidOffer = (item: Label | undefined) =>
  Boolean(
    item &&
      ((item.text.length <= 40 && PAID_OFFER.test(item.text)) ||
        // "1080p" with "Premium • Enhanced bitrate" under it. Under a video stands the name of a channel, which can be any word.
        (/^\d{3,4}p\b/i.test(item.text.trim()) && PAID_OFFER.test(item.more ?? ""))),
  );

const isClock = ({ app }: Screen) => /clock|alarm/i.test(app);

/** An alarm in the list that is on, such as "05:30 alarm (on)". */
const isAlarmOn = (item: Label | undefined, screen: Screen) =>
  Boolean(item?.role === "switch" && isClock(screen) && (/\((?:on|चालू)\)/iu.test(item.text) || /^(?:on|चालू)$/iu.test(item.state ?? "")));

const WHERE_IS_IT = "वह किसमें आया है, WhatsApp में या मैसेज में?";
const ALL_RIGHT = "ठीक है, रहने देते हैं।";

/** What Madad asked to do itself, until they answer. */
interface Asked {
  kind: "task" | "risky" | "errand" | "paper";
  /** The box to write in, if it is on the screen. */
  box?: Label;
  /** True if the app that needs the words is opened after a yes. */
  opensApp: boolean;
}

/** First entry action for an autonomous task. */
interface PendingTask {
  dialPerson: string;
  openChat: string;
  openSetting: string;
  openApp: string;
  openAppName: string;
  /** True if they named that app themselves during a call. Then it may be opened, although that leaves the call's screen. */
  evenInCall: boolean;
  playMedia?: { app: string; query: string; appName: string };
  alarmTime?: AlarmSpec;
}

/** Whom Madad looks for in the phone's own contacts, until it is clear who that is. */
interface ContactWish {
  who: string;
  /** They only want to see the number. Then Madad offers the call. */
  wantsNumber: boolean;
  /** What to do instead if nobody is saved like that, because the number of a shop is a search like any other. */
  otherwise?: PendingTask;
  /** Their whole sentence, as it was heard first. */
  said: string;
  /** True once their words were listened to again, which is done only once. */
  heardAgain?: boolean;
  /** Set while the phone looks for what was heard then: the names that had only sounded alike before that. */
  similar?: string[];
}

const ORDINALS = [/^(?:पहला|पहले|पहली|first|1)$/iu, /^(?:दूसरा|दूसरे|दूसरी|second|2)$/iu, /^(?:तीसरा|तीसरे|तीसरी|third|last|आखिरी|3)$/iu];

/** Which of the [choices] they mean, or "" if their words do not tell. "तीसरा" does not mean the last of two. */
export function chosenOf(text: string, choices: string[]): string {
  if (choices.length === 1 && yesOrNo(text)) return choices[0]!;
  const words = withoutDots(text).normalize("NFC").split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  const nth = ORDINALS.findIndex((ordinal) => words.some((word) => ordinal.test(word)));
  if (nth >= 0 && choices[nth]) return choices[nth];
  // Two people with one name are told apart by the end of their number.
  const byNumber = choices.filter((name) => words.some((word) => /^\d{2,}$/.test(word) && new RegExp(`\\D${word}\\D*$`).test(name)));
  if (byNumber.length === 1) return byNumber[0]!;
  const fitting = whoFits(text, choices.map((name) => ({ name })));
  return fitting.length === 1 ? fitting[0]! : "";
}

const eitherOf = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} या ${names.at(-1)}` : names[0] ?? "");

/** The home screen, where a task in the settings has lost its way. */
const isHomeScreen = ({ app }: Screen) => /launcher|\.home\b|quickstep/i.test(app);

/** Android's own question whether an app may use the camera and so on. Whether to allow that is always left to them. */
export const isPermissionQuestion = ({ app }: Screen) => /permissioncontroller|packageinstaller|com\.lbe\.security/i.test(app);
const ALLOWS = /^(?:while using the app|allow|allow all|allow all the time|allow only while using the app|allow full access|only this time|अनुमति दें|ऐप(?:्लिकेशन)? (?:का )?इस्तेमाल करते समय.*|सिर्फ़ इस बार.*)$/iu;
const NAMES_A_BUTTON = /["“”'‘’][^"“”'‘’]{2,40}["“”'‘’]|\b(?:allow|while using|only this time)\b/i;
const ON_PERMISSION_QUESTION =
  `This is Android's own question whether an app may use something of the phone. Madad must never press anything here, because that is their choice. ` +
  `Use kind="ask", target=0, and say in one or two short Hindi sentences: which app asks for what (such as कैमरा or माइक), and which button to press if they want that. ` +
  `Write the button's words exactly as they stand in the picture, between “ and ”, such as “While using the app”.`;

/** Risky action bound to the exact app and UI item shown under the orange ring when asking permission. */
const DELETE_BUTTON = /\b(?:delete|remove)\b|मिटा|हटा|डिलीट/iu;

interface PendingRisky {
  decision: Decision;
  app: string;
  item?: Label;
}

/** In a call these words are about the call itself: "कैमरा उल्टा है", "फ़ोन की आवाज़ कम है". */
const PART_OF_A_CALL = /camera|dialer|phone|telecom|incallui|contacts/i;

/** "Switch camera", "Switch to back camera". A second press undoes the first. */
const FLIP_CAMERA = /\b(?:switch|flip|rotate|change)\b.*\bcamera\b|कैमरा\s*(?:बदल|पलट|घुमा)/iu;
/** With such a word in it, the button has another name after it was pressed. */
const SAYS_WHICH_CAMERA = /\b(?:back|rear|front)\b/i;

const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

/** "आशुतोष" and "आशुतोष चौधरी" can be one person, but "राम" and "रामेश" are not. */
function mayBeSamePerson(a: string, b: string): boolean {
  const [short, long] = [new Set(wordsOf(a)), new Set(wordsOf(b))].sort((one, other) => one.size - other.size) as [Set<string>, Set<string>];
  return short.size > 0 && short.isSubsetOf(long);
}

/** A step that was spoken, and the screen it was spoken for. */
interface Step {
  decision: Decision;
  screen: Screen;
}

const itemOf = ({ decision, screen }: Step): Label | undefined => screen.labels[decision.target - 1];

/** Icons without a name are told apart by place. */
const nameOf = (label: Label) => label.text || `${label.role} at ${label.box.map((edge) => Math.round(edge / 50))}`;

/** How much of what was on the screen still is, from 0 to 1. */
function kept(a: Screen, b: Screen): number {
  if (a.app !== b.app) return 0;
  const before = new Set(a.labels.map(nameOf));
  const after = new Set(b.labels.map(nameOf));
  return before.intersection(after).size / Math.max(before.size, after.size, 1);
}

/**
 * True when most of what was on the screen still is, for example when only a message arrived.
 * The title cannot tell, because many apps give all their pages the same one.
 */
const samePage = (a: Screen, b: Screen) => kept(a, b) >= 0.5;

/** True when the screen has not even scrolled. */
const sameView = (a: Screen, b: Screen) => kept(a, b) >= 0.9;

/** The same item, even if its number changed because other things on the screen did. */
function sameItem(a: Label | undefined, b: Label | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.text !== b.text || a.role !== b.role) return false;
  // A name is enough, because the item may have scrolled.
  return a.text !== "" || a.box.every((edge, i) => Math.abs(edge - b.box[i]!) < 40);
}

/** Some sliders have their value in their name, such as "Brightness, 50%". See isSameName in ScreenReader.kt. */
const withoutValue = (text: string) => text.replace(/[\d.,%\s]+/g, "");

const distance = (a: Label, b: Label) => Math.max(...a.box.map((edge, i) => Math.abs(edge - b.box[i]!)));

/** The same slider on another screen, also when its name has changed with its value. */
function sameSlider(slider: Label, { labels }: Screen): Label | undefined {
  const same = labels.find((label) => sameItem(label, slider));
  if (same) return same;
  const name = withoutValue(slider.text);
  return labels
    .filter((label) => label.role === "slider" && slider.role === "slider" && withoutValue(label.text) === name)
    // "SIM 1, 50%" and "SIM 2, 50%" differ only in numbers too, so the place decides. With no name left, it must fit well.
    .sort((a, b) => distance(a, slider) - distance(b, slider))
    .find((label) => name !== "" || distance(label, slider) < 40);
}

/** How [slider] was set on another screen, if that was different: then they dragged it. */
function otherwise(slider: Label | undefined, screen: Screen): Label | undefined {
  const other = slider && sameSlider(slider, screen);
  const isMoved = other && (other.range?.[2] !== slider.range?.[2] || (other.state ?? "") !== (slider.state ?? "") || other.text !== slider.text);
  return isMoved ? other : undefined;
}

/** The model words one step differently each time, so a new sentence does not mean a new step. */
function isRepeat(last: Step, next: Step): boolean {
  if (!samePage(last.screen, next.screen)) return false;
  // "A little more" is news after they moved it a bit, even in the same words.
  if (next.decision.action === "slide" && otherwise(itemOf(next), last.screen)) return false;
  if (last.decision.say === next.decision.say) return true;
  if (last.decision.kind !== next.decision.kind || last.decision.action !== next.decision.action) return false;
  // One swipe is often followed by another, so after a real one the next is spoken again.
  if (next.decision.action === "swipe") return sameView(last.screen, next.screen);
  return sameItem(itemOf(last), itemOf(next));
}

/**
 * One phone, one task at a time. It lives as long as the phone's connection, and a little longer if that
 * drops (see index.ts). Nothing is saved.
 */
export class Session {
  private turns: Turn[] = [];
  private people: Named[] = [];
  private goal = "";
  private callOnly = "";
  /** True while they ask about a paper, and how many photos of it could not be used. */
  private aboutPaper = false;
  private badPhotos = 0;
  /** What could be read of the best blurred photo so far. */
  private poorReading: { text: string; sameWords: number } | null = null;
  /** The paper that was summed up, while they are asked whether they want to hear all of it. */
  private paperText: { text: string; lack?: Lack } | null = null;
  private paperDetail: Detail = "summary";
  /** What they said about the paper in an earlier request, if this one is only about a new photo of it. */
  private paperBefore = "";
  /** Whose chat the phone was told to open, and the top of the screen before that. Until the new screen arrives. */
  private opening: { name: string; before: string[] } | null = null;
  private opened: Question["opened"];
  /** Which phone it is, how it was set when they asked, and how it is now. */
  private device: DeviceContext | undefined;
  private initialState: DeviceState | undefined;
  private latestState: DeviceState | undefined;
  /** Which setting this is about, or "", and the app that showed its page after the phone opened it. */
  private setting = "";
  private settingApp = "";
  /** The screen before the phone was told to open a page of the settings or an app. Until the new screen arrives. */
  private leaving: Screen | null = null;
  private didNotOpen = false;
  /** Words that an app needs from them, and what they were asked about it. */
  private errand: Errand | null = null;
  private asked: Asked | null = null;
  private wasAtMessages = false;
  /** The "Copy" that they were told to press. Once it is gone, they did. */
  private copyButton: Label | undefined;
  private lastStep: Step | null = null;
  private lastSaidAt = 0;
  /** True after the screen changed but the step did not, and Madad stayed quiet about it. */
  private stayedQuiet = false;
  /** Autonomous mode (ask once per task + risky gates). */
  private autonomous = false;
  private taskApproved = false;
  private awaitingClarification = false;
  private targetApp = "";
  private openOnly = false;
  private taskOpensMessages = false;
  private taskWantsScroll = false;
  private pendingTask: PendingTask | null = null;
  private contactWish: ContactWish | null = null;
  /** Their last words as sound. A name in them can be heard better once the names of the contacts are known. */
  private spoken: Uint8Array<ArrayBuffer> | null = null;
  /** Names from the contacts that the phone sent along to listen for. */
  private contactNames: string[] = [];
  /** The contact whose number the phone filled in, by the name it is saved under. */
  private dialed = "";
  /** True if they asked for the number and not for a call, so the call is an offer. */
  private showsNumber = false;
  /** The contacts that they were asked to choose from. */
  private choices: string[] = [];
  /** The page of the settings that this task opened, and whether it was opened once more after the way led out of it. */
  private openedSetting = "";
  private reopened = false;
  private findsContacts = false;
  private pendingRisky: PendingRisky | null = null;
  private searchQuery = "";
  private fallbackQuery = "";
  private usedFallbackQuery = false;
  private triedQueries = new Set<string>();
  private lastTypedQuery = "";
  /** What Prism said about messages in this conversation, so that each is checked only once. */
  private readonly checkedMessages = new Map<string, Check>();
  /** True once the phone was asked for a sharp picture. An older app sends a small one again. */
  private askedForSharp = false;
  /** What the last step wrote, and where. Null if it wrote nothing. */
  private lastWriting: { words: string; item: Label } | null = null;
  private failedWritings = 0;
  private vehicle: Vehicle | "" = "";
  private messageText = "";
  private asksMessageMeaning = false;
  private readsScreenText = false;
  private hasReadScreenText = false;
  private readAfterNavigate = false;
  private readDetail: "summary" | "full" = "summary";
  private readQuestion = "";
  private readLines = new Set<string>();
  private lastReadExcerpt = "";
  private lastSpokenHindi = "";
  private history: string[] = [];
  private autoSteps = 0;
  private consecutiveSwipes = 0;
  private swipeReversals = 0;
  private consecutiveWaits = 0;
  private lastSwipeDir: SwipeDirection | "" = "";
  private recentEarlier: Earlier[] = [];
  private lastAutoKey = "";
  private lastAutoScreen: Screen | null = null;
  private repeatedAuto = 0;
  private recentAutoSteps: { key: string; screen: Screen }[] = [];
  private lastBlocker = "";
  private approvedCommits: string[] = [];
  private pendingAlarm: AlarmSpec | null = null;
  /** How often Madad looked for that alarm in the clock. */
  private alarmLooks = 0;
  /** True if the phone could not tell whether it was set. Then an older alarm for the same time must not be taken for it. */
  private alarmUnsure = false;
  private alarmDate = "";
  /** They want an alarm changed that exists already, and the name that one should get. */
  private changesAlarm = false;
  private alarmLabel = "";
  /** How many alarms were switched off in this task, and whether the last press should have done one more. */
  private alarmsOff = 0;
  private switchesAlarmOff = false;
  private lostTargets = 0;
  /**
   * True if they spoke in what can be a call, or a call was started, and nothing led out of it since. A WhatsApp page that
   * is still opening has as few things on it as a video call that hides its buttons.
   */
  private mayBeInCall = false;
  /** True while the phone looks whether the button that turns the camera around has done it. */
  private awaitsFlip = false;
  /** True once the phone was asked to look again, because the text had not got its new size yet. */
  private awaitsSize = false;
  /** Where the slider for the text stood when this task first saw it. */
  private firstTextSize: number | undefined;
  private work: AbortController | null = null;
  /** The question being answered, and the replies to it so far. */
  private question: number | undefined;
  private replies: ServerMessage[] = [];

  /** [deliver] sends to the phone. It is replaced when the phone comes back on a new connection. */
  constructor(public deliver: (message: ServerMessage) => void) {}

  async handle(message: ClientMessage): Promise<void> {
    if (message.type === "stop") return this.stop();

    if (message.id !== undefined && message.id === this.question) {
      // The connection dropped before the answer was complete. The work went on meanwhile.
      for (const reply of this.replies.slice(message.seen ?? 0)) this.deliver(reply);
      return;
    }
    this.question = message.id;
    this.replies = [];

    // Anything new from the phone replaces what we were still working on.
    this.work?.abort();
    const work = (this.work = new AbortController());

    try {
      if (message.type === "speak") {
        this.people = message.names.map((name) => ({ name, alsoCalled: message.alsoCalled?.[name] ?? [] }));
        this.device = message.device;
        this.latestState = message.device?.state;
        this.autonomous = message.autonomous === true;
        this.findsContacts = message.findsContacts === true;
        this.contactNames = message.contactNames ?? [];
        await this.hear(message.audio, message.openable, message.earlier ?? [], message.screen, work.signal);
      } else if (this.turns.length === 0) {
        this.send({ type: "error", reason: "forgotten" });
      } else if (message.type === "contacts") {
        await this.foundContacts(message, work.signal);
      } else if (message.type === "photo") {
        await this.readPhoto(message.photo, work.signal);
      } else if (message.type === "permission") {
        this.latestState = message.deviceState ?? this.latestState;
        this.remember({ who: "user", text: message.allowed ? "हाँ" : "नहीं" });
        await this.answered(message.allowed, message.screen, work.signal);
      } else if (message.type === "pick") {
        await this.pickedText(message.target, message.mode ?? (message.target > 0 ? "block" : "page"), message.screen, work.signal);
      } else {
        this.latestState = message.deviceState ?? this.latestState;
        if (message.written !== undefined) this.wrote(message.written);
        if (message.acted !== undefined) console.log(`  acted: ${message.acted ? "ok" : "failed"}`);
        const isStuckWriting = this.couldNotWrite(message.acted, message.problem);
        if (message.acted === false && this.lastTypedQuery) {
          // A transient accessibility typing failure should not permanently burn this search query.
          this.triedQueries.delete(this.lastTypedQuery);
        }
        this.lastTypedQuery = "";
        if (this.switchesAlarmOff && message.acted !== false) this.alarmsOff++;
        this.switchesAlarmOff = false;
        if (message.acted === false && this.history.length) {
          this.history[this.history.length - 1] += " (failed on device — try another way)";
        }
        if (this.pendingAlarm) {
          const alarm = this.pendingAlarm;
          this.pendingAlarm = null;
          if (await this.afterAlarmIntent(alarm, message.screen, message.acted, work.signal)) return;
        }
        if (isStuckWriting && (await this.askToWrite(message.screen, work.signal))) return;
        await this.look(message.screen, message.why, work.signal);
      }
    } catch (error) {
      if (work.signal.aborted) return;
      console.error("  failed:", error);
      this.send({ type: "error", reason: "failed" });
    }
  }

  stop(): void {
    this.work?.abort();
    this.work = null;
    this.forget();
  }

  private send(message: ServerMessage) {
    const reply = { ...message, id: this.question };
    this.replies.push(reply);
    this.deliver(reply);
  }

  private async hear(audio: string, openable: string[], earlier: Earlier[], screen: Screen, signal: AbortSignal) {
    const words = this.people.flatMap(({ name, alsoCalled = [] }) => [name, ...alsoCalled]);
    this.spoken = Uint8Array.fromBase64(audio);
    const text = await transcribe(this.spoken, words, signal, this.contactNames);
    signal.throwIfAborted();
    console.log(`heard: ${text || "(nothing)"}`);
    if (!text) return this.send({ type: "error", reason: "not_heard" });

    const askedToDelete = this.asked?.kind === "risky" && DELETE_BUTTON.test(this.pendingRisky?.item?.text ?? "");
    const askedToGoOn = this.asked?.kind === "task";
    const wantsAll = this.asked?.kind === "paper" && WANTS_ALL_OF_PAPER.test(withoutDots(text).normalize("NFC")) && !/नहीं|मत|फोटो|photo/iu.test(withoutDots(text));
    const answer = wantsAll || (this.asked ? yesOrNo(text, askedToDelete ? "delete" : askedToGoOn ? "go_on" : undefined) : undefined);
    if (!answer && !this.asked && isFillerNoise(text)) {
      console.log("  ignoring filler/noise transcript");
      return this.send({ type: "error", reason: "not_heard" });
    }
    const isFirst = this.turns.length === 0;
    const stops = answer === undefined && !isFirst && this.autonomous && this.taskApproved && wantsToStop(text);
    // Any other wish allows the steps for it, as at any other time. Else the phone would refuse them all.
    const wantsMore = askedToGoOn && this.autonomous && answer === undefined && !stops;
    this.send({ type: "heard", text, ...((answer || wantsMore) && { allows: true }) });
    this.remember({ who: "user", text });
    if (answer !== undefined) return this.answered(answer, screen, signal);
    // A touch in the middle of the screen brings back the hidden buttons of a call, but anywhere else it presses something.
    this.mayBeInCall = mayBeCall(screen);
    if (stops) return this.say(STOPPED, { done: true }, signal);
    const refused = this.asked?.kind === "risky" ? this.pendingRisky : null;
    this.asked = null;
    this.pendingTask = null;
    this.pendingRisky = null;
    this.pendingAlarm = null;
    this.opening = null;
    this.leaving = null;
    this.didNotOpen = false;
    this.lastStep = null; // They spoke, so they get an answer even if it is the same step again.

    const { choices } = this;
    this.choices = [];
    const chosen = choices.length ? chosenOf(text, choices) : "";
    if (chosen) return this.dialContact(chosen, screen, signal);

    // If we are already reading an article/page and the user says "आगे पढ़ो" / "और पढ़ो", immediately scroll and read more.
    if (this.readsScreenText && READ_MORE_CUE.test(withoutDots(text).normalize("NFC"))) {
      this.readDetail = "full";
      this.readQuestion = text;
      console.log("  continuing screen read -> asking phone to scroll");
      return this.send({ type: "read_scroll" });
    }

    if (earlier.length) this.recentEarlier = earlier;
    // Skip Prism for self-contained "<App> खोलो" commands so earlier tasks never hijack a fresh app launch.
    const isPlainAppOpen =
      isFirst && !isInCall(screen) && matchPlainOpenAppUtterance(text, this.device?.installedApps ?? []) !== null;
    // Prism takes about 0.1 seconds, and only if they asked for something in the last hour.
    // On follow-up clarifications (e.g. "वो जिसका गाना अभी बज रहा है"), also include the last 2 recent tasks from the past 5 minutes.
    const recentForClarification =
      !isFirst && this.awaitingClarification
        ? this.recentEarlier.filter(({ secondsAgo, asked }) => secondsAgo <= 300 && yesOrNo(asked) === undefined).slice(-2)
        : [];
    const before =
      isFirst && !isPlainAppOpen
        ? await whatItGoesOnWith(text, earlier.filter(({ asked }) => yesOrNo(asked) === undefined), signal)
        : recentForClarification;
    // In a task, the conversation tells the rest. Only the words for the app must not stick to a new wish.
    const keepsErrand = this.errand !== null && !isFirst && (await whatItGoesOnWith(text, [this.soFar(this.errand)], signal)).length > 0;
    // Not left to the model that understands the request: while there is an errand, a message is not checked for fraud.
    if (!keepsErrand || asksWhatItMeans(text) || wantsLinkOpened(text)) this.errand = null;
    const request = await understand(this.turns, this.people.filter(({ name }) => openable.includes(name)), signal, this.device, before, screen);
    signal.throwIfAborted();
    // With a photo open, "यह बिल पढ़ दो" is about that, and not about a paper in their hand. A fraud in it is found as in a paper.
    if (isPhotoApp(screen.app, screen.appName) && (request.aboutPaper || request.asksMessageMeaning) && !wantsNewPhoto(withoutDots(text).normalize("NFC"))) {
      const readDetail = WANTS_ALL_OF_PAPER.test(withoutDots(text).normalize("NFC")) ? "full" : "summary";
      Object.assign(request, { aboutPaper: false, paperBefore: "", asksMessageMeaning: false, readsScreenText: true, readScope: "page", readDetail });
    }
    // They were asked under which name somebody is saved, so what they say is that name, even if it sounds like nothing new.
    const asksAgain = this.contactWish && !request.isNew ? { names: [text], wantsNumber: this.contactWish.wantsNumber } : null;
    const wantedContact = this.autonomous && this.findsContacts && !isInCall(screen) ? request.findContact ?? asksAgain : null;
    const plan = wantedContact ? null : await this.planFor(request, before.length > 0 || keepsErrand, before, text, screen, signal);
    signal.throwIfAborted();
    const namesApp = this.namesAnotherApp(text, screen, request.openApp);
    const { openSetting, openApp } = this.stillToOpen(request, screen, namesApp);
    // If they want something else instead, such as a call, then this is no longer about the paper.
    const stillPaper = this.aboutPaper && (request.aboutPaper || !request.isNew);
    if (stillPaper && ENOUGH.test(withoutDots(text))) return this.say(PAPER_LEFT, { done: true }, signal);
    // "कौन सा अलार्म लगाया?" is about what Madad did. The first alarm on the screen can be any other one.
    if (request.answer && before.length) return this.say(request.answer, { done: true }, signal);

    // Whom they name is somebody they know, and a call to them is even what helps against a fraud.
    const namesSomebody = Boolean(request.callOnly || request.chatWith || request.dialPerson || wantedContact);
    if (
      !request.aboutPaper && !namesSomebody && isMessaging(screen.app) &&
      (request.messageText || actsOnMessage(text, request.asksMessageMeaning)) && (await this.stopsForFraud(screen, signal))
    ) {
      return;
    }

    // If Madad just asked a clarifying question (e.g. "which Shubham?") during an already-approved autonomous task,
    // keep the task approval when the user's answer stays in the same app/task instead of asking permission twice.
    const wasAwaitingClarification = this.awaitingClarification;
    const answersClarification =
      this.autonomous &&
      this.taskApproved &&
      this.awaitingClarification &&
      !request.aboutPaper &&
      !request.setting &&
      !request.asksMessageMeaning &&
      !request.readsScreenText &&
      (!request.openApp || request.openApp === this.targetApp || request.openApp === screen.app);
    this.awaitingClarification = false;
    const corrects = refused !== null && this.correctsOnly(request, text, refused, screen);
    // The task is allowed already. What they refused is asked again anyway, because it is a risky step.
    const goesOnAllowed = answersClarification || corrects;
    if (!request.isNew && wasAwaitingClarification) {
      // User spoke after a cycle-breaker or clarification pause with a continuation utterance -> clear old loop history.
      this.autoSteps = 0;
      this.lastAutoKey = "";
      this.lastAutoScreen = null;
      this.repeatedAuto = 0;
      this.recentAutoSteps = [];
      this.lastBlocker = "";
    }

    if (request.isNew || !this.goal) {
      const prevSearchQuery = this.searchQuery;
      const prevCallOnly = this.callOnly;
      const prevVehicle = this.vehicle;
      this.goal = request.goal;
      this.callOnly = request.callOnly;
      if (!corrects) this.opened = undefined;
      this.aboutPaper = request.aboutPaper;
      this.badPhotos = 0;
      this.poorReading = null;
      this.paperDetail = "summary";
      this.paperBefore = request.aboutPaper ? request.paperBefore : "";
      this.searchQuery = request.searchQuery || (goesOnAllowed ? this.searchQuery : "");
      this.fallbackQuery = request.fallbackQuery || (goesOnAllowed && !request.searchQuery ? this.fallbackQuery : "");
      this.alarmDate = request.alarmTime?.date || (goesOnAllowed && !request.alarmTime ? this.alarmDate : "");
      this.changesAlarm = request.changesAlarm || (goesOnAllowed && this.changesAlarm);
      this.alarmLabel = request.alarmLabel || (goesOnAllowed ? this.alarmLabel : "");
      this.messageText = request.messageText || (goesOnAllowed ? this.messageText : "");
      this.vehicle = request.vehicle;
      this.asksMessageMeaning = request.asksMessageMeaning;
      this.readsScreenText = request.readsScreenText;
      this.hasReadScreenText = false;
      this.readAfterNavigate = request.readAfterNavigate;
      if (request.readsScreenText || request.readAfterNavigate) {
        this.readDetail = request.readDetail;
        this.readQuestion = text;
        if (request.readScope !== "more") {
          this.readLines.clear();
          this.lastReadExcerpt = "";
          this.lastSpokenHindi = "";
        }
      }
      if (!goesOnAllowed) {
        this.targetApp = request.targetApp;
        this.openOnly = request.openOnly;
        this.taskOpensMessages = opensMessagesDirectly(text);
        this.taskWantsScroll = WANTS_SCROLL.test(text);
        this.taskApproved = false;
        this.history = [];
        this.alarmsOff = 0;
        this.lostTargets = 0;
        this.autoSteps = 0;
        this.consecutiveSwipes = 0;
        this.swipeReversals = 0;
        this.consecutiveWaits = 0;
        this.lastSwipeDir = "";
        this.lastAutoKey = "";
        this.lastAutoScreen = null;
        this.repeatedAuto = 0;
        this.recentAutoSteps = [];
        this.lastBlocker = "";
        this.triedQueries.clear();
        this.usedFallbackQuery = false;
        this.lastTypedQuery = "";
        this.lastWriting = null;
        this.approvedCommits = [];
      } else {
        this.taskWantsScroll = this.taskWantsScroll || WANTS_SCROLL.test(text);
        this.startCountingAnew();
        if (this.searchQuery.toLowerCase() !== prevSearchQuery.toLowerCase()) {
          this.triedQueries.clear();
          this.usedFallbackQuery = false;
        }
        if (
          this.searchQuery.toLowerCase() !== prevSearchQuery.toLowerCase() ||
          this.callOnly !== prevCallOnly ||
          this.vehicle !== prevVehicle
        ) {
          this.approvedCommits = [];
        }
      }
      if (corrects) {
        console.log("  only a correction of the last question, so not asking for the task again");
        this.history.push(`They said no to "${refused.item?.text || "that step"}", and corrected it`);
      }
      // In a call, "the sound is too low" is about the call. The way through the settings would lead out of it.
      const setting = isInCall(screen) ? "" : request.setting;
      if (setting !== this.setting) this.settingApp = ""; // That was the page of another setting.
      this.setting = setting;
      this.initialState = this.latestState;
      this.firstTextSize = undefined;
      this.wasAtMessages = isMessaging(screen.app);
      this.copyButton = undefined;
      this.errand = plan && errandFor(plan, text, screen.app, this.device);
      if (this.errand && plan?.goal) this.goal = plan.goal; // It says for what the words are needed, and in which app.
    }
    if (wantedContact) {
      this.taskApproved = true;
      const isShop = wantedContact.wantsNumber && Boolean(request.findContact) && !isDialer(openApp);
      this.contactWish = {
        said: text,
        who: wantedContact.names.at(-1)!, // As they said it, and not as a search would have it.
        wantsNumber: wantedContact.wantsNumber,
        ...(wantedContact.wantsNumber && request.findContact && {
          otherwise: { dialPerson: "", openChat: "", openSetting: "", openApp, openAppName: request.targetAppName, evenInCall: false },
        }),
      };
      const say = "नाम ढूँढ रहा हूँ।";
      this.lastSaidAt = Date.now();
      this.stayedQuiet = false;
      return this.send({ type: "find_contact", say, names: wantedContact.names, said: text, ...(!isShop && { wantsNames: true }) });
    }
    this.contactWish = null;
    if (request.isNew) {
      this.dialed = "";
      this.showsNumber = false;
    }
    // The camera closed when they pressed the button, so it opens again even if they only said "आगे".
    if (this.aboutPaper) {
      this.badPhotos = 0;
      this.poorReading = null;
      if (request.aboutPaper && WANTS_ALL_OF_PAPER.test(withoutDots(text).normalize("NFC"))) this.paperDetail = "full";
      return this.askForPhoto(TAKE_PHOTO, signal);
    }
    if (request.askWhich.length > 3) return this.say("इस नाम के कई लोग हैं। पूरा नाम बोलिए।", { listen: true }, signal);
    if (request.askWhich.length) {
      return this.say(`${request.askWhich.join(" या ")}, इनमें से कौन?`, { listen: true }, signal);
    }
    if (request.askWhichApp.length) {
      this.awaitingClarification = true;
      return this.say(`${request.askWhichApp.slice(0, 3).join(" या ")}, किसमें बुक करूँ?`, { listen: true }, signal);
    }
    if (!request.say || goesOnAllowed) {
      const decision = await this.choose(screen, false, false, signal);
      return this.autonomous && this.taskApproved
        ? this.actAutonomous(decision, screen, signal)
        : this.act(decision, screen, "changed", signal);
    }

    // Read-only on-screen text / caption / blog / newspaper reading:
    // - "more": scroll down one screen and read the next part.
    // - "page": read/summarize the whole visible article directly (zero decide() LLM call, with e-paper image fallback).
    // - "block": locate the specific caption/paragraph, highlight it with the ring, and allow tapping another block.
    if (request.readsScreenText) {
      if (request.readScope === "more") {
        return this.send({ type: "read_scroll" });
      }
      if (request.readScope === "page" || isInPicture(screen, text)) {
        return this.readWholePage(screen, text, "page", signal);
      }
      const { rawChars } = extractPageText(screen);
      if (rawChars < 25) {
        return screen.screenshot
          ? this.readWholePage(screen, text, "page", signal)
          : this.send({ type: "need_picture" });
      }
      const decision = await this.choose(screen, false, false, signal);
      if (decision.kind === "explain_text" || decision.kind === "explain_message") {
        return this.readPickedOrExplain(decision.target, screen, text, signal);
      }
      return this.act(decision, screen, "changed", signal);
    }

    // Autonomous mode: start safe navigation and preparation immediately — no upfront task confirmation nag.
    // Irreversible external/financial/destructive commits are gated at the exact final step via Sarvam Prism + hard rules.
    if (this.autonomous && request.isNew && !request.asksMessageMeaning) {
      const isErrandFind = Boolean(plan && (this.errand?.stage === "find" || this.errand?.stage === "copy") && !request.chatWith);
      if (isErrandFind && !plan!.source) return this.say(WHERE_IS_IT, { listen: true }, signal);
      const errandSource = isErrandFind ? plan!.source : "";
      const playMedia =
        request.playMedia && request.searchQuery && isMusicApp(request.targetApp)
          ? { app: request.targetApp, query: request.searchQuery, appName: request.targetAppName || "Music" }
          : undefined;
      // The plan for the words can know the app although the request itself names none. Without it, the model has to
      // look for the app on the home screen, and gives up there.
      const needed =
        !errandSource && !openApp && !openSetting && !playMedia && !request.chatWith && !request.dialPerson && this.errand?.stage === "use" && this.errand.app !== screen.app
          ? this.errand
          : undefined;
      if (needed) this.targetApp = needed.app;
      this.taskApproved = true;
      const entry: PendingTask = {
        dialPerson: request.dialPerson,
        openChat: request.chatWith,
        openSetting,
        openApp: errandSource || openApp || needed?.app || "",
        openAppName: errandSource
          ? this.device?.installedApps.find(({ app }) => app === errandSource)?.name ?? "मैसेज"
          : needed?.appName || request.targetAppName,
        evenInCall: namesApp || (needed !== undefined && this.namesAnotherApp(text, screen, needed.app)),
        playMedia,
        alarmTime: request.setting === "alarms" ? request.alarmTime : undefined,
      };
      return this.startAutonomousTask(entry, screen, signal);
    }

    // The message with the words comes first, and the app that needs them later.
    if (request.isNew && plan && (this.errand?.stage === "find" || this.errand?.stage === "copy") && !request.chatWith) {
      if (!plan.source) return this.say(WHERE_IS_IT, { listen: true }, signal);
      if (plan.source === screen.app && (await this.goOnWithErrand(screen, false, signal))) return;
      if (plan.source === screen.app) return this.act(await this.choose(screen, false, false, signal), screen, "changed", signal);
      const source = this.device?.installedApps.find(({ app }) => app === plan.source)?.name ?? "मैसेज";
      this.leaving = screen;
      return this.sayBack(`पहले ${source} में वह मैसेज देखते हैं।`, { openApp: plan.source }, signal);
    }

    if (request.chatWith) {
      this.opening = { name: request.chatWith, before: topOf(screen) };
      // The phone opens the chat and then sends it, so there is nothing to choose on this screen.
      return this.sayBack(request.say, { open: request.chatWith }, signal);
    }
    if (request.dialPerson && !isInCall(screen)) {
      const phoneApp = this.device?.installedApps.find(({ app }) => /dialer|phone|contacts/i.test(app))?.app ?? "";
      if (phoneApp && phoneApp !== screen.app) {
        this.leaving = screen;
        return this.sayBack(request.say, { openApp: phoneApp }, signal);
      }
    }
    if (openSetting || openApp) {
      this.leaving = screen;
      return this.sayBack(request.say, { openSetting, openApp }, signal);
    }
    // The first step is chosen while they hear what was understood, so there is no silence in between.
    const next = this.choose(screen, false, false, signal);
    next.catch(() => {}); // It is awaited below. This only stops a warning if the voice fails first.
    await this.sayBack(request.say, {}, signal);
    await this.act(await next, screen, "changed", signal);
  }

  /** What must be written somewhere for this, and what the wish is together with the earlier ones. Null if that is no question. */
  private async planFor(request: Request, goesOn: boolean, before: Earlier[], text: string, screen: Screen, signal: AbortSignal): Promise<Plan | null> {
    if (!request.isNew || !request.mayBeErrand || (isInCall(screen) && !this.namesAnotherApp(text, screen))) return null;
    // In autonomous mode, only plan a cross-app errand when info actually comes from another app (or explicit address/copy/paste).
    if (this.autonomous && !request.needsOtherApp && !mayNeedWords(text)) return null;
    const isNeeded = goesOn || request.openApp !== "" || request.searchQuery !== "" || mayNeedWords(text);
    return isNeeded ? planErrand(this.turns, before, screen, this.device, signal) : null;
  }

  /** This task up to now, for Prism. */
  private soFar({ appName }: Errand): Earlier {
    const said = this.turns.slice(0, -1); // Without what they said right now.
    const asked = said.filter(({ who }) => who === "user").map(({ text }) => text).join(" ");
    return { secondsAgo: 0, asked, appName, answer: said.findLast(({ who }) => who === "madad")?.text ?? "" };
  }

  /** Starts an autonomous task's first navigation/shortcut step (or chooses directly on the current screen). */
  private async startAutonomousTask(pending: PendingTask, screen: Screen, signal: AbortSignal) {
    if (pending.alarmTime && !isInCall(screen)) {
      this.pendingAlarm = pending.alarmTime;
      this.alarmLooks = 0;
      this.alarmUnsure = false;
      this.alarmDate = pending.alarmTime.date ?? "";
      this.leaving = screen;
      const daysTag = pending.alarmTime.days?.length ? ` (days=${pending.alarmTime.days.join(",")})` : "";
      const dateTag = pending.alarmTime.date ? ` (schedule date=${pending.alarmTime.date})` : "";
      this.history.push(`Requested alarm for ${formatAlarmTime(pending.alarmTime)}${daysTag}${dateTag}`);
      this.autoSteps++;
      return this.sendAct(
        "set_alarm",
        "अलार्म लगा रहा हूँ।",
        {
          hour: pending.alarmTime.hour,
          minute: pending.alarmTime.minute,
          ...(pending.alarmTime.label && { text: pending.alarmTime.label }),
          ...(pending.alarmTime.days?.length && { days: pending.alarmTime.days }),
        },
        signal,
      );
    }
    if (pending.playMedia && !isInCall(screen)) {
      const { app, query, appName } = pending.playMedia;
      this.leaving = screen;
      this.history.push(`Launched ${appName} to play "${query}"`);
      this.autoSteps++;
      return this.sendAct("play_media", `${appName} पर ${query} चला रहा हूँ।`, { app, text: query }, signal);
    }
    if (pending.dialPerson && !isInCall(screen)) {
      this.leaving = screen;
      this.history.push(`Opened Phone dialer for ${pending.dialPerson}`);
      this.autoSteps++;
      return this.sendAct("dial", `${pending.dialPerson} का नंबर खोल रहा हूँ।`, { app: pending.dialPerson }, signal);
    }
    if (pending.openChat && !isInCall(screen)) {
      this.opening = { name: pending.openChat, before: topOf(screen) };
      this.history.push(`Opened WhatsApp chat with ${pending.openChat}`);
      this.autoSteps++;
      return this.sendAct("open_chat", `${pending.openChat} की चैट खोल रहा हूँ।`, { app: pending.openChat }, signal);
    }
    if (pending.openSetting && !isInCall(screen)) {
      this.leaving = screen;
      this.openedSetting = pending.openSetting;
      this.reopened = false;
      this.history.push(`Opened ${pending.openSetting} settings`);
      this.autoSteps++;
      return this.sendAct("open_setting", "सेटिंग्स खोल रहा हूँ।", { app: pending.openSetting }, signal);
    }
    if (pending.openApp && pending.openApp !== screen.app && (pending.evenInCall || !isInCall(screen))) {
      this.leaving = screen;
      const name = pending.openAppName || "ऐप";
      this.history.push(`Opened ${name}`);
      this.autoSteps++;
      return this.sendAct("open_app", `${name} खोल रहा हूँ।`, { app: pending.openApp, ...(this.openOnly && { openOnly: true }) }, signal);
    }
    const decision = await this.choose(screen, false, false, signal);
    return this.actAutonomous(decision, screen, signal);
  }

  /**
   * Handles the screen returned after `set_alarm` intent: fast-paths completion when Clock confirmed a simple
   * or repeating (`EXTRA_DAYS`) alarm, continues into Clock UI when a specific calendar date still needs to be
   * picked via "Schedule alarm", or falls back to opening Alarms / Clock UI if the OEM refused the direct intent.
   */
  private async afterAlarmIntent(
    alarm: AlarmSpec,
    screen: Screen,
    acted: boolean | undefined,
    signal: AbortSignal,
  ): Promise<boolean> {
    const looksForIt = this.alarmLooks > 0; // Then `acted` is about a swipe, or nothing was done.
    if ((acted === true || looksForIt) && !isAppLockerScreen(screen)) {
      // Android ACTION_SET_ALARM has no calendar-date extra; keep going in Clock UI to pick the exact date!
      if (alarm.date) {
        console.log(`  alarm time ${formatAlarmTime(alarm)} created; continuing in Clock UI to schedule date "${alarm.date}"`);
        this.history.push(`Alarm time ${formatAlarmTime(alarm)} is open in Clock; now tap Schedule alarm and pick ${alarm.date}`);
        return false;
      }
      const needsConfirmButton = screen.labels.some(({ text }) => SAVE_OR_PERMISSION_BTN.test(text.trim()));
      if (!needsConfirmButton && !showsAlarm(alarm, screen, this.alarmUnsure)) {
        // The clock can still be opening, and in a long list the new alarm can be further down.
        const canGoOn = isClock(screen) && screen.canScrollDown === true && acted !== false && this.alarmLooks <= MAX_ALARM_PAGES;
        if (!looksForIt || canGoOn) {
          console.log(`  no alarm for ${formatAlarmTime(alarm)} on the screen, so ${looksForIt ? "looking further down" : "looking again"}`);
          this.alarmLooks++;
          this.pendingAlarm = alarm;
          if (looksForIt) await this.sendAct("swipe", "", { direction: "up" }, signal);
          else this.send({ type: "wait", target: 0 });
          return true;
        }
        // Some phones open the clock without setting anything. Then the steps on the screen do it.
        this.history.push(
          `Asked the phone for an alarm at ${formatAlarmTime(alarm)}, but did not see it${this.alarmLooks > 1 ? " on the way down this list" : ""}. Only if it is really not in the list with the right days, add it`,
        );
        return false;
      }
      if (!needsConfirmButton) {
        console.log(`  fast-path done: alarm set for ${formatAlarmTime(alarm)}${alarm.days?.length ? ` (days=${alarm.days.join(",")})` : ""}`);
        await this.say(alarmIsSet(alarm), { done: true }, signal);
        return true;
      }
      return false;
    }
    if (acted === false && !looksForIt && !isInCall(screen)) {
      // A clock that opens slowly counts as failed too, although it has set the alarm. So it is looked for in the list first.
      const lookFor = () => {
        this.pendingAlarm = alarm;
        this.alarmLooks = 1;
        this.alarmUnsure = true;
      };
      if (this.device?.availableSettings.includes("alarms")) {
        this.leaving = screen;
        this.history.push("Opened the alarms");
        lookFor();
        await this.sendAct("open_setting", "अलार्म खोल रहा हूँ।", { app: "alarms" }, signal);
        return true;
      }
      const clockApp = this.device?.installedApps.find(({ app, name }) => /clock|alarm/i.test(app) || /^clock$/i.test(name))?.app ?? "";
      if (clockApp && clockApp !== screen.app) {
        this.leaving = screen;
        this.history.push("Opened Clock");
        lookFor();
        await this.sendAct("open_app", "Clock खोल रहा हूँ।", { app: clockApp }, signal);
        return true;
      }
    }
    return false;
  }

  /** The phone has looked through its contacts, or they pressed the name of one of the `choices`. */
  private async foundContacts(message: Extract<ClientMessage, { type: "contacts" }>, signal: AbortSignal) {
    const wish = this.contactWish;
    const { more, screen } = message;
    let { found, sure } = message;
    if (!wish) return this.send({ type: "wait", target: 0 });
    console.log(`  contacts: ${found.join(", ") || "nobody"}${more ? ", and more" : ""}${found.length && !sure ? " (only similar)" : ""}`);
    const isShop = wish.otherwise && !isDialer(wish.otherwise.openApp);
    const { similar } = wish;
    wish.similar = undefined;
    if (!sure && !wish.heardAgain && message.names?.length && this.spoken) {
      wish.heardAgain = true;
      const heard = await transcribeForNames(this.spoken, message.names, signal);
      signal.throwIfAborted();
      const names = heard.map((text) => newWords(wish.said, text)).filter(Boolean);
      console.log(`  heard again, for ${message.names.length} names: ${heard.join(" / ") || "(nothing)"}`);
      if (names.length) {
        wish.similar = found;
        return this.send({ type: "find_contact", say: "", names: [...new Set(names)], said: heard.join(" ") });
      }
    } else if (similar) {
      // Two signs for one name are enough: it sounds alike, and it was heard once it was known. Else they are asked.
      const both = sure ? found.filter((name) => similar.includes(name)) : [];
      found = both.length ? both : [...new Set([...(sure ? found : []), ...similar])].slice(0, 3);
      sure = both.length > 0;
    }
    if (found.length === 1 && sure) return this.dialContact(found[0]!, screen, signal);
    if (wish.otherwise && isShop && !sure) {
      this.contactWish = null;
      return this.startAutonomousTask(wish.otherwise, screen, signal);
    }
    this.choices = found;
    this.awaitingClarification = true;
    const names = eitherOf(found);
    const say = !found.length
      ? `फ़ोन में “${wish.who}” नाम नहीं मिला। यह किस नाम से सेव है?`
      : !sure
      ? found.length > 1
        ? `“${wish.who}” नाम नहीं मिला। मिलते-जुलते नाम हैं: ${names}। इनमें से कौन?`
        : `“${wish.who}” नाम नहीं मिला। क्या आप ${names} कह रहे हैं?`
      : more
      ? `इस नाम के कई लोग हैं, जैसे ${names}। इनमें से कौन? या पूरा नाम बोलिए।`
      : `${names}, इनमें से कौन?`;
    return this.say(say, { listen: true, choices: found }, signal);
  }

  /** Fills in the number of a contact. Nobody is called yet: the call button is a risky step, and asked about as always. */
  private async dialContact(name: string, screen: Screen, signal: AbortSignal) {
    this.showsNumber = this.contactWish?.wantsNumber === true;
    this.contactWish = null;
    this.choices = [];
    this.awaitingClarification = false;
    this.taskApproved = true;
    this.startCountingAnew();
    this.callOnly = this.dialed = name;
    this.goal = `Call ${name}. The Phone app is open with their number filled in, and it can call nobody else, so only its call button is left to press.`;
    this.searchQuery = this.fallbackQuery = "";
    this.triedQueries.clear();
    this.targetApp = this.device?.installedApps.find(({ app }) => isDialer(app) && !/contacts/i.test(app))?.app ?? this.targetApp;
    this.leaving = screen;
    this.history.push(filledIn(name));
    this.autoSteps++;
    return this.sendAct("dial", `${name} का नंबर खोल रहा हूँ।`, { app: name }, signal);
  }

  /** They said yes or no to what Madad asked to do itself. */
  private async answered(allowed: boolean, screen: Screen, signal: AbortSignal) {
    const { errand, asked } = this;
    this.asked = null;
    this.lastStep = null;

    if (asked?.kind === "task") {
      const pending = this.pendingTask;
      this.pendingTask = null;
      console.log(`  task permission: ${allowed ? "yes" : "no"}`);
      if (!allowed) return this.say(ALL_RIGHT, { done: true }, signal);
      this.taskApproved = true;
      this.awaitingClarification = false;
      this.startCountingAnew();
      if (pending) return this.startAutonomousTask(pending, screen, signal);
      const decision = await this.choose(screen, false, false, signal);
      return this.actAutonomous(decision, screen, signal);
    }

    if (asked?.kind === "paper") {
      const paper = this.paperText;
      console.log(`  all of the paper: ${allowed ? "yes" : "no"}`);
      if (!allowed || !paper) return this.say(ALL_RIGHT, { done: true }, signal);
      return this.tellPaper(paper.text, paper.lack, "full", signal);
    }

    if (asked?.kind === "risky") {
      const pending = this.pendingRisky;
      this.pendingRisky = null;
      console.log(`  risky action permission: ${allowed ? "yes" : "no"}`);
      if (!allowed || !pending) return this.say(ALL_RIGHT, { done: true }, signal);
      if (screen.app !== pending.app) {
        console.log(`  screen switched from ${pending.app} to ${screen.app} before risky confirmation, refusing`);
        return this.say("स्क्रीन बदल गई है, इसलिए मैंने वह बटन नहीं दबाया।", { done: true }, signal);
      }
      let decision = pending.decision;
      if (pending.item) {
        const index = screen.labels.findIndex((label) => sameItem(label, pending.item));
        if (index < 0) {
          console.log(`  approved risky target "${pending.item.text || pending.item.role}" is no longer on screen, refusing`);
          return this.say("स्क्रीन बदल गई है, इसलिए मैंने वह बटन नहीं दबाया।", { done: true }, signal);
        }
        decision = { ...decision, target: index + 1 };
      }
      const approvalNote = [
        pending.decision.confirmSay || "",
        pending.item?.text ? `button "${pending.item.text}"` : "",
        screen.appName || screen.app ? `in ${screen.appName || screen.app}` : "",
      ]
        .filter(Boolean)
        .join(" — ");
      if (approvalNote) this.approvedCommits.push(approvalNote);
      return this.executeDecision(decision, screen, true, signal);
    }

    if (errand && asked) {
      console.log(`  they said ${allowed ? "yes" : "no"}`);
      if (errand.stage === "copy") {
        if (!allowed) return this.say(ALL_RIGHT, { done: true }, signal);
        errand.stage = "paste";
      } else if (allowed) {
        errand.stage = "use";
        errand.mayWrite = "yes";
      } else {
        errand.mayWrite = "no";
        // They are at the message, so they can copy it themselves.
        if (errand.stage === "find") errand.stage = "copy";
      }
      if (allowed && asked.opensApp && screen.app !== errand.app && !isInCall(screen)) {
        this.leaving = screen;
        return this.sayBack(`${errand.appName} खोलते हैं।`, { openApp: errand.app }, signal);
      }
      const box = asked.box ? screen.labels.findIndex((label) => label.canWrite && sameItem(label, asked.box)) + 1 : 0;
      if (allowed && box) return this.fill(box, errand.words, signal);
    }
    return this.act(await this.choose(screen, false, false, signal), screen, "changed", signal);
  }

  /** What they say in between earns a fresh budget of steps, and clears what the loop checks remember. */
  private startCountingAnew() {
    this.autoSteps = 0;
    this.lostTargets = 0;
    this.consecutiveSwipes = 0;
    this.swipeReversals = 0;
    this.consecutiveWaits = 0;
    this.lastSwipeDir = "";
    this.lastAutoKey = "";
    this.lastAutoScreen = null;
    this.repeatedAuto = 0;
    this.recentAutoSteps = [];
    this.lastBlocker = "";
    this.lastTypedQuery = "";
    this.lastWriting = null;
  }

  /** After many steps, Madad asks once whether to go on, and does nothing until they answer. */
  private askToGoOn(again: boolean, signal: AbortSignal) {
    this.asked = { kind: "task", opensApp: false };
    this.pendingTask = null;
    this.awaitingClarification = true;
    const soFar = this.alarmsOff > 1 ? `${this.alarmsOff} अलार्म बंद कर दिए हैं, अभी और बाकी हैं।` : "काम अभी पूरा नहीं हुआ है।";
    const offer: Offer = { yes: "हाँ, आगे करो", write: "", kind: "task", needsScreen: true };
    return this.say(`${soFar} आगे भी कर दूँ?`, { listen: true, again, offer }, signal);
  }

  /** The phone says whether the words really are in the box. */
  private wrote(isThere: boolean) {
    console.log(`  ${isThere ? "written" : "could not be written"}`);
    if (!this.errand) return;
    this.errand.isWritten = isThere;
    if (!isThere) this.errand.mayWrite = "no"; // Trying again would only fail again, so they say or paste it themselves.
  }

  /** Counts how often in a row the same words could not be written. True once it is no use to try again. */
  private couldNotWrite(acted: boolean | undefined, problem: string | undefined): boolean {
    if (acted === undefined || !this.lastWriting) return false;
    if (acted) {
      this.failedWritings = 0;
      return false;
    }
    if (problem) console.log(`  because: ${problem.slice(0, 80)}`);
    return ++this.failedWritings >= MAX_FAILED_WRITINGS;
  }

  /** Asks them to write the words themselves. False if the box is not there any more, and then the task just goes on. */
  private async askToWrite(screen: Screen, signal: AbortSignal): Promise<boolean> {
    const { words, item } = this.lastWriting!;
    const target = screen.labels.findIndex((label) => sameItem(label, item)) + 1;
    if (!target || isAppLockerScreen(screen)) return false;
    console.log("  could not write it, so asking them to");
    this.failedWritings = 0;
    this.lastWriting = null;
    await this.say(`यहाँ मुझसे लिखा नहीं जा रहा। जहाँ घेरा है, वहाँ दबाकर "${words}" लिख दीजिए। आगे मैं कर दूँगा।`, { target }, signal);
    return true;
  }

  private async fill(target: number, text: string, signal: AbortSignal) {
    const say = "मैं लिख देता हूँ।";
    const audio = await this.voice(say, signal);
    this.stayedQuiet = false;
    this.send({ type: "fill", say, audio, target, text });
  }

  /**
   * True if their own words name [app], or any app when it is left out, that is not the one on the screen. During a call
   * that is a clear wish to go there, while "आवाज़ कम है" is about the call.
   */
  private namesAnotherApp(text: string, screen: Screen, app?: string): boolean {
    return (this.device?.installedApps ?? []).some((one) =>
      (app === undefined || one.app === app) && one.app !== screen.app && !PART_OF_A_CALL.test(one.app) && mentionsApp(text, one.app, one.name));
  }

  /**
   * True if they only correct the question that they just heard: the other kind of call to the same person, or another
   * vehicle to the same place. Anything else, such as another place or other words to write, is asked for as always.
   */
  private correctsOnly(request: Request, text: string, refused: PendingRisky, screen: Screen): boolean {
    if (!this.autonomous || !this.taskApproved || !request.isNew || refused.app !== screen.app) return false;
    if (request.openApp && request.openApp !== screen.app) return false;
    if (request.chatWith && request.chatWith !== this.opened?.name) return false;
    if (request.askWhich.length || request.aboutPaper || request.setting || request.playMedia) return false;
    if (request.asksMessageMeaning || request.readsScreenText || request.readAfterNavigate) return false;
    if (request.messageText && request.messageText !== this.messageText) return false;
    if (request.callOnly || this.callOnly) return mayBeSamePerson(request.callOnly, this.callOnly);
    if (!RIDE_APP.test(screen.app) || !this.searchQuery) return false;
    return request.searchQuery ? placeSound(request.searchQuery) === placeSound(this.searchQuery) : vehiclesIn(text).length > 0;
  }

  /**
   * What the phone should open for this, unless that is on the screen already or would take them out of a call. An app
   * that they name themselves is opened in a call too, and the call goes on beside it.
   */
  private stillToOpen({ setting, openSetting, openApp }: Request, screen: Screen, namesApp: boolean): Pick<Request, "openSetting" | "openApp"> {
    // "और बड़ा" on the page with the slider must not lead them away from it; same when Clock is already open for alarms.
    const isThere =
      (setting !== "" && setting === this.setting && screen.app === this.settingApp) ||
      (openSetting === "alarms" && /clock|alarm|deskclock/i.test(screen.app));
    if (isThere || openApp === screen.app) return { openSetting: "", openApp: "" };
    if (isInCall(screen)) return { openSetting: "", openApp: namesApp ? openApp : "" };
    return { openSetting, openApp };
  }

  private async askForPhoto(say: string, signal: AbortSignal) {
    const audio = await this.voice(say, signal);
    this.send({ type: "photo", say, audio });
  }

  private async readPhoto(photo: string, signal: AbortSignal) {
    const said = this.turns.filter(({ who }) => who === "user").map(({ text }) => text);
    const language = paperLanguage(this.paperBefore ? [this.paperBefore, ...said] : said);
    console.log(`photo of a paper (${language})`);
    const paper = await readPaper(Uint8Array.fromBase64(photo), language, signal);
    signal.throwIfAborted();
    // With only the edge missing, it is told at once. Another photo was often worse, and they had to wait for it.
    if (paper.problem !== "blurred") return this.tellPaper(paper.text!, paper.problem, this.paperDetail, signal);

    this.badPhotos++;
    if (paper.text && paper.sameWords >= (this.poorReading?.sameWords ?? 0)) this.poorReading = { text: paper.text, sameWords: paper.sameWords };
    // One more photo is worth asking for, because a bill needs its amount. After that, they hear what can be said.
    if (this.poorReading && this.badPhotos >= PHOTOS_FOR_POOR) {
      console.log("  telling what is known, although it is blurred");
      return this.tellPaper(this.poorReading.text, "blurred", this.paperDetail, signal);
    }
    if (this.badPhotos < MAX_PHOTOS) return this.askForPhoto(TAKE_ANOTHER, signal);
    return this.say(NO_CLEAR_PHOTO, { done: true, callHome: true }, signal);
  }

  /** Explains a paper. If there is more on it than was told, they are asked whether they want to hear all of it. */
  private async tellPaper(text: string, lack: Lack | undefined, detail: Detail, signal: AbortSignal) {
    const { say, verdict } = await explainPaper(text, signal, lack, detail);
    signal.throwIfAborted();
    const isTold = verdict === "clear" || verdict === "unsure";
    const isLong = text.split(/\s+/).length >= LONG_PAPER;
    if (!isTold || !isLong || detail === "full" || lack === "blurred" || lack === "too small") {
      return this.say(say, { done: true, callHome: !isTold || lack === "blurred" }, signal);
    }
    this.paperText = { text, lack };
    this.asked = { kind: "paper", opensApp: false };
    const offer: Offer = { yes: "हाँ, पूरा पढ़ो", write: "", needsScreen: false };
    return this.say(`${say} ${HEAR_ALL}`, { listen: true, offer }, signal);
  }

  private async look(screen: Screen, why: "changed" | "interrupted" | "stuck", signal: AbortSignal) {
    if (why === "interrupted") this.lastStep = null; // They did not hear all of it, so it may be said again.
    console.log(`screen ${why}`);
    if (this.opening) {
      // WhatsApp may be slow, and then somebody else's chat is still open. Its title was there before.
      const { name, before } = this.opening;
      this.opened = { name, appeared: topOf(screen).filter((text) => !before.includes(text)) };
      this.opening = null;
    }
    this.didNotOpen = this.leaving !== null && sameView(this.leaving, screen);
    if (this.leaving) {
      this.settingApp = this.didNotOpen ? "" : screen.app;
      this.leaving = null;
    }
    if (isMessaging(screen.app)) this.wasAtMessages = true;
    // They were asked whether to go on, and only have to answer.
    if (this.asked?.kind === "paper") return this.send({ type: "wait", target: 0 });
    if (this.asked?.kind === "task") {
      if (why === "stuck") return this.askToGoOn(true, signal);
      return this.send({ type: "wait", target: 0 });
    }
    // In read-only screen reading mode, user-initiated reading arrives via "pick" or "speak"; ignore passive UI updates
    // (such as an Instagram video/scroll firing "screen interrupted") so Madad never restarts reading the same post.
    if (this.hasReadScreenText && this.readsScreenText && !this.readAfterNavigate) {
      console.log("  ignoring passive screen event during read-only text mode");
      return this.send({ type: "wait", target: 0 });
    }
    // The phone tells about a change while it is asked for the picture. Then that answer is lost, so it is asked once more.
    if (this.readsScreenText && !this.hasReadScreenText && !this.readAfterNavigate && isInPicture(screen, this.readQuestion)) {
      this.askedForSharp = true;
      return this.send({ type: "need_picture" });
    }
    // Clear stale clarification flag once the screen progresses on its own so a later task isn't treated as an answer.
    this.awaitingClarification = false;
    // Plain-code App Locker check: whenever an app asks for PIN/pattern/password/fingerprint, immediately pause cleanly
    // and tell the user to unlock the app and press Madad again — never tap "Use PIN" or loop back to Home.
    if (this.autonomous && this.taskApproved && isAppLockerScreen(screen)) {
      console.log(`  app locker detected (${screen.app}), asking user to unlock and press Madad again`);
      return this.say(APP_LOCKER_SAY, { done: true }, signal);
    }
    // Record visible error/blocker messages (e.g. "We don't service your drop location", "No results") into history
    // so subsequent turns remember the blocker even after a popup is dismissed.
    const blocker = this.autonomous && this.taskApproved ? detectScreenBlocker(screen) : "";
    if (blocker) {
      this.lastBlocker = blocker;
      const last = this.history.length - 1;
      if (last >= 0 && !this.history[last]!.includes(blocker)) {
        this.history[last] += ` → Screen showed: "${blocker}"`;
      } else if (last < 0) {
        this.history.push(`Screen showed: "${blocker}"`);
      }
    }
    // Fast-path pure "open <App>" tasks once the target app is open (skipping an extra ~1.3-2.2s vision call).
    if (
      this.autonomous &&
      this.taskApproved &&
      this.openOnly &&
      this.targetApp &&
      screen.app === this.targetApp &&
      !screen.labels.some(({ text }) => LOCK_PROMPT.test(text))
    ) {
      const name = screen.appName || this.device?.installedApps.find(({ app }) => app === this.targetApp)?.name || "ऐप";
      console.log(`  fast-path done: ${name} is open`);
      return this.say(`${name} खुल गया है। हो गया।`, { done: true }, signal);
    }
    // The page was opened directly, so one "back" too many leads out of the settings. Nobody finds a setting from there.
    if (this.autonomous && this.taskApproved && this.openedSetting && this.settingApp && !this.reopened && isHomeScreen(screen)) {
      console.log(`  that led out of the settings, so opening ${this.openedSetting} again`);
      this.reopened = true;
      this.leaving = screen;
      this.consecutiveSwipes = this.swipeReversals = 0;
      this.lastSwipeDir = "";
      this.history.push(`That led out of the settings, so the page "${this.openedSetting}" was opened once more. Going back from it leaves the settings`);
      return this.sendAct("open_setting", "सेटिंग्स फिर से खोल रहा हूँ।", { app: this.openedSetting }, signal);
    }
    const goingNowhere = this.stayedQuiet && Date.now() - this.lastSaidAt > SAY_AGAIN_AFTER_MS;
    const stuck = why === "stuck" || (why === "changed" && goingNowhere);
    if (await this.goOnWithErrand(screen, stuck, signal)) return;
    if (this.setting === "font_size") this.firstTextSize ??= textSlider(screen)?.range?.[2];
    if (this.autonomous && this.taskApproved && isPermissionQuestion(screen)) return this.askAboutPermission(screen, signal);
    const decision = await this.choose(screen, true, stuck, signal);
    if (this.autonomous && this.taskApproved) {
      await this.actAutonomous(decision, screen, signal);
    } else {
      await this.act(decision, screen, stuck ? "stuck" : "changed", signal);
    }
  }

  /** Says which button allows an app to use the camera and so on. They press it themselves, and then the task goes on. */
  private async askAboutPermission(screen: Screen, signal: AbortSignal) {
    const { say } = await this.choose(screen, false, false, signal, ON_PERMISSION_QUESTION);
    // Some phones hide these buttons from an app like Madad, but not from the picture of the screen.
    const button = screen.labels.find(({ text }) => ALLOWS.test(text.trim()))?.text.trim();
    const words = NAMES_A_BUTTON.test(say) && !/रहा\s+हूँ|रही\s+हूँ/u.test(say)
      ? say
      : `यह ऐप फ़ोन की कोई चीज़ इस्तेमाल करने की इजाज़त माँग रहा है। देनी हो तो ${button ? `“${button}”` : "इजाज़त देने वाला बटन"} दबाइए।`;
    console.log("  a permission is their own choice, so not pressing anything");
    return this.say(words, {}, signal);
  }

  /** Goes from the message to the app that needs the words, once these are known or copied. True if that was the answer. */
  private async goOnWithErrand(screen: Screen, stuck: boolean, signal: AbortSignal): Promise<boolean> {
    const { errand } = this;
    // They were asked already, and only have to answer.
    const isWaiting = this.asked?.opensApp && !stuck;
    if (errand?.stage === "find") {
      if (isWaiting && screen.labels.some(({ text }) => text.replace(/\s+/g, " ").includes(errand.words))) {
        this.send({ type: "wait", target: 0 });
        return true;
      }
      const words = await findWords(this.goal, screen, signal);
      signal.throwIfAborted(); // If they press "yes" meanwhile, it is still about the words that they were shown.
      if (!words) {
        this.asked = null;
        return false;
      }
      errand.words = words;
      this.asked = { kind: "errand", opensApp: true };
      const offer = { yes: "हाँ, लिख दो", write: words };
      await this.say(`यह मिला: ${words}। ${errand.appName} खोलकर मैं यह लिख दूँ?`, { listen: true, again: stuck, offer }, signal);
      return true;
    }
    if (errand?.stage === "copy") {
      if (screen.app === errand.app && this.wasAtMessages) {
        errand.stage = "paste"; // They went there by themselves.
        this.asked = null;
        return false;
      }
      if (isWaiting) {
        this.send({ type: "wait", target: 0 });
        return true;
      }
      const button = this.copyButton;
      const isCopied = button !== undefined && !screen.labels.some((label) => sameItem(label, button));
      if (!isCopied && !this.asked) return false;
      this.asked = { kind: "errand", opensApp: true };
      await this.say(`कॉपी हो गया। अब ${errand.appName} खोलें?`, { listen: true, again: stuck, offer: { yes: "हाँ, खोलो", write: "" } }, signal);
      return true;
    }
    return false;
  }

  /** The words that Madad may write into the box of this step, if there are any. */
  private wordsFor(decision: Decision, screen: Screen): string {
    if (decision.action !== "type") return "";
    const { errand } = this;
    if (!screen.labels[decision.target - 1]?.canWrite) {
      if (errand) console.log(`  the phone allows no writing in item ${decision.target}, see mayWriteIn in AppGuard.kt`);
      return "";
    }
    if (errand && (errand.stage !== "use" || errand.isWritten || errand.mayWrite === "no")) return "";
    const words = errand?.words ?? decision.write ?? "";
    return isWritable(words) && !isMessaging(screen.app) ? words : "";
  }

  /** The slider of the last step, if they have moved it since. */
  private movedSlider(screen: Screen): Question["moved"] {
    const last = this.lastStep;
    const before = last?.decision.action === "slide" ? itemOf(last) : undefined;
    const slider = otherwise(before, screen);
    return before && slider && { slider, before };
  }

  private async choose(screen: Screen, mayWait: boolean, stuck: boolean, signal: AbortSignal, extraHint = "") {
    const {
      turns, people, goal, callOnly, opened, device, initialState, latestState: deviceState, setting, didNotOpen,
      autonomous, taskApproved, searchQuery, fallbackQuery, usedFallbackQuery, triedQueries, alarmDate, changesAlarm, alarmLabel, vehicle, messageText,
      asksMessageMeaning, readsScreenText, readAfterNavigate, history,
    } = this;
    const isAutoActive = autonomous && taskApproved;
    const question: Question = {
      turns: [...turns], screen, people, goal, callOnly, opened,
      mayWait: mayWait && (!isAutoActive || this.consecutiveWaits < MAX_CONSECUTIVE_WAITS),
      stuck,
      device, deviceState, initialState, setting, didNotOpen, moved: this.movedSlider(screen),
      ...(this.errand && { errand: { ...this.errand } }),
      ...(isAutoActive && { autonomous: true }),
      explainMessageIntent: asksMessageMeaning,
      readScreenTextIntent: readsScreenText || readAfterNavigate,
      ...(searchQuery && { searchQuery }),
      ...(triedQueries.size > 0 && { triedQueries: [...triedQueries] }),
      ...(!usedFallbackQuery && fallbackQuery && { fallbackQuery }),
      ...(alarmDate && { alarmDate }),
      ...(changesAlarm && { changesAlarm }),
      ...(alarmLabel && { alarmLabel }),
      ...(extraHint && { extraHint }),
      ...(vehicle && { vehicle }),
      ...(messageText && { messageText }),
      ...(history.length && { history: [...history] }),
    };
    const decision = await decide(question, signal);
    signal.throwIfAborted();
    record(question, decision);
    return decision;
  }

  /** Handles `type: "pick"` for a tapped block, a whole-page read ("पूरा पेज पढ़ें"), or a scroll-and-read ("आगे पढ़ें"). */
  private async pickedText(target: number, mode: "block" | "page" | "more", screen: Screen, signal: AbortSignal) {
    this.readsScreenText = true;
    const question = this.readQuestion || this.turns.findLast(({ who }) => who === "user")?.text || "";
    if (mode === "page" || mode === "more" || target <= 0) {
      if (mode === "more") this.readDetail = "full";
      return this.readWholePage(screen, question, mode === "more" ? "more" : "page", signal);
    }
    return this.readPickedOrExplain(target, screen, question, signal);
  }

  /** Reads/translates all visible article/page text (or an e-paper screenshot when accessibility text is absent). */
  private async readWholePage(screen: Screen, question: string, mode: "page" | "more", signal: AbortSignal) {
    if (mode === "page") {
      this.readLines.clear();
      this.lastReadExcerpt = "";
      this.lastSpokenHindi = "";
    }
    const alreadyRead =
      mode === "more"
        ? [
            this.lastSpokenHindi ? `Already spoken in Hindi: ${this.lastSpokenHindi}` : "",
            this.lastReadExcerpt ? `Previous English lines: ${this.lastReadExcerpt}` : "",
          ]
            .filter(Boolean)
            .join("\n") || undefined
        : undefined;
    const extracted = extractPageText(screen, mode === "more" ? this.readLines : undefined);
    // Scanned e-paper / image-based newspaper page with no accessibility text: fall back to vision model on screenshot.
    if (extracted.rawChars < 25 || (mode === "page" && isInPicture(screen, question))) {
      // In the usual small picture, the vision model could not read a photo in the gallery, and made up what it says.
      if (!screen.isSharp && !this.askedForSharp) {
        this.askedForSharp = true;
        return this.send({ type: "need_picture" });
      }
      this.askedForSharp = false;
      if (!screen.screenshot) return this.say(PICTURE_NOT_CLEAR, { done: true }, signal);
      const picture = await readPaper(Uint8Array.fromBase64(screen.screenshot), paperLanguage([question]), signal, (text) => withoutButtons(text, screen), (screen.screenshotHalves ?? []).map((half) => Uint8Array.fromBase64(half)));
      signal.throwIfAborted();
      const text = picture.text?.trim() ?? "";
      if (!text) return this.say(PICTURE_NOT_CLEAR, { done: true }, signal);
      // A bill or a letter in the gallery is a paper too, with the same dangers. An e-paper is only news.
      if (!isBrowserOrNewsApp(screen.app, screen.appName)) {
        this.hasReadScreenText = true;
        return this.tellPaper(text, picture.problem === "blurred" ? "too small" : undefined, this.readDetail, signal);
      }
      if (picture.problem === "blurred") return this.say(PICTURE_NOT_CLEAR, { done: true }, signal);
      const say = await explainScreenText(text, question, signal, { scope: mode, detail: this.readDetail, alreadyRead });
      this.hasReadScreenText = true;
      this.lastSpokenHindi = [this.lastSpokenHindi, say].filter(Boolean).join(" ").slice(-500);
      return this.say(say, { target: 0, pickText: true, readMore: screen.canScrollDown === true }, signal);
    }
    // Scrolled to bottom and every visible paragraph was already read.
    if (mode === "more" && !extracted.text) {
      this.hasReadScreenText = true;
      return this.say("यहाँ तक सब पढ़ लिया है, नीचे और नया टेक्स्ट नहीं है।", { target: 0, pickText: true, readMore: false }, signal);
    }
    const say = await explainScreenText(extracted.text, question, signal, {
      scope: mode,
      detail: this.readDetail,
      alreadyRead,
    });
    for (const line of extracted.lines) this.readLines.add(line.replace(/\s+/g, " ").trim().toLowerCase());
    this.lastReadExcerpt = extracted.lines.slice(-2).join(" ").slice(0, 300);
    this.lastSpokenHindi = [this.lastSpokenHindi, say].filter(Boolean).join(" ").slice(-500);
    this.hasReadScreenText = true;
    return this.say(say, { target: 0, pickText: true, readMore: screen.canScrollDown === true }, signal);
  }

  private async readPickedOrExplain(target: number, screen: Screen, question: string, signal: AbortSignal) {
    const label = target > 0 ? screen.labels[target - 1] : undefined;
    const content = label ? `${label.text} ${label.more ?? ""}`.trim() : "";
    if (target <= 0 && isInPicture(screen, question)) return this.readWholePage(screen, question, "page", signal);
    if (!label || !content) {
      this.hasReadScreenText = true;
      return this.say(PICK_TEXT_SAY, { target: 0, pickText: true, openPicker: true }, signal);
    }
    // Run Prism fraud check + OTP warning on messaging apps, explicit scam questions, or links outside browser/news apps.
    // Never turn a blog/newspaper URL citation in Chrome/news apps into a bank-SMS/OTP warning.
    const needsFraudCheck =
      isMessaging(screen.app) ||
      this.asksMessageMeaning ||
      (LINK_IN_TEXT.test(content) && !isBrowserOrNewsApp(screen.app, screen.appName));
    if (needsFraudCheck) {
      const sender = titlesOf(screen).filter((title) => title !== screen.appName).join(", ");
      const { say, verdict } = await explainMessage(content, sender, signal);
      this.hasReadScreenText = true;
      return this.say(say, { target, callHome: verdict === "fraud", pickText: true }, signal);
    }
    const say = await explainScreenText(content, question, signal, { scope: "block", detail: this.readDetail });
    this.readLines.add(content.replace(/\s+/g, " ").trim().toLowerCase());
    this.lastReadExcerpt = content.slice(0, 300);
    this.hasReadScreenText = true;
    return this.say(say, { target, pickText: true, readMore: isBrowserOrNewsApp(screen.app, screen.appName) && screen.canScrollDown === true }, signal);
  }

  /**
   * True if neither the phone nor its slider says that the size of the text has changed since they asked, and the slider
   * is not at an end where it can go no further.
   */
  private sizeIsAsBefore(screen: Screen): boolean {
    const [before, now] = [this.initialState?.fontScale, this.latestState?.fontScale];
    if (!before || !now || Math.abs(before - now) > 0.01) return false;
    const range = textSlider(screen)?.range;
    if (!range) return true;
    const [min, max, current] = range;
    return current > min && current < max && (this.firstTextSize === undefined || this.firstTextSize === current);
  }

  /**
   * Checks the newest messages of the open chat before Madad helps to answer them. If one looks like a fraud, they are told
   * so instead, and nothing is written: they may not have asked whether it is true, because they believed it.
   */
  private async stopsForFraud(screen: Screen, signal: AbortSignal): Promise<boolean> {
    const messages = newestMessages(screen);
    const sender = titlesOf(screen).filter((title) => title !== screen.appName).join(", ");
    const checks = await Promise.all(messages.map(async (message) => {
      const known = this.checkedMessages.get(message);
      if (known) return known;
      const check = await checkMessage(message, sender, signal);
      if (check.verdict !== "unsure") this.checkedMessages.set(message, check); // It may only have failed.
      return check;
    }));
    signal.throwIfAborted();
    const at = checks.findIndex(({ verdict }) => verdict === "fraud");
    if (at < 0) return false;
    console.log("  a message in this chat looks like a fraud, so not helping to answer it");
    this.messageText = "";
    this.errand = null;
    this.pendingRisky = null;
    this.taskApproved = false;
    await this.say(stopReply(checks[at]!.trick, at === 0), { done: true, callHome: true }, signal);
    return true;
  }

  /** Executes an approved autonomous decision, pausing for confirmation on risky actions or loops. */
  private async actAutonomous(decision: Decision, screen: Screen, signal: AbortSignal, retriedCycle = false): Promise<void> {
    if (decision.kind !== "wait") this.consecutiveWaits = 0;
    switch (decision.kind) {
      case "wait":
        this.consecutiveWaits++;
        this.stayedQuiet = true;
        return this.send({ type: "wait", target: 0 });
      case "explain_text": {
        this.taskApproved = false;
        this.readsScreenText = true;
        this.readAfterNavigate = false;
        const question = this.readQuestion || this.turns.findLast(({ who }) => who === "user")?.text || "";
        if (decision.target === 0) return this.readWholePage(screen, question, "page", signal);
        return this.readPickedOrExplain(decision.target, screen, question, signal);
      }
      case "explain_message": {
        const label = screen.labels[decision.target - 1];
        const content = label ? `${label.text} ${label.more ?? ""}`.trim() : "";
        const needsFraudCheck = isMessaging(screen.app) || this.asksMessageMeaning || LINK_IN_TEXT.test(content);
        if (!needsFraudCheck) {
          // Never emit bank-SMS / OTP boilerplate on YouTube, Clock, or other non-messaging apps.
          const question = this.turns.findLast(({ who }) => who === "user")?.text || this.goal;
          if (content) {
            const say = await explainScreenText(content, question, signal, { scope: "block", detail: "summary" });
            return this.say(say, { done: true }, signal);
          }
          return this.readWholePage(screen, question, "page", signal);
        }
        const sender = titlesOf(screen).filter((title) => title !== screen.appName).join(", ");
        const { say, verdict } = await explainMessage(content, sender, signal);
        return this.say(say, { done: true, callHome: verdict === "fraud" }, signal);
      }
      case "ask":
        this.awaitingClarification = true;
        return this.say(decision.say, { target: decision.target, listen: true }, signal);
      case "done": {
        // The phone itself says how large the text is, and that is surer than what the model saw.
        if (this.setting === "font_size" && this.sizeIsAsBefore(screen)) {
          console.log(`  "done", but the text is still as large as before`);
          // The phone changes it only about a second after the slider has moved.
          if (!this.awaitsSize && /^(?:Slid|Tapped) /.test(this.history.at(-1) ?? "")) {
            this.awaitsSize = true;
            return this.send({ type: "wait", target: 0 });
          }
          if (retriedCycle) return this.say(SIZE_NOT_CHANGED, { done: true }, signal);
          const retryDecision = await this.choose(
            screen, false, true, signal,
            `STOP: It is not done. The text on the phone is exactly as large as when they asked. "100%" is only the normal size. Move the slider for the font size, or press "+" or "-" beside it. If that is not on this screen, find it.`,
          );
          return this.actAutonomous(retryDecision, screen, signal, true);
        }
        // "हटा दो" could also mean for good, so they hear which of the two it was.
        const onlyOff = this.goal.endsWith(ONLY_SWITCH_OFF);
        const n = this.alarmsOff;
        const say =
          onlyOff && n > 0
            ? `${n > 1 ? `${n} अलार्म` : "अलार्म"} बंद कर ${n > 1 ? "दिए हैं, मिटाए" : "दिया है, मिटाया"} नहीं।`
            : onlyOff && /हटा|मिटा|डिलीट/u.test(decision.say)
              ? "अलार्म बंद हैं, मिटाए नहीं।" // They were off already.
              : decision.say;
        return this.say(say, { done: true }, signal);
      }
      case "cannot_help":
        return this.say(decision.say, { done: true, callHome: true }, signal);
      case "step": {
        const item = screen.labels[decision.target - 1];
        const needsTarget =
          decision.action === "tap" || decision.action === "hold" || decision.action === "slide" || decision.action === "type";
        const showsCallButtons = decision.showsCallButtons === true && this.mayBeInCall;
        const actionable = decision.action !== "other" && (!needsTarget || decision.target > 0 || showsCallButtons);
        // Right after a press, the old page can still be there while its buttons are gone. "This does not work" would then
        // be wrong, and the good news follows a second later. So the phone looks again first.
        if (!actionable && decision.action !== "other" && this.lostTargets < MAX_LOST_TARGETS) {
          console.log("  nothing there to press, so looking again first");
          this.lostTargets++;
          return this.send({ type: "wait", target: 0 });
        }
        if (!actionable) {
          // Never speak the model's "दबा रहा हूँ" / "टाइप कर रहा हूँ" progress status when nothing is actually executed.
          const soundsLikeProgress = /रहा\s+हूँ|रही\s+हूँ/u.test(decision.say);
          const fallback =
            decision.action === "other" && !soundsLikeProgress
              ? decision.say
              : "यह विकल्प अपने आप नहीं हो पा रहा। आप एक बार देखकर कर दीजिए।";
          return this.say(fallback, { target: decision.target }, signal);
        }
        if (decision.action === "type") {
          const isComposeBox = Boolean(item && isChatComposeLabel(item));
          // The chat may have been opened only now. "Message..." is that of other apps, and not a comment under a video.
          if (isComposeBox && (isMessaging(screen.app) || /^(?:message|मैसेज)/i.test(item!.text)) && (await this.stopsForFraud(screen, signal))) return;
          let words = (decision.write ?? "").trim();
          if (!isWritable(words)) {
            console.log("  refusing to type unsafe or empty words autonomously");
            return this.say("मैं यह सुरक्षित रूप से नहीं लिख सकता। कृपया ख़ुद देख लीजिए।", { target: decision.target }, signal);
          }
          // The name of an alarm is no search: it stays as they said it, and "OK" is a press of its own.
          if (isClock(screen)) decision = { ...decision, submit: false };
          // Enforce search-language policy in code: English/Latin first, then at most 1 Hindi/Devanagari fallback (non-ride apps).
          if (!isComposeBox && !isClock(screen)) {
            const englishFirst =
              HAS_DEVANAGARI.test(words) &&
              HAS_LATIN.test(this.searchQuery) &&
              !HAS_DEVANAGARI.test(this.searchQuery) &&
              !this.triedQueries.has(this.searchQuery.trim().toLowerCase()) &&
              isWritable(this.searchQuery);
            if (englishFirst) {
              console.log(`  enforcing English-first search: "${this.searchQuery}" instead of "${words}"`);
              words = this.searchQuery.trim();
              decision = { ...decision, write: words };
            }
            const normalized = words.toLowerCase();
            if (this.triedQueries.has(normalized)) {
              const canTryHindiOnce =
                !this.usedFallbackQuery &&
                Boolean(this.fallbackQuery) &&
                isWritable(this.fallbackQuery) &&
                !this.triedQueries.has(this.fallbackQuery.trim().toLowerCase()) &&
                !RIDE_APP.test(screen.app);
              if (canTryHindiOnce) {
                console.log(`  "${words}" already tried; trying single Hindi fallback "${this.fallbackQuery}"`);
                words = this.fallbackQuery.trim();
                decision = { ...decision, write: words };
                this.usedFallbackQuery = true;
                this.searchQuery = words;
              } else {
                console.log(`  query "${words}" already tried and no fallback left, asking user`);
                this.awaitingClarification = true;
                const askText = RIDE_APP.test(screen.app)
                  ? "यह जगह यहाँ नहीं मिल रही। क्या कोई और नाम या पास की जगह बताइए?"
                  : "यह नाम यहाँ नहीं मिला। क्या फ़ोन में यह किसी और नाम या स्पेलिंग से सेव है?";
                return this.say(askText, { listen: true }, signal);
              }
            }
          }
        }
        if (decision.action === "swipe") {
          const dir = decision.direction ?? "up";
          const hasBottomCompose = screen.labels.some(
            (label) => label.role === "input" && label.box[1] > 650 && isChatComposeLabel(label),
          );
          // Plain-code stop: if the user asked to open messages and a chat is already open, don't endlessly scroll history.
          if (this.taskOpensMessages && !this.taskWantsScroll && hasBottomCompose) {
            console.log("  open chat is already visible, stopping instead of scrolling chat history");
            return this.say("मैसेज खुल गए हैं। आप ऊपर-नीचे स्क्रॉल करके देख सकते हैं। हो गया।", { done: true }, signal);
          }
          // Asked only once: a page that loads more at its end lets them go on.
          if (dir === "up" && screen.canScrollDown === false && screen.canScrollUp === true && !retriedCycle) {
            console.log("  already at the end of the list, so asking for another step");
            const retryDecision = await this.choose(
              screen, false, true, signal,
              `STOP: This list is already at its end, so swiping up shows nothing new. If everything they wanted is done, use "done". Otherwise choose another step.`,
            );
            return this.actAutonomous(retryDecision, screen, signal, true);
          }
          const isOpposite =
            (this.lastSwipeDir === "up" && dir === "down") ||
            (this.lastSwipeDir === "down" && dir === "up") ||
            (this.lastSwipeDir === "left" && dir === "right") ||
            (this.lastSwipeDir === "right" && dir === "left");
          const nextReversals = isOpposite ? this.swipeReversals + 1 : this.swipeReversals;
          // Allow 1 overshoot reversal (e.g. scrolled past YouTube's Share button and scrolling back up);
          // stop on true oscillation (up -> down -> up) or MAX_CONSECUTIVE_SWIPES.
          const mostSwipes = this.setting && (screen.app === this.settingApp || isClock(screen)) ? MAX_SWIPES_IN_SETTINGS : MAX_CONSECUTIVE_SWIPES;
          if (nextReversals >= 2 || this.consecutiveSwipes >= mostSwipes) {
            console.log(`  stopping autonomous swipe loop (consecutive=${this.consecutiveSwipes}, reversals=${nextReversals}, dir=${dir}, last=${this.lastSwipeDir})`);
            const say = this.taskOpensMessages
              ? "मैसेज खुल गए हैं। आप ऊपर-नीचे स्क्रॉल करके देख सकते हैं। हो गया।"
              : this.taskWantsScroll
              ? "मैंने स्क्रॉल कर दिया है। आगे आप देखकर चुन लीजिए।"
              : "मैंने यहाँ ढूँढा, पर वह नहीं मिला। काम पूरा नहीं हो पाया।";
            return this.say(say, { done: true }, signal);
          }
        }
        if (this.autoSteps >= MAX_AUTO_STEPS) {
          console.log("  reached autonomous step limit, asking whether to go on");
          return this.askToGoOn(false, signal);
        }
        const saidPaid = this.turns.some(({ who, text }) => who === "user" && PAID_OFFER.test(text));
        if (isPaidOffer(item) && !saidPaid) {
          const offer = [item!.text, item!.more].filter(Boolean).join(" ").slice(0, 80);
          console.log(`  "${offer}" costs money and they did not ask for it, so not pressing it`);
          if (retriedCycle) return this.say(COSTS_MONEY, { done: true }, signal);
          const retryDecision = await this.choose(
            screen, false, true, signal,
            `STOP: Never tap item ${decision.target} ("${offer}"). It costs money, and they did not ask for that. Choose the best option that is free, such as the highest quality without "Premium", or close the offer. If there is no free way, use "ask".`,
          );
          return this.actAutonomous(retryDecision, screen, signal, true);
        }
        // The phone can be asked before the button has got its new name. A second press would turn the camera back.
        const lastHist = this.history.at(-1) ?? "";
        if (decision.action === "tap" && item && FLIP_CAMERA.test(item.text) && lastHist.startsWith(`Tapped "${item.text}"`) && !lastHist.includes("failed on device")) {
          if (!SAYS_WHICH_CAMERA.test(item.text)) {
            console.log("  the camera was just switched, so not pressing that again");
            return this.say("कैमरा बदल दिया है। हो गया।", { done: true }, signal);
          }
          if (!this.awaitsFlip) {
            console.log("  the camera was just switched, so looking again first");
            this.awaitsFlip = true;
            return this.send({ type: "wait", target: 0 });
          }
        }
        const key = autoStepKey(decision, item);
        const sliderMoved = decision.action === "slide" && Boolean(this.lastAutoScreen && otherwise(item, this.lastAutoScreen));
        if (key === this.lastAutoKey && this.lastAutoScreen && sameView(this.lastAutoScreen, screen) && !sliderMoved) {
          if (++this.repeatedAuto >= 2) {
            console.log("  autonomous action repeated without screen change, asking user");
            const stuckSay =
              decision.action === "slide"
                ? "यह स्लाइडर अपने आप नहीं खिसक पा रहा। जहाँ नारंगी घेरा है, वहाँ उँगली रखकर खिसकाइए।"
                : "यह बटन अपने आप काम नहीं कर रहा। आप एक बार दबा दीजिए।";
            return this.say(stuckSay, { target: decision.target }, signal);
          }
        } else {
          this.repeatedAuto = 0;
          // Multi-step cycle breaker (catches 2-, 3-, 4-step loops like Tap D-Mart -> Tap Okay -> Tap D-Mart).
          const isCycle = this.recentAutoSteps.some((entry) => {
            if (entry.key !== key) return false;
            if (decision.action === "slide") return sameView(entry.screen, screen) && !otherwise(item, entry.screen);
            if (decision.action === "swipe") return sameView(entry.screen, screen);
            return samePage(entry.screen, screen);
          });
          if (isCycle) {
            // If there is no app blocker (just a UI exploration miss, e.g. wrong menu or time picker),
            // give the model ONE reasoned corrective retry to pick a different element before giving up.
            if (!this.lastBlocker && !retriedCycle) {
              const triedDesc = item?.text ? `${decision.action} on "${item.text}"` : decision.action;
              console.log(`  multi-step cycle detected (${key}) with no blocker; retrying once with corrective guidance`);
              const retryDecision = await this.choose(
                screen,
                false,
                true,
                signal,
                `STOP: You already tried ${triedDesc} on this screen and it led back here without achieving the goal (see <history>). Do NOT repeat ${triedDesc}! Look closely at the screenshot and pick a DIFFERENT element on screen (e.g. an expand arrow instead of time digits, the video player area instead of a recommended video's menu, or another button/tab). Only use "ask" if no other valid UI element exists.`,
              );
              return this.actAutonomous(retryDecision, screen, signal, true);
            }
            console.log(`  multi-step cycle detected (${key}), asking user`);
            this.awaitingClarification = true;
            return this.say(blockerPrompt(this.lastBlocker), { listen: true }, signal);
          }
        }
        if (decision.risky) {
          // What is in the box may be there from before, or shared from another app.
          if (item && SEND_BUTTON.test(item.text.trim()) && isMessaging(screen.app) && (await this.stopsForFraud(screen, signal))) return;
          const gate = await checkActionGate(
            {
              goal: this.goal,
              screen,
              item,
              note: decision.note ?? "",
              confirmSay: decision.confirmSay ?? "",
              startsCall: decision.startsCall,
              approvedSummary: this.approvedCommits.join("; "),
            },
            signal,
          );
          if (!gate.ask) {
            console.log(`  gate skipped confirmation (${gate.reason}) for "${item?.text || "item"}"`);
            return this.executeDecision(decision, screen, false, signal);
          }
          this.pendingRisky = { decision, app: screen.app, item };
          this.asked = { kind: "risky", opensApp: false };
          const yes = decision.startsCall
            ? "हाँ, कॉल लगाओ"
            : item && /unsend|अनसेंड/i.test(item.text)
            ? "हाँ, अनसेंड करो"
            : item && /\bsend\b|भेज/i.test(item.text)
            ? "हाँ, भेज दो"
            : item && /book|बुक/i.test(item.text)
            ? "हाँ, बुक करो"
            : "हाँ, कर दो";
          // They hear the saved name, and not the one they said. It is how they notice if Madad found somebody else.
          // Only right after the number was filled in: later, or if that failed, the Phone app can show another one.
          const callsDialed = decision.startsCall && isDialer(screen.app) && this.dialed !== "" && this.history.at(-1) === filledIn(this.dialed);
          const question = callsDialed
            ? this.showsNumber ? `${this.dialed} का नंबर यह रहा। कॉल लगा दूँ?` : `${this.dialed} को कॉल लगा दूँ?`
            : decision.confirmSay || (item?.text ? `क्या "${item.text}" पर दबा दूँ?` : "क्या यह बटन दबा दूँ?");
          return this.say(question, {
            target: decision.target,
            listen: true,
            offer: { yes, write: "", kind: "risky", needsScreen: false },
          }, signal);
        }
        return this.executeDecision(decision, screen, false, signal);
      }
    }
  }

  private async executeDecision(decision: Decision, screen: Screen, risky: boolean, signal: AbortSignal) {
    const item = screen.labels[decision.target - 1];
    const labelName = item?.text || `item ${decision.target}`;
    this.awaitsSize = false;
    this.awaitsFlip = false;
    this.lostTargets = 0;
    this.mayBeInCall =
      decision.startsCall === true || (!risky && (isInCall(screen) || (this.mayBeInCall && decision.showsCallButtons === true)));
    this.switchesAlarmOff = decision.action === "tap" && isAlarmOn(item, screen);
    const slideDir: SwipeDirection = decision.direction === "left" ? "left" : "right";
    const note =
      decision.action === "tap" ? (decision.target ? `Tapped "${labelName}"` : "Touched the middle of the screen, so that the buttons of the call come back")
      : decision.action === "hold" ? `Held "${labelName}"`
      : decision.action === "slide" ? `Slid "${labelName}" ${slideDir}${decision.percent !== undefined ? ` to ${decision.percent}%` : ""}`
      : decision.action === "type" ? `Typed "${decision.write}" into "${labelName}"${decision.submit ? " and submitted" : ""}`
      : decision.action === "swipe" ? `Swiped ${decision.direction ?? "up"}`
      : decision.action === "back" ? "Went back"
      : "Went to home screen";
    const briefNote = decision.note ? ` (${decision.note.replace(/\s+/g, " ").trim().slice(0, 90)})` : "";
    this.history.push(`${note}${briefNote}`);
    this.awaitsSize = false;
    this.autoSteps++;
    if (decision.action === "swipe") {
      const dir = decision.direction ?? "up";
      const reversed =
        (this.lastSwipeDir === "up" && dir === "down") ||
        (this.lastSwipeDir === "down" && dir === "up") ||
        (this.lastSwipeDir === "left" && dir === "right") ||
        (this.lastSwipeDir === "right" && dir === "left");
      if (reversed) this.swipeReversals++;
      this.consecutiveSwipes++;
      this.lastSwipeDir = dir;
    } else {
      this.consecutiveSwipes = 0;
      this.swipeReversals = 0;
      this.lastSwipeDir = "";
    }
    const writes = decision.action === "type" && item && decision.write ? { words: decision.write.trim(), item } : null;
    if (!writes || writes.words.toLowerCase() !== this.lastWriting?.words.toLowerCase()) this.failedWritings = 0;
    this.lastWriting = writes;
    const stepKey = autoStepKey(decision, item);
    const snapshot: Screen = { ...screen, screenshot: undefined };
    this.lastAutoKey = stepKey;
    this.lastAutoScreen = snapshot;
    this.recentAutoSteps.push({ key: stepKey, screen: snapshot });
    if (this.recentAutoSteps.length > MAX_RECENT_AUTO) {
      this.recentAutoSteps.splice(0, this.recentAutoSteps.length - MAX_RECENT_AUTO);
    }
    if (decision.action === "type" && decision.write && !isClock(screen) && !(item && isChatComposeLabel(item))) {
      const normalized = decision.write.trim().toLowerCase();
      this.triedQueries.add(normalized);
      this.lastTypedQuery = normalized;
      if (this.fallbackQuery && normalized === this.fallbackQuery.trim().toLowerCase()) {
        this.usedFallbackQuery = true;
      }
      this.lastBlocker = "";
    } else {
      this.lastTypedQuery = "";
    }
    return this.sendAct(
      decision.action as AutoAction,
      decision.say,
      {
        ...(decision.target > 0 && { target: decision.target }),
        ...(decision.write && { text: decision.write }),
        ...(decision.submit && { submit: true }),
        ...(decision.action === "swipe" && { direction: decision.direction ?? "up" }),
        ...(decision.action === "slide" && { direction: slideDir, ...(decision.percent !== undefined && { percent: decision.percent }) }),
        ...(risky && { risky: true }),
      },
      signal,
      item ? `${nameOf(item).slice(0, 40)}, ${item.role}` : "",
    );
  }

  private async sendAct(
    action: AutoAction,
    say: string,
    more: {
      target?: number;
      text?: string;
      submit?: boolean;
      app?: string;
      direction?: "up" | "down" | "left" | "right";
      percent?: number;
      hour?: number;
      minute?: number;
      days?: number[];
      risky?: boolean;
      openOnly?: boolean;
    },
    signal: AbortSignal,
    /** What it is done to, for the log. The numbers alone do not tell afterwards what was pressed. */
    on = "",
  ) {
    // Only block on TTS for risky confirmations; intermediate and launch acts execute immediately while showing text on the card.
    const speak = more.risky === true;
    const audio = say && speak ? await this.voice(say, signal) : "";
    if (say && !speak) {
      this.remember({ who: "madad", text: say });
      this.lastSaidAt = Date.now();
    }
    console.log(
      `  act: ${action}${more.target ? ` #${more.target}` : ""}${on ? ` (${on})` : ""}${more.app ? ` ${more.app}` : ""}${more.text ? ` "${more.text}"` : ""}${more.submit ? " [submit]" : ""}${more.direction ? ` ${more.direction}` : ""}${more.percent !== undefined ? ` ${more.percent}%` : ""}${more.hour !== undefined && more.minute !== undefined ? ` ${formatAlarmTime({ hour: more.hour, minute: more.minute })}` : ""}${more.days?.length ? ` days=[${more.days.join(",")}]` : ""}${more.risky ? " [risky]" : ""}`,
    );
    this.stayedQuiet = false;
    this.send({ type: "act", say, audio, action, ...more });
  }

  private async act(decision: Decision, screen: Screen, why: "changed" | "stuck", signal: AbortSignal) {
    switch (decision.kind) {
      case "wait":
        // The ring stays where the last step put it.
        this.stayedQuiet = true;
        return this.send({ type: "wait", target: 0 });
      case "explain_text": {
        const lastUser = this.turns.findLast(({ who }) => who === "user")?.text ?? "";
        return this.readPickedOrExplain(decision.target, screen, lastUser, signal);
      }
      case "explain_message": {
        const label = screen.labels[decision.target - 1];
        const content = label ? `${label.text} ${label.more ?? ""}`.trim() : "";
        const needsFraudCheck = isMessaging(screen.app) || this.asksMessageMeaning || LINK_IN_TEXT.test(content);
        if (!needsFraudCheck) {
          // Never emit bank-SMS / OTP boilerplate on YouTube, Clock, or other non-messaging apps.
          const question = this.turns.findLast(({ who }) => who === "user")?.text || this.goal;
          if (content) {
            const say = await explainScreenText(content, question, signal, { scope: "block", detail: "summary" });
            return this.say(say, { done: true }, signal);
          }
          return this.readWholePage(screen, question, "page", signal);
        }
        const sender = titlesOf(screen).filter((title) => title !== screen.appName).join(", ");
        const { say, verdict } = await explainMessage(content, sender, signal);
        return this.say(say, { done: true, callHome: verdict === "fraud" }, signal);
      }
      case "ask":
      case "step": {
        // The picture is large and no longer needed.
        const step: Step = { decision, screen: { ...screen, screenshot: undefined } };
        const again = this.lastStep !== null && isRepeat(this.lastStep, step);
        const item = itemOf(step);
        if (this.errand?.stage === "copy" && item && COPY_BUTTON.test(item.text)) this.copyButton = item;
        if (again && why !== "stuck") {
          console.log("  same step as before, so staying quiet");
          this.stayedQuiet = true;
          // Quiet means the ring must not wander off to something else either.
          const target = sameItem(itemOf(this.lastStep!), itemOf(step)) ? decision.target : 0;
          return this.send({ type: "wait", target });
        }
        const words = this.wordsFor(decision, screen);
        if (words && this.errand?.mayWrite === "yes") return this.fill(decision.target, words, signal);
        if (words) {
          this.errand ??= { stage: "use", words, app: screen.app, appName: screen.appName, mayWrite: "unasked", isWritten: false };
          this.asked = { kind: "errand", box: screen.labels[decision.target - 1]!, opensApp: false };
          const offer = { yes: "हाँ, लिख दो", write: words };
          await this.say(`यहाँ "${words}" लिखना है। मैं लिख दूँ?`, { target: decision.target, listen: true, again: again || why === "stuck", offer }, signal);
          this.lastStep = step;
          return;
        }
        // An answer to a screen where nothing happens never earns new patience. Otherwise a model that
        // words or picks the step differently each time would keep Madad talking to an empty room.
        const said = { target: decision.target, again: again || why === "stuck", listen: decision.kind === "ask" };
        await this.say(decision.say, said, signal);
        this.lastStep = step;
        return;
      }
      case "done":
      case "cannot_help":
        return this.say(decision.say, { done: true, callHome: decision.kind === "cannot_help" }, signal);
    }
  }

  /** At most one of the three is set. See ServerMessage. */
  private async sayBack(text: string, { open = "", openSetting = "", openApp = "" }, signal: AbortSignal) {
    const audio = await this.voice(text, signal);
    this.send({ type: "understood", say: text, audio, open, ...(openSetting && { openSetting }), ...(openApp && { openApp }) });
  }

  private async say(
    text: string,
    how: { target?: number; again?: boolean; done?: boolean; listen?: boolean; callHome?: boolean; offer?: Offer; pickText?: boolean; openPicker?: boolean; readMore?: boolean; choices?: string[] },
    signal: AbortSignal,
  ) {
    const { target = 0, again = false, done = false, listen = false, callHome = false, offer, pickText = false, openPicker = false, readMore = false, choices = [] } = how;
    const audio = await this.voice(text, signal);
    if (!offer) this.asked = null; // The two buttons are gone, so a later "हाँ" is about something else.
    this.stayedQuiet = false;
    this.send({
      type: "say", say: text, audio, target, again, done, listen, callHome,
      ...(offer && { offer }),
      ...(pickText && { pickText }),
      ...(openPicker && { openPicker }),
      ...(readMore && { readMore }),
      ...(choices.length && { choices }),
    });
    if (done) this.forget();
  }

  /** Makes the audio, and remembers that it was said. Empty if the voice failed: the phone has its own. */
  private async voice(text: string, signal: AbortSignal): Promise<string> {
    let audio = "";
    try {
      audio = await synthesize(text, signal);
    } catch (error) {
      if (!signal.aborted) console.error("  voice failed:", error);
    }
    signal.throwIfAborted();
    console.log(`says: ${text}`);
    this.remember({ who: "madad", text });
    this.lastSaidAt = Date.now();
    return audio;
  }

  private forget() {
    this.turns = [];
    this.goal = "";
    this.callOnly = "";
    this.aboutPaper = false;
    this.badPhotos = 0;
    this.poorReading = null;
    this.paperText = null;
    this.paperDetail = "summary";
    this.paperBefore = "";
    this.opening = null;
    this.opened = undefined;
    this.device = this.initialState = this.latestState = undefined;
    this.setting = this.settingApp = "";
    this.leaving = null;
    this.didNotOpen = false;
    this.errand = null;
    this.asked = null;
    this.wasAtMessages = false;
    this.copyButton = undefined;
    this.lastStep = null;
    this.stayedQuiet = false;
    this.autonomous = false;
    this.taskApproved = false;
    this.awaitingClarification = false;
    this.targetApp = "";
    this.openOnly = false;
    this.taskOpensMessages = false;
    this.taskWantsScroll = false;
    this.pendingTask = null;
    this.pendingRisky = null;
    this.contactWish = null;
    this.spoken = null;
    this.contactNames = [];
    this.dialed = "";
    this.showsNumber = false;
    this.choices = [];
    this.openedSetting = "";
    this.reopened = false;
    this.pendingAlarm = null;
    this.alarmDate = "";
    this.changesAlarm = false;
    this.alarmLabel = "";
    this.alarmsOff = 0;
    this.switchesAlarmOff = false;
    this.lostTargets = 0;
    this.mayBeInCall = false;
    this.searchQuery = "";
    this.fallbackQuery = "";
    this.usedFallbackQuery = false;
    this.triedQueries.clear();
    this.lastTypedQuery = "";
    this.lastWriting = null;
    this.vehicle = "";
    this.awaitsFlip = false;
    this.messageText = "";
    this.asksMessageMeaning = false;
    this.readsScreenText = false;
    this.hasReadScreenText = false;
    this.readAfterNavigate = false;
    this.readDetail = "summary";
    this.readQuestion = "";
    this.readLines.clear();
    this.lastReadExcerpt = "";
    this.lastSpokenHindi = "";
    this.history = [];
    this.autoSteps = 0;
    this.consecutiveSwipes = 0;
    this.swipeReversals = 0;
    this.consecutiveWaits = 0;
    this.lastSwipeDir = "";
    this.recentEarlier = [];
    this.lastAutoKey = "";
    this.lastAutoScreen = null;
    this.repeatedAuto = 0;
    this.recentAutoSteps = [];
    this.lastBlocker = "";
    this.approvedCommits = [];
    this.checkedMessages.clear();
  }

  private remember(turn: Turn) {
    this.turns.push(turn);
    if (this.turns.length > MAX_TURNS) this.turns.splice(0, this.turns.length - MAX_TURNS);
  }
}
