import { beforeEach, describe, expect, test } from "bun:test";
import { opensMessagesDirectly, wantsToStop, yesOrNo } from "./errand.ts";
import { fake, request, resetFake, step } from "./fake-sarvam.ts";
import type { ClientMessage, DeviceContext, Earlier, Label, Screen, ServerMessage } from "./protocol.ts";
import { alarmIsSet, cleanMixedSearchQuery, isPureOpenAppRequest, matchPlainOpenAppUtterance, onlyTheMessage, parseAlarmSchedule, parseAlarmTime, understand } from "./request.ts";
import { isKeytermEcho } from "./sarvam.ts";
import { isAppLockerScreen, isFillerNoise, Session } from "./session.ts";
import { actsOnMessage, asksAboutMessage, extractPageText, isBrowserOrNewsApp, isInPicture, newestMessages, withoutButtons } from "./sms.ts";
import { placeSound, RISKY_BUTTON, vehicleIn } from "./steps.ts";

type Speak = Extract<ClientMessage, { type: "speak" }>;
type Of<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;

let sent: ServerMessage[];
let session: Session;

beforeEach(() => {
  resetFake();
  sent = [];
  session = new Session((message) => sent.push(message));
});

const all = <T extends ServerMessage["type"]>(type: T) => sent.filter((m): m is Of<T> => m.type === type);

const INSTAGRAM = "com.instagram.android";
const WHATSAPP = "com.whatsapp";
const MESSAGES = "com.google.android.apps.messaging";
const SPOTIFY = "com.spotify.music";
const YT_MUSIC = "com.google.android.apps.youtube.music";
const YOUTUBE = "com.google.android.youtube";

const DEVICE: DeviceContext = {
  info: { manufacturer: "Nothing", brand: "Nothing", model: "A142", sdkInt: 36, androidVersion: "16", locale: "en-IN", osSkin: "nothingos", navigation: "gestures" },
  availableSettings: ["display", "sound", "wifi"],
  installedApps: [
    { app: INSTAGRAM, name: "Instagram" },
    { app: WHATSAPP, name: "WhatsApp" },
    { app: MESSAGES, name: "Messages" },
    { app: SPOTIFY, name: "Spotify" },
    { app: YT_MUSIC, name: "YT Music" },
    { app: YOUTUBE, name: "YouTube" },
  ],
};

const label = (text: string, top: number, more: Partial<Label> = {}): Label => ({
  text, role: "button", box: [0, top, 1000, top + 50], tappable: true, ...more,
});
const page = (app: string, appName: string, ...labels: Label[]): Screen => ({ app, appName, title: appName, labels });

const HOME = page("com.nothing.launcher", "Launcher", label("Instagram", 100), label("Spotify", 200), label("WhatsApp", 300));
const IG_HOME = page(INSTAGRAM, "Instagram", label("Home", 900), label("Messages", 40), label("Search", 900));
const IG_INBOX = page(INSTAGRAM, "Instagram", label("Search", 100, { role: "input" }), label("Shubham", 250, { more: "Kal milte hain" }));
const IG_CHAT = page(
  INSTAGRAM,
  "Instagram",
  label("Back", 40),
  label("Shubham", 40),
  label("Kal milte hain", 500, { role: "text", tappable: false }),
  label("Message...", 900, { role: "input" }),
);
const SMS_LIST = page(MESSAGES, "Messages", label("Search messages", 40), label("VM-BANKIN", 200));
const RAPIDO = "com.rapido.passenger";

const speak = (more: Partial<Speak> = {}): ClientMessage => ({
  type: "speak", audio: "", names: ["Shubham", "Ashu"], openable: ["Shubham", "Ashu"], device: DEVICE, autonomous: true, screen: HOME, ...more,
});
const permit = (allowed: boolean, screen: Screen): ClientMessage => ({ type: "permission", allowed, screen });
const screenMsg = (screen: Screen, acted?: boolean): ClientMessage => ({ type: "screen", why: "changed", screen, acted });

const appWish = (changes: object = {}) =>
  request({
    call: "none", who: "", is_about_person: false, setting: "none",
    search_query: "", play_media: false, needs_other_app: false, confirm_say: "",
    ...changes,
  });

describe("Instagram messages regression (exact failure cases from server log)", () => {
  const OPENED_IG: Earlier = { secondsAgo: 20, asked: "तुम मुझे Instagram खोल के दो।", appName: "Launcher", answer: "इंस्टाग्राम खुल गया है।" };

  test("stays in Instagram for 'इसपे मुझे शुभम ने जो messages भेजे थे वो messages खोलो' and never hijacks to Messages", async () => {
    fake.heard = "इसपे मुझे शुभम ने जो messages भेजे थे वो messages खोलो।";
    fake.goesOn = 0.51;
    // Even if errand planner were ever called, it would try to redirect to Messages.
    fake.errand = { goal: "Open messages", app_name: "Instagram", in_message: true, message_app: "Messages" };
    fake.replies = [
      appWish({
        goal: "Open the messages sent by Shubham on Instagram",
        who: "शुभम", is_about_person: true, app_name: "Instagram", search_query: "Shubham",
        needs_other_app: false, say: "इंस्टाग्राम में शुभम के मैसेज खोलते हैं।",
        confirm_say: "मैं Instagram में शुभम के मैसेज खोल दूँ?",
      }),
      step({ action: "tap", target: 2, say: "Messages खोल रहा हूँ।", risky: false }),
      step({ action: "tap", target: 2, say: "शुभम की चैट खोल रहा हूँ।", risky: false }),
      step({ kind: "done", action: "other", target: 0, say: "शुभम के मैसेज खुल गए हैं। हो गया।" }),
    ];

    await session.handle(speak({ screen: IG_HOME, earlier: [OPENED_IG] }));
    // Understand received the open screen app ("Instagram"), and planErrand never ran.
    expect(fake.asked[0]).toContain("The app open on the screen right now: Instagram");
    expect(fake.planned).toEqual([]);
    // Starts safe navigation immediately (no upfront task confirmation nag, and never hijacks to Messages).
    expect(all("understood")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2 });

    await session.handle(screenMsg(IG_INBOX, true));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2 });
    expect(fake.asked.at(-1)).toContain("Tapped");
    await session.handle(screenMsg(IG_CHAT, true));
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "शुभम के मैसेज खुल गए हैं। हो गया।" });
  });

  test("opens Instagram (NOT WhatsApp or Messages) for 'Instagram पे शुभम ने जो मुझे Message भेजे हैं वो खोलो' even if Shubham is saved", async () => {
    fake.heard = "Instagram पे शुभम ने जो मुझे Message भेजे हैं वो खोलो।";
    fake.goesOn = 0.96;
    fake.errand = { goal: "Open messages", app_name: "Instagram", in_message: true, message_app: "" };
    fake.replies = [
      appWish({
        goal: "Open the messages sent by Shubham on Instagram",
        who: "शुभम", is_about_person: true, app_name: "Instagram", search_query: "Shubham",
        needs_other_app: false, say: "इंस्टाग्राम में शुभम के मैसेज खोलते हैं।",
        confirm_say: "मैं Instagram खोलकर शुभम के मैसेज खोल दूँ?",
      }),
    ];

    await session.handle(speak({ screen: SMS_LIST, earlier: [OPENED_IG] }));
    expect(fake.planned).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: INSTAGRAM });
  });

  test("defense in depth: opensMessagesDirectly blocks cross-app errand even in guided mode", async () => {
    expect(opensMessagesDirectly("इसपे मुझे शुभम ने जो messages भेजे थे वो messages खोलो।")).toBe(true);
    expect(opensMessagesDirectly("Instagram पे शुभम ने जो मुझे Message भेजे हैं वो खोलो।")).toBe(true);
    expect(opensMessagesDirectly("Neha ने जो पता भेजा है वहाँ Rapido कर दो")).toBe(false);

    fake.heard = "Instagram पे शुभम ने जो मुझे Message भेजे हैं वो खोलो।";
    fake.goesOn = 0.96;
    fake.errand = { goal: "Open messages", app_name: "Instagram", in_message: true, message_app: "Messages" };
    // Even if needs_other_app were omitted/true, opensMessagesDirectly prevents the Messages hijack!
    fake.replies = [
      request({
        goal: "Open Shubham's messages on Instagram", call: "none", who: "शुभम",
        is_about_person: true, app_name: "Instagram", say: "इंस्टाग्राम खोलते हैं।",
      }),
    ];
    await session.handle(speak({ autonomous: false, screen: SMS_LIST, earlier: [OPENED_IG] }));
    expect(sent.at(-1)).toMatchObject({ type: "understood", openApp: INSTAGRAM });
  });
});

describe("Spotify and YouTube Music autonomous playback", () => {
  test("triggers play_media directly on Spotify without upfront permission nag", async () => {
    fake.heard = "Spotify पे Kesariya गाना चलाओ";
    fake.replies = [
      appWish({
        goal: "Play Kesariya on Spotify", app_name: "Spotify", search_query: "Kesariya", play_media: true,
        say: "Spotify पर Kesariya चलाते हैं।", confirm_say: "मैं Spotify पर Kesariya चला दूँ?",
      }),
      step({ kind: "done", action: "other", target: 0, say: "Kesariya चल रहा है। हो गया।" }),
    ];

    await session.handle(speak());
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "play_media", app: SPOTIFY, text: "Kesariya" });

    await session.handle(screenMsg(page(SPOTIFY, "Spotify", label("Kesariya", 700), label("Pause", 850)), true));
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true });
  });

  test("resolves YouTube Music to installed 'YT Music' label and triggers play_media", async () => {
    fake.heard = "YouTube Music पे Arijit Singh के गाने लगाओ";
    fake.replies = [
      appWish({
        goal: "Play Arijit Singh songs on YouTube Music", app_name: "YouTube Music", search_query: "Arijit Singh", play_media: true,
        say: "YouTube Music पर Arijit Singh के गाने चलाते हैं।", confirm_say: "मैं YT Music पर Arijit Singh चला दूँ?",
      }),
    ];

    await session.handle(speak());
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "play_media", app: YT_MUSIC, text: "Arijit Singh" });
  });
});

describe("Risky-action confirmation gates", () => {
  test("safe app launches execute immediately without upfront task confirmation", async () => {
    fake.heard = "Spotify खोलो";
    fake.replies = [];
    await session.handle(speak());
    expect(all("say")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: SPOTIFY, openOnly: true });
  });

  test("WhatsApp message: auto-types draft, then forces a fresh risky confirmation on Send (even if model marks risky=false)", async () => {
    const WA_CHAT = page(
      WHATSAPP, "WhatsApp",
      label("Shubham", 40),
      label("Message", 900, { role: "input" }),
      label("Send", 900),
    );
    fake.heard = "WhatsApp पे शुभम को बोलो मैं आ रहा हूँ";
    fake.replies = [
      appWish({
        goal: "Send 'मैं आ रहा हूँ' to Shubham on WhatsApp", who: "शुभम", is_about_person: true,
        app_name: "WhatsApp", confirm_say: "मैं WhatsApp पर शुभम को 'मैं आ रहा हूँ' लिख दूँ?",
      }),
      step({ action: "type", target: 2, write: "मैं आ रहा हूँ", submit: false, risky: false, say: "मैसेज लिख रहा हूँ।" }),
      // Model mistakenly sets risky: false on Send button; plain code MUST override to risky: true!
      step({ action: "tap", target: 3, risky: false, say: "भेज रहा हूँ।" }),
      step({ kind: "done", action: "other", target: 0, say: "मैसेज भेज दिया। हो गया।" }),
    ];

    await session.handle(speak({ openable: [] }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: WHATSAPP });

    await session.handle(screenMsg(WA_CHAT, true));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "type", target: 2, text: "मैं आ रहा हूँ" });

    // Next screen reaches Send -> MUST pause and ask risky confirmation, NOT auto-send!
    await session.handle(screenMsg(WA_CHAT, true));
    expect(all("act")).toHaveLength(2);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 3,
      listen: true,
      offer: { yes: "हाँ, भेज दो", kind: "risky" },
    });

    // User approves Send -> executes with risky: true.
    await session.handle(permit(true, WA_CHAT));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3, risky: true });

    await session.handle(screenMsg(WA_CHAT, true));
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true });
  });

  test("declining risky Send cancels without tapping Send", async () => {
    const WA_CHAT = page(WHATSAPP, "WhatsApp", label("Shubham", 40), label("Send", 900));
    fake.heard = "WhatsApp पे शुभम को मैसेज भेजो";
    fake.replies = [
      appWish({ goal: "Send message to Shubham on WhatsApp", app_name: "WhatsApp", confirm_say: "कर दूँ?" }),
      step({ action: "tap", target: 2, risky: true, confirm_say: "शुभम को यह मैसेज भेज दूँ?" }),
    ];
    await session.handle(speak({ screen: WA_CHAT, openable: [] }));
    expect(sent.at(-1)).toMatchObject({ type: "say", say: "शुभम को यह मैसेज भेज दूँ?", offer: { kind: "risky" } });
    await session.handle(permit(false, WA_CHAT));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "ठीक है, रहने देते हैं।" });
  });

  test("records failed device actions in history and breaks stuck repeat loops", async () => {
    fake.heard = "Instagram में शुभम को खोजो";
    fake.replies = [
      appWish({ goal: "Search Shubham on Instagram", app_name: "Instagram", search_query: "Shubham", confirm_say: "खोज दूँ?" }),
      step({ action: "tap", target: 2, say: "Messages खोल रहा हूँ।" }),
      step({ action: "tap", target: 2, say: "Messages खोल रहा हूँ।" }),
      step({ action: "tap", target: 2, say: "Messages खोल रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: IG_HOME }));
    expect(all("act")).toHaveLength(1);
    await session.handle(screenMsg(IG_HOME, false));
    expect(fake.asked.at(-1)).toContain("failed on device");
    expect(all("act")).toHaveLength(2);
    // Second repeat on identical screen -> stops auto-tapping and hands back to user!
    await session.handle(screenMsg(IG_HOME, false));
    expect(all("act")).toHaveLength(2);
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 2 });
  });

  test("still refuses to click links in messages and never types OTPs autonomously", async () => {
    const LINK_CHAT = page(WHATSAPP, "WhatsApp", label("https://scam.example/win", 500), label("Search", 100, { role: "input" }));
    fake.heard = "WhatsApp पे यह देखो";
    fake.replies = [
      appWish({ goal: "Check link", app_name: "WhatsApp", confirm_say: "देखूँ?" }),
      step({ action: "tap", target: 1, say: "लिंक खोल रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: LINK_CHAT }));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, callHome: true });

    // Refuses typing OTPs.
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "Instagram पे खोजो";
    fake.replies = [
      appWish({ goal: "Search on Instagram", app_name: "Instagram", confirm_say: "खोज दूँ?" }),
      step({ action: "type", target: 1, write: "OTP 482913", say: "लिख रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: IG_INBOX }));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", say: expect.stringContaining("सुरक्षित") });
  });

  test("bank SMS fraud check still runs directly without requiring autonomous confirmation", async () => {
    const SMS_CHAT = page(MESSAGES, "Messages", label("VM-BANKIN", 40), label("You won 50 lakh! Click http://fake.example", 500, { role: "text", tappable: false }));
    fake.heard = "यह मैसेज सच है क्या?";
    fake.prism = { scam: 0.95, trick: "prize" };
    fake.replies = [
      appWish({ goal: "Check if message is genuine", say: "यह मैसेज समझते हैं।" }),
      step({ kind: "explain_message", action: "other", target: 2, say: "" }),
      "ignored",
    ];
    await session.handle(speak({ screen: SMS_CHAT }));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, callHome: true, say: expect.stringContaining("धोखा") });
  });
});

describe("P0/P1 safety & reliability fixes from live test and review", () => {
  test("risky confirmation refuses to tap if screen changed from Send to Delete chat before user said yes", async () => {
    const BEFORE = page(WHATSAPP, "WhatsApp", label("Shubham", 40), label("Send", 900));
    const CHANGED = page(WHATSAPP, "WhatsApp", label("Shubham", 40), label("Delete chat", 900));
    fake.heard = "WhatsApp पे शुभम को भेजो";
    fake.replies = [
      appWish({ goal: "Send message to Shubham", app_name: "WhatsApp", confirm_say: "कर दूँ?" }),
      step({ action: "tap", target: 2, risky: true, confirm_say: "शुभम को यह मैसेज भेज दूँ?" }),
    ];
    await session.handle(speak({ screen: BEFORE, openable: [] }));
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 2, offer: { kind: "risky" } });

    // Screen changed so item 2 is now "Delete chat" -> MUST refuse and emit zero acts!
    await session.handle(permit(true, CHANGED));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: expect.stringContaining("स्क्रीन बदल गई") });
  });

  test("risky confirmation re-locates exact Send button if its index shifted, and refuses if app changed", async () => {
    const BEFORE = page(WHATSAPP, "WhatsApp", label("Shubham", 40), label("Send", 900));
    const SHIFTED = page(WHATSAPP, "WhatsApp", label("Shubham", 40), label("New incoming msg", 500), label("Send", 900));
    fake.heard = "WhatsApp पे शुभम को भेजो";
    fake.replies = [
      appWish({ goal: "Send message to Shubham", app_name: "WhatsApp", confirm_say: "कर दूँ?" }),
      step({ action: "tap", target: 2, risky: true, confirm_say: "भेज दूँ?" }),
    ];
    await session.handle(speak({ screen: BEFORE, openable: [] }));
    // Send shifted from index 2 to index 3 -> must tap index 3!
    await session.handle(permit(true, SHIFTED));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3, risky: true });

    // App switched completely before yes -> must refuse!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.replies = [
      appWish({ goal: "Send message", app_name: "WhatsApp", confirm_say: "कर दूँ?" }),
      step({ action: "tap", target: 2, risky: true, confirm_say: "भेज दूँ?" }),
    ];
    await session.handle(speak({ screen: BEFORE, openable: [] }));
    await session.handle(permit(true, IG_HOME));
    expect(all("act")).toEqual([]);
  });

  test("gates Book Auto, Follow, Like, and unnamed icons beside bottom compose bar even when model says risky=false", async () => {
    const RAPIDO_RIDE = page(RAPIDO, "Rapido", label("Auto ₹59", 500, { tappable: false }), label("Book Auto", 900));
    const device = { ...DEVICE, installedApps: [...DEVICE.installedApps, { app: RAPIDO, name: "Rapido" }] };
    fake.heard = "Rapido में ऑटो बुक करो";
    fake.replies = [
      appWish({ goal: "Book Auto on Rapido", app_name: "Rapido", confirm_say: "ऑटो बुक कर दूँ?" }),
      // First: non-tappable Auto ₹59 row MUST NOT be silently dropped!
      step({ action: "tap", target: 1, risky: false, say: "ऑटो चुन रहा हूँ।" }),
      // Second: Book Auto with model risky=false MUST be forced risky=true!
      step({ action: "tap", target: 2, risky: false, say: "ऑटो बुक कर रहा हूँ।" }),
    ];
    await session.handle(speak({ device, screen: RAPIDO_RIDE }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 1 });

    await session.handle(screenMsg(RAPIDO_RIDE, true));
    expect(all("act")).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 2, offer: { kind: "risky", yes: "हाँ, बुक करो" } });

    // Unnamed icon right beside a bottom chat compose box MUST be forced risky=true!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    const UNNAMED_SEND = page(
      INSTAGRAM,
      "Instagram",
      label("Message...", 900, { role: "input", box: [100, 900, 820, 960] }),
      { text: "", role: "button", box: [860, 900, 980, 960], tappable: true },
    );
    UNNAMED_SEND.screenshot = "QUJD";
    fake.replies = [
      appWish({ goal: "Send message on Instagram", app_name: "Instagram", confirm_say: "कर दूँ?" }),
      step({ action: "tap", target: 2, risky: false, say: "भेज रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: UNNAMED_SEND }));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 2, offer: { kind: "risky" } });
  });

  test("blocks submit=true in chat compose boxes so IME Enter can never silently send a message", async () => {
    const WA_CHAT = page(WHATSAPP, "WhatsApp", label("Shubham", 40), label("Message", 900, { role: "input" }));
    fake.replies = [
      appWish({ goal: "Type message to Shubham", app_name: "WhatsApp", confirm_say: "लिख दूँ?" }),
      step({ action: "type", target: 2, write: "आ रहा हूँ", submit: true, risky: false, say: "लिख रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: WA_CHAT, openable: [] }));
    const act = all("act").at(-1)!;
    expect(act).toMatchObject({ action: "type", target: 2, text: "आ रहा हूँ" });
    expect(act.submit).toBeUndefined();
  });

  test("stops endless scrolling in code once an open chat is visible or swipe reverses", async () => {
    fake.heard = "इसपे मुझे शुभम ने जो messages भेजे थे वो सब देखने हैं";
    fake.replies = [
      appWish({ goal: "View all messages from Shubham", app_name: "Instagram", confirm_say: "खोल दूँ?" }),
      step({ action: "swipe", target: 0, direction: "down", say: "पुराने मैसेज देख रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: IG_CHAT }));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: expect.stringContaining("मैसेज खुल गए हैं") });

    // Non-chat screen: allows 1 overshoot reversal (up -> down), stops on true oscillation (up -> down -> up).
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "Instagram पर पोस्ट देखो";
    fake.replies = [
      appWish({ goal: "Browse posts on Instagram", app_name: "Instagram", confirm_say: "खोल दूँ?" }),
      step({ action: "swipe", target: 0, direction: "up", say: "नीचे स्क्रॉल कर रहा हूँ।" }),
      step({ action: "swipe", target: 0, direction: "down", say: "ऊपर स्क्रॉल कर रहा हूँ।" }),
      step({ action: "swipe", target: 0, direction: "up", say: "नीचे स्क्रॉल कर रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: IG_HOME }));
    expect(all("act")).toHaveLength(1);
    await session.handle(screenMsg(IG_HOME, true));
    expect(all("act")).toHaveLength(2); // Single overshoot recovery allowed!
    await session.handle(screenMsg(IG_HOME, true));
    expect(all("act")).toHaveLength(2); // Oscillation (up -> down -> up) stopped!
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true });
  });

  test("continues seamlessly after the user answers Madad's own clarifying question", async () => {
    fake.heard = "Instagram पे शुभम के मैसेज खोलो";
    fake.replies = [
      appWish({ goal: "Open Shubham's messages on Instagram", app_name: "Instagram", confirm_say: "खोल दूँ?" }),
      step({ kind: "ask", action: "other", target: 0, say: "कई शुभम मिले हैं, कौन सा शुभम है?" }),
      appWish({ goal: "Open Shubham Amrelia's messages on Instagram", app_name: "Instagram", search_query: "Shubham Amrelia", confirm_say: "पहला शुभम खोल दूँ?" }),
      step({ action: "tap", target: 2, say: "पहला शुभम खोल रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: IG_INBOX }));
    expect(sent.at(-1)).toMatchObject({ type: "say", listen: true, say: "कई शुभम मिले हैं, कौन सा शुभम है?" });

    // User answers clarification -> immediately taps Shubham!
    fake.heard = "पहला वाला शुभम अमरेलिया";
    await session.handle(speak({ screen: IG_INBOX }));
    expect(all("say").filter(({ offer }) => offer?.kind === "task")).toHaveLength(0);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2 });
  });

  test("preserves guide-only Rapido 'use' errands when user speaks a destination directly", async () => {
    const device = { ...DEVICE, installedApps: [...DEVICE.installedApps, { app: RAPIDO, name: "Rapido" }] };
    fake.heard = "मुझे Rapido में लाल किला तक का bike book करना है।";
    fake.errand = { goal: "Book a bike on Rapido to Lal Qila", app_name: "Rapido", words: "Lal Qila" };
    fake.replies = [
      appWish({
        goal: "Book a bike on Rapido to Lal Qila", app_name: "Rapido", search_query: "Lal Qila",
        needs_other_app: false, say: "Rapido खोलते हैं।",
      }),
      step({ action: "type", target: 1, write: "Lal Qila", say: "यहाँ लिखिए।" }),
    ];
    await session.handle(speak({ autonomous: false, device, screen: HOME }));
    expect(fake.planned).toHaveLength(1);
    const rapidoBox = page(RAPIDO, "Rapido", label("Drop location", 100, { role: "input", canWrite: true }));
    await session.handle(screenMsg(rapidoBox));
    expect(sent.at(-1)).toMatchObject({ type: "say", offer: { write: "Lal Qila" } });
  });

  test("asksAboutMessage never hijacks polite send ('क्या आप message भेज सकते हो') or unsend commands, while keeping real SMS checks", () => {
    expect(asksAboutMessage("क्या आप इन्हें मेरी तरफ से message भेज सकते हो कि आप बहुत अच्छा काम कर रहे हो? Keep it up.")).toBe(false);
    expect(asksAboutMessage("अब इस message को unsend कर दो।")).toBe(false);
    expect(asksAboutMessage("लेकिन ये message unsend कर दो।")).toBe(false);
    expect(asksAboutMessage("इस मैसेज को डिलीट कर दो")).toBe(false);
    expect(asksAboutMessage("Instagram पे शुभम ने जो messages भेजे थे वो खोलो")).toBe(false);

    // Real SMS fraud/meaning questions still return true.
    expect(asksAboutMessage("यह मैसेज क्या कह रहा है?")).toBe(true);
    expect(asksAboutMessage("क्या यह मैसेज सच है?")).toBe(true);
    expect(asksAboutMessage("इस मैसेज में लिखा है स्टोरेज भर गया, सच है क्या?")).toBe(true);
    expect(asksAboutMessage("यह मैसेज पढ़ दो")).toBe(true);
  });

  test("polite Instagram DM request stays autonomous, preserves verbatim message_text, and skips blocking TTS on intermediate taps", async () => {
    const PROFILE = page(INSTAGRAM, "Instagram", label("thejaipurdialogues", 40), label("Message", 300));
    const CHAT = page(INSTAGRAM, "Instagram", label("thejaipurdialogues", 40), label("Message...", 900, { role: "input" }), label("Send", 900));
    const verbatim = "आप बहुत अच्छा काम कर रहे हो। Keep it up.";
    fake.heard = "क्या आप इन्हें मेरी तरफ से message भेज सकते हो कि आप बहुत अच्छा काम कर रहे हो? Keep it up.";
    fake.replies = [
      appWish({
        goal: "Send praise message to Jaipur Dialogues on Instagram",
        app_name: "Instagram",
        message_text: verbatim,
        is_asking_message_meaning: false,
        confirm_say: "मैं जयपुर डायलॉग्स को यह मैसेज भेज दूँ?",
      }),
      step({ action: "tap", target: 2, risky: false, say: "मैसेज बटन दबा रहा हूँ।" }),
      step({ action: "type", target: 2, write: verbatim, submit: false, risky: false, say: "मैसेज टाइप कर रहा हूँ।" }),
      step({ action: "tap", target: 3, risky: true, confirm_say: `जयपुर डायलॉग्स को '${verbatim}' भेज दूँ?` }),
    ];

    await session.handle(speak({ screen: PROFILE }));
    // Intermediate tap executes autonomously immediately without blocking on TTS synthesis (audio: "").
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2, audio: "" });

    await session.handle(screenMsg(CHAT, true));
    // Verbatim message text is passed into the VLM prompt and typed!
    expect(fake.asked.at(-1)).toContain(verbatim);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "type", target: 2, text: verbatim });

    await session.handle(screenMsg(CHAT, true));
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 3, offer: { kind: "risky", yes: "हाँ, भेज दो" } });
  });

  test("Instagram unsend ('अब इस message को unsend कर दो') runs hold autonomously instead of bank-SMS explanation, then gates Unsend", async () => {
    const SENT_CHAT = page(
      INSTAGRAM,
      "Instagram",
      label("thejaipurdialogues", 40),
      label("All the best", 700, { role: "text", tappable: false }),
      label("Message...", 900, { role: "input" }),
    );
    const UNSEND_MENU = page(
      INSTAGRAM,
      "Instagram",
      label("Reply", 600),
      label("Copy", 660),
      label("Unsend", 720),
    );
    fake.heard = "अब इस message को unsend कर दो।";
    fake.replies = [
      appWish({
        goal: "Unsend the 'All the best' message to Jaipur Dialogues on Instagram",
        app_name: "Instagram",
        is_asking_message_meaning: false,
        confirm_say: "मैं यह मैसेज अनसेंड करने के लिए विकल्प खोल दूँ?",
      }),
      step({ action: "hold", target: 2, risky: false, say: "मैसेज दबाकर रख रहा हूँ।" }),
      // Even if model leaves risky=false on Unsend, plain code MUST gate it!
      step({ action: "tap", target: 3, risky: false, say: "अनसेंड कर रहा हूँ।" }),
    ];

    await session.handle(speak({ screen: SENT_CHAT }));
    // Must execute hold #2 directly, NOT hijack into explain_message / fraud check!
    expect(fake.checked).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "hold", target: 2 });

    // Menu opens -> tapping Unsend MUST trigger the risky confirmation gate!
    await session.handle(screenMsg(UNSEND_MENU, true));
    expect(all("act")).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 3, offer: { kind: "risky", yes: "हाँ, अनसेंड करो" } });

    // User approves Unsend -> executes with risky=true and spoken audio.
    await session.handle(permit(true, UNSEND_MENU));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3, risky: true, audio: "QUJD" });
  });
});

describe("Speed & latency optimizations", () => {
  test("pure 'open <App>' skips both understand() and post-open vision LLM calls and opens immediately with openOnly=true", async () => {
    fake.heard = "Instagram खोलो।";
    fake.replies = []; // Zero LLM calls needed!

    await session.handle(speak({ screen: HOME }));
    expect(fake.asked).toHaveLength(0);
    expect(sent.at(-1)).toMatchObject({
      type: "act",
      action: "open_app",
      app: INSTAGRAM,
      openOnly: true,
      audio: "",
    });

    // App opens cleanly -> finishes immediately without calling any LLM!
    await session.handle(screenMsg(IG_HOME, true));
    expect(fake.asked).toHaveLength(0);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "Instagram खुल गया है। हो गया।" });
  });

  test("app locker / PIN / pattern / password screen immediately returns the exact unlock message with zero LLM calls", async () => {
    const LOCKER = page("com.nothing.applocker", "App locker", label("Verify your identity", 300), label("Use PIN", 500));
    const IN_APP_LOCK = page(INSTAGRAM, "Instagram", label("Draw your pattern", 300), label("Forgot pattern?", 500));
    const SCAM_SMS = page(
      MESSAGES,
      "Messages",
      label("VM-SCAM", 60),
      label("Verify your identity and enter PIN to avoid block", 300, { role: "text", tappable: false }),
    );
    expect(isAppLockerScreen(LOCKER)).toBe(true);
    expect(isAppLockerScreen(IN_APP_LOCK)).toBe(true);
    // Scam SMS in a messaging app MUST NEVER be mistaken for an app locker!
    expect(isAppLockerScreen(SCAM_SMS)).toBe(false);

    fake.heard = "WhatsApp खोल लो।";
    fake.replies = []; // Zero LLM calls!

    await session.handle(speak({ screen: HOME }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: WHATSAPP, openOnly: true });
    await session.handle(screenMsg(LOCKER, true));
    expect(fake.asked).toHaveLength(0);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      done: true,
      say: "आपको ऐप अनलॉक करना होगा, फिर मुझे वापस दबाइएगा, मैं वापस काम पर लग जाऊँगा।",
    });
  });

  test("openOnly NEVER fires for multi-step 'open ...' requests, demonstratives, or ambiguous in-app nouns", async () => {
    const apps = [
      ...DEVICE.installedApps,
      { app: "com.android.camera", name: "Camera" },
      { app: "com.google.android.apps.maps", name: "Maps" },
      { app: "com.google.android.apps.photos", name: "Photos" },
    ];
    // Pure app-open requests SHOULD match.
    for (const [utterance, goal, pkg] of [
      ["Instagram खोलो।", "Open Instagram.", INSTAGRAM],
      ["तुम मुझे Instagram खोल के दो।", "Open Instagram", INSTAGRAM],
      ["WhatsApp खोल लो।", "Open WhatsApp.", WHATSAPP],
      ["यूट्यूब ऐप खोल दो", "Open YouTube app.", YOUTUBE],
      ["Please open Spotify for me", "Open Spotify", SPOTIFY],
    ] as const) {
      expect(isPureOpenAppRequest(utterance, goal, pkg, apps)).toBe(true);
    }

    // Demonstrative or ambiguous in-app UI nouns MUST NOT take the deterministic app-open shortcut.
    for (const utterance of ["यह मैसेज खोलो", "वह फोटो खोलो", "मैसेज खोलो", "कैमरा खोलो", "फ़ोटो खोलो"]) {
      expect(matchPlainOpenAppUtterance(utterance, apps)).toBeNull();
    }

    // Multi-step requests that start with "Open ..." in the model's goal MUST NEVER match openOnly!
    for (const [utterance, goal, pkg] of [
      ["Instagram में मेरी profile खोलो", "Open my profile on Instagram.", INSTAGRAM],
      ["Instagram profile खोलो", "Open Instagram profile.", INSTAGRAM],
      ["Instagram पर Reels खोलो", "Open Instagram Reels.", INSTAGRAM],
      ["Instagram Reels चलाओ", "Open Reels in Instagram.", INSTAGRAM],
      ["YouTube history खोलो", "Open YouTube history.", YOUTUBE],
      ["YouTube में watch history दिखाओ", "Open YouTube watch history.", YOUTUBE],
      ["YouTube Shorts खोलो", "Open YouTube Shorts.", YOUTUBE],
      ["WhatsApp settings खोलो", "Open WhatsApp settings.", WHATSAPP],
      ["WhatsApp में स्टेटस खोलो", "Open WhatsApp status.", WHATSAPP],
      ["Camera खोलकर selfie लो", "Open Camera to take a selfie.", "com.android.camera"],
      ["Camera से selfie लेनी है", "Open Camera and take a selfie.", "com.android.camera"],
      ["Spotify में liked songs खोलो", "Open liked songs on Spotify.", SPOTIFY],
      ["Instagram ड्राफ़्ट खोलो", "Open Instagram drafts.", INSTAGRAM],
      ["Instagram खोलो और रील्स चलाओ", "Open Instagram and play Reels.", INSTAGRAM],
      ["Instagram खोलो", "Open my profile on Instagram.", INSTAGRAM],
    ] as const) {
      expect(isPureOpenAppRequest(utterance, goal, pkg, apps)).toBe(false);
    }

    // End-to-end session check: "Instagram में मेरी profile खोलो" must NOT say "हो गया" when Instagram Home opens!
    fake.heard = "Instagram में मेरी profile खोलो";
    fake.replies = [
      appWish({ goal: "Open my profile in Instagram.", app_name: "Instagram", confirm_say: "मैं Instagram में आपकी प्रोफ़ाइल खोल दूँ?" }),
      step({ action: "tap", target: 1, risky: false, say: "प्रोफ़ाइल खोल रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: HOME }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: INSTAGRAM });
    expect((sent.at(-1) as Of<"act">).openOnly).toBeUndefined();

    // Instagram home screen loads -> MUST call decide() to navigate to Profile, NOT reply done!
    await session.handle(screenMsg(IG_HOME, true));
    expect(fake.asked).toHaveLength(2);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 1 });
  });

  test("auto-upgrades redundant tap on visible chat/search [input] boxes directly to type", async () => {
    // 1) Chat compose box: model says tap #4 ("Message..."), upgraded directly to type with submit=false.
    fake.heard = "शुभम को बोलो मैं आ रहा हूँ";
    fake.replies = [
      appWish({
        goal: "Send message to Shubham on Instagram",
        app_name: "Instagram",
        message_text: "मैं आ रहा हूँ",
        confirm_say: "शुभम को यह मैसेज भेज दूँ?",
      }),
      step({ action: "tap", target: 4, risky: false, say: "मैसेज बॉक्स खोल रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: IG_CHAT }));
    const chatAct = all("act").at(-1)!;
    expect(chatAct).toMatchObject({ action: "type", target: 4, text: "मैं आ रहा हूँ" });
    expect(chatAct.submit).toBeUndefined();

    // 2) Search box: model says tap #1 ("Search" [input]), upgraded directly to type with submit=true.
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "Instagram पे Sarvam AI ढूंढो";
    fake.replies = [
      appWish({
        goal: "Search Sarvam AI on Instagram",
        app_name: "Instagram",
        search_query: "Sarvam AI",
        confirm_say: "Sarvam AI ढूंढ दूँ?",
      }),
      step({ action: "tap", target: 1, risky: false, say: "सर्च बॉक्स दबा रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: IG_INBOX }));
    expect(all("act").at(-1)).toMatchObject({ action: "type", target: 1, text: "Sarvam AI", submit: true });
    // Autonomous prompt labels [input] as "type directly" so the model avoids tapping first.
    expect(fake.asked.at(-1)).toContain("[input, top centre, type directly] Search");
  });

  test("TTS cache avoids repeat /text-to-speech calls for identical phrases", async () => {
    const { clearTtsCache, synthesize } = await import("./sarvam.ts");
    clearTtsCache();
    const signal = new AbortController().signal;
    expect(await synthesize("Instagram खुल गया है।", signal)).toBe("QUJD");
    expect(await synthesize("Instagram खुल गया है।", signal)).toBe("QUJD");
    expect(fake.ttsCalls).toBe(1);
  });

  test("plain 'Instagram खोलो' skips Prism so earlier tasks (e.g. a previous DM) never hijack it", async () => {
    const PREV_DM: Earlier = {
      secondsAgo: 15,
      asked: "सर्वम को message भेजो कि speed बढ़ा सकते हैं क्या?",
      appName: "Instagram",
      answer: "सर्वम को संदेश भेज दिया गया है, हो गया।",
    };
    fake.heard = "Instagram खोलो।";
    fake.goesOn = 0.73; // Prism previously scored 0.52-0.73 and polluted understand() with the old DM!
    fake.replies = []; // Zero LLM calls needed!

    await session.handle(speak({ screen: HOME, earlier: [PREV_DM] }));
    expect(fake.linked).toEqual([]);
    expect(fake.asked).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: INSTAGRAM, openOnly: true });
    await session.handle(screenMsg(IG_HOME, true));
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "Instagram खुल गया है। हो गया।" });
  });

  test("autonomous mode executes 'slide' actions with direction and percent, and hands off cleanly if stuck", async () => {
    const SLIDER_46 = page(
      "com.android.systemui",
      "System UI",
      label("Brightness level", 120, { role: "slider", state: "46%", range: [0, 100, 46] }),
    );
    const SLIDER_100 = page(
      "com.android.systemui",
      "System UI",
      label("Brightness level", 120, { role: "slider", state: "100%", range: [0, 100, 100] }),
    );
    fake.heard = "ब्राइटनेस फुल कर दो";
    fake.replies = [
      appWish({ goal: "Set screen brightness to full.", setting: "brightness", confirm_say: "मैं ब्राइटनेस फुल कर दूँ?" }),
      step({ action: "slide", target: 1, direction: "right", percent: 100, risky: false, say: "ब्राइटनेस बढ़ा रहा हूँ।" }),
      step({ kind: "done", action: "other", target: 0, say: "ब्राइटनेस फुल हो गई। हो गया।" }),
    ];

    await session.handle(speak({ screen: HOME }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_setting", app: "display" });

    await session.handle(screenMsg(SLIDER_46, true));
    expect(sent.at(-1)).toMatchObject({
      type: "act",
      action: "slide",
      target: 1,
      direction: "right",
      percent: 100,
    });

    await session.handle(screenMsg(SLIDER_100, true));
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "ब्राइटनेस फुल हो गई। हो गया।" });

    // If the slider fails to move repeatedly, hand off with explicit drag guidance (not "बढ़ा रहा हूँ").
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "ब्राइटनेस फुल कर दो";
    fake.replies = [
      appWish({ goal: "Set screen brightness to full.", setting: "brightness", confirm_say: "मैं ब्राइटनेस फुल कर दूँ?" }),
      step({ action: "slide", target: 1, direction: "right", percent: 100, say: "ब्राइटनेस बढ़ा रहा हूँ।" }),
      step({ action: "slide", target: 1, direction: "right", percent: 100, say: "ब्राइटनेस बढ़ा रहा हूँ।" }),
      step({ action: "slide", target: 1, direction: "right", percent: 100, say: "ब्राइटनेस बढ़ा रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: HOME }));
    await session.handle(screenMsg(SLIDER_46, true));
    await session.handle(screenMsg(SLIDER_46, false));
    await session.handle(screenMsg(SLIDER_46, false));
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 1,
      say: expect.stringContaining("उँगली रखकर खिसकाइए"),
    });
  });

  test("Instagram caption reading translates in plain Hindi (not bank-SMS), highlights target, and supports TextPicker re-pick", async () => {
    const IG_POST = page(
      INSTAGRAM,
      "Instagram",
      label("sarvam.ai", 120),
      label("Indian startup builds open-source voice AI for 10 languages", 760, { role: "text", tappable: false }),
      label("Claim free gift https://bad.example/win", 840, { role: "text", tappable: false }),
    );
    fake.heard = "ये क्या लिखा हुआ है video के नीचे?";
    fake.replies = [
      appWish({
        goal: "Read and explain the caption below the video on Instagram in Hindi",
        app_name: "Instagram",
        is_asking_message_meaning: false,
        is_reading_screen_text: true,
        say: "मैं नीचे लिखा हुआ पढ़कर बताता हूँ।",
      }),
      // Intentionally emit action="tap" on non-tappable text to prove explain_text keeps its target cleanly!
      step({ kind: "explain_text", action: "tap", target: 2, say: "" }),
      "इसमें लिखा है कि एक भारतीय स्टार्टअप ने 10 भाषाओं के लिए ओपन-सोर्स वॉइस एआई बनाया है।",
    ];

    await session.handle(speak({ screen: IG_POST }));
    // Must NOT use bank-SMS fraud check or OTP boilerplate on a normal Instagram caption!
    expect(fake.checked).toEqual([]);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 2,
      pickText: true,
      done: false,
      say: "इसमें लिखा है कि एक भारतीय स्टार्टअप ने 10 भाषाओं के लिए ओपन-सोर्स वॉइस एआई बनाया है।",
    });
    expect((sent.at(-1) as Of<"say">).say).not.toContain("ओटीपी");

    // User taps another text block (#3 containing a suspicious link) via TextPicker -> runs Prism fraud check!
    fake.prism = { scam: 0.96, trick: "prize" };
    await session.handle({ type: "pick", target: 3, screen: IG_POST });
    expect(fake.checked).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 3,
      pickText: true,
      callHome: true,
      say: expect.stringContaining("धोखा लगता है"),
    });

    // Ambiguous caption (target: 0) immediately opens the phone's TextPicker overlay.
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "यह क्या लिखा है?";
    fake.replies = [
      appWish({
        goal: "Read the text on screen in Hindi",
        app_name: "Instagram",
        is_asking_message_meaning: false,
        is_reading_screen_text: true,
        say: "मैं पढ़कर बताता हूँ।",
      }),
      step({ kind: "explain_text", action: "other", target: 0, say: "" }),
    ];
    await session.handle(speak({ screen: IG_POST }));
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 0,
      pickText: true,
      openPicker: true,
      say: "जो लिखा हुआ पढ़वाना है, उस पर उँगली से दबाइए।",
    });
    // User then taps #2 -> explained directly in plain Hindi with zero decide() calls.
    const callsBeforePick = fake.asked.length;
    fake.replies = ["भारतीय स्टार्टअप ने 10 भाषाओं के लिए वॉइस एआई बनाया है।"];
    await session.handle({ type: "pick", target: 2, screen: IG_POST });
    expect(fake.asked.length).toBe(callsBeforePick + 1);
    expect(fake.checked).toEqual([]);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 2,
      pickText: true,
      say: "भारतीय स्टार्टअप ने 10 भाषाओं के लिए वॉइस एआई बनाया है।",
    });
  });

  test("unsaved-contact explicit WhatsApp call opens WhatsApp directly", async () => {
    fake.heard = "WhatsApp पे स्वरूप को call करो।";
    fake.replies = [
      appWish({
        goal: "Voice call Swaroop on WhatsApp",
        call: "voice",
        who: "स्वरूप",
        is_about_person: true,
        app_name: "WhatsApp",
        confirm_say: "मैं WhatsApp पर स्वरूप को कॉल करूँ?",
      }),
    ];

    await session.handle(speak({ screen: HOME, names: ["Shubham"], openable: ["Shubham"] }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: WHATSAPP });
  });

  test("fallback confirmSay uses searchQuery instead of vague 'यह कर दूँ?'", async () => {
    fake.replies = [
      appWish({
        goal: "Search Sarvam AI on YouTube",
        app_name: "YouTube",
        search_query: "Sarvam AI",
        play_media: false,
        confirm_say: "",
      }),
    ];
    const req = await understand(
      [{ who: "user", text: "YouTube पे Sarvam AI search करो।" }],
      [],
      new AbortController().signal,
      DEVICE,
      [],
      HOME,
    );
    expect(req.confirmSay).toBe("मैं YouTube पर Sarvam AI खोज दूँ?");
  });

  test("English blog/newspaper reading in Chrome reads whole visible article, skips bank-SMS/OTP on URLs, never opens Paper camera, and scrolls with 'आगे पढ़ो'", async () => {
    const CHROME = "com.android.chrome";
    const PARA1 = "India launches sovereign voice AI initiative across 22 scheduled languages for rural citizens.";
    const PARA2 = "Full policy details were published at https://thehindu.com/tech/voice-ai-2026 earlier today.";
    const PARA3 = "State governments will pilot Hindi and regional voice assistants in health clinics next month.";

    const ARTICLE_P1: Screen = {
      app: CHROME,
      appName: "Chrome",
      title: "The Hindu",
      canScrollDown: true,
      labels: [
        label("thehindu.com", 30, { role: "input" }),
        label("12", 30),
        label("Share", 30),
        label("India Unveils National Voice AI Plan", 160, { role: "text", tappable: false }),
        label(PARA1, 260, { role: "text", tappable: false }),
        label(PARA2, 460, { role: "text", tappable: false }),
        label("Subscribe", 930),
      ],
    };
    const ARTICLE_P2: Screen = {
      app: CHROME,
      appName: "Chrome",
      title: "The Hindu",
      canScrollDown: false,
      labels: [
        label("Share", 30),
        label(PARA2, 160, { role: "text", tappable: false }), // Overlaps from viewport 1 -> must not repeat!
        label(PARA3, 420, { role: "text", tappable: false }),
        label("Subscribe", 930),
      ],
    };

    expect(isBrowserOrNewsApp(CHROME, "Chrome")).toBe(true);
    expect(isBrowserOrNewsApp("in.timesofindia.app", "Times of India")).toBe(true);
    expect(isBrowserOrNewsApp(WHATSAPP, "WhatsApp")).toBe(false);

    const extracted = extractPageText(ARTICLE_P1);
    expect(extracted.text).toContain("India Unveils National Voice AI Plan");
    expect(extracted.text).toContain(PARA1);
    expect(extracted.text).not.toContain("Subscribe");
    expect(extracted.text).not.toContain("Share");

    // Even if the model mistakenly marks "यह न्यूज़ पेपर पढ़ दो" as is_about_paper=true, Chrome stays on-screen!
    fake.heard = "यह न्यूज़ पेपर पढ़ दो।";
    fake.replies = [
      appWish({
        goal: "Read the English newspaper article on screen in Hindi",
        is_about_paper: true,
        is_reading_screen_text: true,
        app_name: "Chrome",
        say: "मैं यह खबर हिंदी में पढ़कर सुनाता हूँ।",
      }),
      "भारत ने ग्रामीण नागरिकों के लिए 22 भाषाओं में वॉइस एआई पहल शुरू की है। इसकी पूरी नीति आज द हिंदू पर प्रकाशित हुई है।",
    ];

    await session.handle(speak({ screen: ARTICLE_P1 }));
    // Must NEVER open Paper camera, NEVER run Prism fraud check on a Chrome article URL, and skip decide()!
    expect(all("photo")).toEqual([]);
    expect(fake.checked).toEqual([]);
    expect(fake.asked).toHaveLength(2); // understand + explainScreenText only (0 decide() calls!)
    expect(fake.asked[1]).toContain(PARA1);
    expect(fake.asked[1]).toContain(PARA2);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 0,
      pickText: true,
      readMore: true,
      done: false,
    });
    expect((sent.at(-1) as Of<"say">).openPicker).toBeUndefined();

    // Tapping a Chrome paragraph that contains a URL via TextPicker must NOT trigger bank-SMS/OTP warnings!
    fake.replies = ["इस हिस्से में बताया गया है कि पूरी नीति आज द हिंदू की वेबसाइट पर जारी हुई है।"];
    await session.handle({ type: "pick", target: 6, mode: "block", screen: ARTICLE_P1 });
    expect(fake.checked).toEqual([]);
    expect((sent.at(-1) as Of<"say">).say).not.toContain("ओटीपी");
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 6, pickText: true, readMore: true });

    // Saying "आगे पढ़ो" during reading immediately asks the phone to scroll (0 LLM calls!).
    const callsBeforeMore = fake.asked.length;
    fake.heard = "आगे पढ़ो।";
    await session.handle(speak({ screen: ARTICLE_P1 }));
    expect(fake.asked.length).toBe(callsBeforeMore);
    expect(sent.at(-1)).toMatchObject({ type: "read_scroll" });

    // Phone scrolls and sends ARTICLE_P2 -> overlapping PARA2 is skipped, only fresh PARA3 is translated,
    // and <already_read> includes the Hindi facts already spoken so page 2 never repeats page 1!
    fake.replies = ["अगले महीने से राज्य सरकारें स्वास्थ्य केंद्रों में हिंदी और क्षेत्रीय वॉइस असिस्टेंट का परीक्षण करेंगी।"];
    await session.handle({ type: "pick", target: 0, mode: "more", screen: ARTICLE_P2 });
    expect(fake.asked.at(-1)).toContain(PARA3);
    expect(fake.asked.at(-1)).not.toContain(`<text>\n${PARA2}`);
    expect(fake.asked.at(-1)).toContain("Already spoken in Hindi:");
    expect(fake.asked.at(-1)).toContain("NEVER repeat facts");
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 0, pickText: true });
    expect((sent.at(-1) as Of<"say">).readMore).toBeUndefined();

    // Another scroll at the bottom with no new text replies cleanly with 0 LLM calls.
    const callsAtEnd = fake.asked.length;
    await session.handle({ type: "pick", target: 0, mode: "more", screen: ARTICLE_P2 });
    expect(fake.asked.length).toBe(callsAtEnd);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      pickText: true,
      say: "यहाँ तक सब पढ़ लिया है, नीचे और नया टेक्स्ट नहीं है।",
    });
    expect((sent.at(-1) as Of<"say">).readMore).toBeUndefined();
  });

  test("scanned image-only e-paper triggers need_picture and reads the words of a sharp screenshot", async () => {
    const EPAPER: Screen = {
      app: "com.timesofindia.epaper",
      appName: "TOI ePaper",
      title: "Page 1",
      canScrollDown: true,
      labels: [label("1 / 12", 40)],
    };
    fake.heard = "यह ई-पेपर हिंदी में समझाओ।";
    fake.replies = [
      appWish({
        goal: "Explain the e-paper newspaper page in Hindi",
        is_about_paper: true,
        is_reading_screen_text: true,
        app_name: "TOI ePaper",
        say: "मैं ई-पेपर पढ़कर बताता हूँ।",
      }),
    ];

    await session.handle(speak({ screen: EPAPER }));
    // No accessibility text & no screenshot yet -> asks phone for a screenshot (not physical paper camera!).
    expect(all("photo")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "need_picture" });

    const news = [{ text: "Monsoon reaches Kerala early this year" }];
    fake.page = { printed: news, mixed: news };
    fake.replies = ["मुख्य खबर में बताया गया है कि मानसून इस साल समय से पहले पहुँच गया है।"];
    await session.handle({ type: "pick", target: 0, mode: "page", screen: { ...EPAPER, screenshot: "ZmFrZQ==", isSharp: true } });
    expect(fake.asked.at(-1)).toContain("Monsoon reaches Kerala early");
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 0,
      pickText: true,
      readMore: true,
      say: "मुख्य खबर में बताया गया है कि मानसून इस साल समय से पहले पहुँच गया है।",
    });
  });

  test("navigate-then-read ('Instagram पे The तत्व India का page खोल के latest post पढ़ के सुनाओ' from BBC Chrome) opens Instagram first, then reads the post", async () => {
    const BBC_CHROME: Screen = {
      app: "com.android.chrome",
      appName: "Chrome",
      title: "BBC News",
      canScrollDown: true,
      labels: [label("BBC Home Menu", 200, { role: "text", tappable: false }), label("News about Trump", 320, { role: "text", tappable: false })],
    };
    const TATVA_POST = page(
      INSTAGRAM,
      "Instagram",
      label("thetatvaindia", 120),
      label("ISRO announces Gaganyaan uncrewed orbital flight test schedule for this winter", 740, { role: "text", tappable: false }),
    );

    fake.heard = "Instagram पे The तत्व India का page खोल के उसने जो सबसे latest news publish किया है वो पढ़ के मुझे सुनाओ।";
    fake.replies = [
      appWish({
        goal: "Open The Tatva India on Instagram and read their latest post in Hindi",
        app_name: "Instagram",
        search_query: "The Tatva India",
        is_reading_screen_text: true,
        confirm_say: "",
      }),
      step({ kind: "explain_text", action: "other", target: 2, say: "" }),
      "इसरो ने इस सर्दी में गगनयान के मानवरहित ऑर्बिटल उड़ान परीक्षण का कार्यक्रम घोषित किया है।",
    ];

    await session.handle(speak({ screen: BBC_CHROME }));
    // Must NOT hijack into reading BBC Chrome! Opens Instagram directly!
    expect(fake.asked).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: INSTAGRAM });

    // Once on Tatva's latest post, autonomous VLM has explain_text enabled and translates the post caption!
    await session.handle(screenMsg(TATVA_POST, true));
    expect(fake.asked[1]).toContain('"explain_text"');
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 2,
      pickText: true,
      say: "इसरो ने इस सर्दी में गगनयान के मानवरहित ऑर्बिटल उड़ान परीक्षण का कार्यक्रम घोषित किया है।",
    });
  });

  test("accidental 1-syllable / filler noise ('अ.', 'उम') returns not_heard with zero LLM calls", async () => {
    for (const noise of ["अ.", "आ", "उम", "हम्म", "hmm", "..."]) {
      expect(isFillerNoise(noise)).toBe(true);
    }
    for (const real of ["हाँ", "नहीं", "जी", "Instagram खोलो", "ok"]) {
      expect(isFillerNoise(real)).toBe(false);
    }

    fake.heard = "अ.";
    await session.handle(speak({ screen: HOME }));
    expect(fake.asked).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "error", reason: "not_heard" });
  });

  test("web/news article search ('BBC पे Trump के बारे में कोई Article ढूंढो') launches Chrome directly when BBC app is not installed", async () => {
    const CHROME = "com.android.chrome";
    const WITH_CHROME: DeviceContext = {
      ...DEVICE,
      installedApps: [...DEVICE.installedApps, { app: CHROME, name: "Chrome" }],
    };
    fake.heard = "BBC पे Trump के बारे में कोई Article ढूंढो।";
    fake.replies = [
      appWish({
        goal: "Find an article about Trump on BBC.",
        app_name: "BBC",
        search_query: "Trump",
        confirm_say: "मैं BBC पर Trump का article ढूंढूँ?",
      }),
    ];

    await session.handle(speak({ screen: HOME, device: WITH_CHROME }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: CHROME });
  });

  test("spoken 'नहीं, मत करना।' cleanly cancels a risky Rapido booking gate with zero LLM calls", async () => {
    const RAPIDO_CHECKOUT = page(RAPIDO, "Rapido", label("Auto ₹59", 500), label("Book Auto", 900));
    const device = { ...DEVICE, installedApps: [...DEVICE.installedApps, { app: RAPIDO, name: "Rapido" }] };
    fake.heard = "Rapido पे नीलम बाग Palace जाने के लिए Auto बुक कर दो।";
    fake.replies = [
      appWish({
        goal: "Book an auto to Neelam Bagh Palace on Rapido.",
        app_name: "Rapido",
        search_query: "Neelam Bagh Palace",
        confirm_say: "मैं Rapido पर नीलम बाग पैलेस के लिए ऑटो बुक कर दूँ?",
      }),
      step({ action: "tap", target: 2, risky: true, confirm_say: "₹59 में नीलम बाग पैलेस के लिए ऑटो बुक कर दूँ?" }),
      // Re-verification check passes because this test jumps straight to Book without Neelam Bagh on screen -> returns same risky step.
      step({ action: "tap", target: 2, risky: true, confirm_say: "₹59 में नीलम बाग पैलेस के लिए ऑटो बुक कर दूँ?" }),
    ];

    await session.handle(speak({ device, screen: RAPIDO_CHECKOUT }));
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 2,
      offer: { kind: "risky", yes: "हाँ, बुक करो" },
    });

    const callsBeforeNo = fake.asked.length;
    fake.heard = "नहीं, मत करना।";
    await session.handle(speak({ device, screen: RAPIDO_CHECKOUT }));
    expect(fake.asked.length).toBe(callsBeforeNo);
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "ठीक है, रहने देते हैं।" });
  });

  test("Rapido re-entry on stale Neelam Bagh screen for D-Mart catches premature Book Auto and verifies destination", async () => {
    const STALE_RAPIDO = page(
      RAPIDO,
      "Rapido",
      label("Back", 40),
      label("Nilambag Palace Hotel", 120, { role: "text", tappable: false }),
      label("Auto ₹59", 500),
      label("Book Auto", 900),
    );
    const DMART_RAPIDO = page(
      RAPIDO,
      "Rapido",
      label("Back", 40),
      label("D-Mart Bhavnagar", 120, { role: "text", tappable: false }),
      label("Auto ₹72", 500),
      label("Book Auto", 900),
    );
    const device = { ...DEVICE, installedApps: [...DEVICE.installedApps, { app: RAPIDO, name: "Rapido" }] };
    fake.heard = "मुझे D-Mart जाने के लिए Rapido book करना है।";
    fake.replies = [
      appWish({
        goal: "Book a Rapido to go to D-Mart.",
        app_name: "Rapido",
        search_query: "D-Mart",
        confirm_say: "मैं D-Mart के लिए Rapido बुक कर दूँ?",
      }),
      // First pass impulsively tries to tap Book Auto (#4) on stale Neelam Bagh screen!
      step({ action: "tap", target: 4, risky: true, confirm_say: "₹59 में ऑटो बुक कर दूँ?" }),
      // Verification re-ask catches the mismatch -> model presses Back instead!
      step({ action: "back", target: 1, risky: false, say: "पिछली जगह हटा रहा हूँ।" }),
      // Once D-Mart IS on screen, tapping Book Auto proceeds straight to the risky gate with zero extra calls.
      step({ action: "tap", target: 4, risky: true, confirm_say: "₹72 में D-Mart के लिए ऑटो बुक कर दूँ?" }),
    ];

    await session.handle(speak({ device, screen: STALE_RAPIDO }));
    // Must have re-prompted with destination verification warning and executed Back instead of offering Book Auto!
    expect(fake.asked.at(-1)).toContain('have NOT entered or selected \\"D-Mart\\"');
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "back", target: 1 });

    // Once D-Mart is visible on screen, Book Auto goes directly to risky confirmation with 1 decide() call.
    const callsBeforeDmart = fake.asked.length;
    await session.handle(screenMsg(DMART_RAPIDO, true));
    expect(fake.asked.length).toBe(callsBeforeDmart + 1);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 4,
      say: "₹72 में D-Mart के लिए ऑटो बुक कर दूँ?",
      offer: { kind: "risky", yes: "हाँ, बुक करो" },
    });
  });

  test("open Instagram never hijacks a general US newspaper/article search — routes to Chrome instead", async () => {
    const CHROME = "com.android.chrome";
    const WITH_CHROME: DeviceContext = {
      ...DEVICE,
      installedApps: [...DEVICE.installedApps, { app: CHROME, name: "Chrome" }],
    };
    fake.heard = "Trump के बारे में अभी the US के किसी भी newspaper ने कोई article publish किया है? Search करना।";
    // Even if the model defaults app_name to the open Instagram app and puts Instagram in confirm_say & goal:
    fake.replies = [
      appWish({
        goal: "Search for articles about Trump published by US newspapers on Instagram.",
        app_name: "Instagram",
        search_query: "Trump US newspaper article",
        confirm_say: "मैं Instagram पर Trump के बारे में article खोज दूँ?",
      }),
    ];

    await session.handle(speak({ screen: IG_HOME, device: WITH_CHROME }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: CHROME });

    // Conversely, explicitly saying "इसपे" while on Instagram MUST stay in Instagram!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "इसपे Trump के बारे में कोई article search करना।";
    fake.replies = [
      appWish({
        goal: "Search for articles about Trump on Instagram.",
        app_name: "Instagram",
        search_query: "Trump article",
        confirm_say: "मैं Instagram पर Trump article खोज दूँ?",
      }),
      step({ action: "tap", target: 3, risky: false, say: "सर्च खोल रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: IG_HOME, device: WITH_CHROME }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3 });
  });

  test("'मेरे पास एक document है' opens Paper camera on turn 1 even when WhatsApp is open, unless WhatsApp/phone is mentioned", async () => {
    const WA_HOME = page(WHATSAPP, "WhatsApp", label("Chats", 40), label("Neha", 200));
    fake.heard = "अ मेरे पास एक document है लेकिन उसपे सब कुछ English में लिखा हुआ है और वो मुझे समझ में नहीं आता है मुझे हिंदी में चाहिए उसका detail।";
    // Even if the open WhatsApp screen biases the model away from is_about_paper:
    fake.replies = [
      appWish({
        goal: "Translate the details of an English document on WhatsApp to Hindi.",
        app_name: "WhatsApp",
        is_about_paper: false,
        confirm_say: "मैं WhatsApp पर document की detail हिंदी में समझा दूँ?",
      }),
    ];

    await session.handle(speak({ screen: WA_HOME }));
    expect(sent.at(-1)).toMatchObject({ type: "photo" });

    // Mentioning WhatsApp explicitly keeps it on WhatsApp instead of opening Paper camera.
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "WhatsApp पे एक document आया है, मुझे हिंदी में उसका detail चाहिए।";
    fake.replies = [
      appWish({
        goal: "Explain the document received on WhatsApp in Hindi.",
        app_name: "WhatsApp",
        is_about_paper: false,
        confirm_say: "मैं WhatsApp पर document समझा दूँ?",
      }),
      step({ action: "tap", target: 2, risky: false, say: "चैट खोल रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: WA_HOME }));
    expect(all("photo")).toEqual([]);
  });

  test("cleanMixedSearchQuery cleans stray Hindi glue/time words from English queries without touching Hindi queries", () => {
    expect(cleanMixedSearchQuery("Mahadev Trump US newspaper कल publish")).toBe(
      "Mahadev Trump US newspaper yesterday publish",
    );
    expect(cleanMixedSearchQuery("Boroline के बारे में")).toBe("Boroline");
    expect(cleanMixedSearchQuery("Trump US newspaper अभी नया")).toBe("Trump US newspaper latest");
    expect(cleanMixedSearchQuery("Arijit Singh के गाने")).toBe("Arijit Singh के गाने");
    expect(cleanMixedSearchQuery("Modi आज तक")).toBe("Modi आज तक");
    expect(cleanMixedSearchQuery("लाल किला")).toBe("लाल किला");
  });

  test("Rapido Drop Location wrapper (role='button', no 'input') still keeps 'type' in schema, upgrades tap-with-write / repeat tap to type, and never speaks fake progress on 'other'", async () => {
    const RAPIDO_DROP = page(
      RAPIDO,
      "Rapido",
      label("Back", 40),
      label("Your Current Location", 140),
      label("Select on map", 220),
      label("Drop location", 280), // role: "button", canWrite: undefined (wrapped EditText!)
    );
    const device = { ...DEVICE, installedApps: [...DEVICE.installedApps, { app: RAPIDO, name: "Rapido" }] };
    fake.heard = "अह Rapido पे D Mart जाने के लिए book करो।";
    fake.replies = [
      appWish({
        goal: "Book a Rapido ride to D-Mart.",
        app_name: "Rapido",
        search_query: "D-Mart",
        confirm_say: "मैं Rapido पर D-Mart के लिए बुक कर दूँ?",
      }),
      // 1) Model outputs action="tap" WITH write="D-Mart" -> must upgrade directly to type!
      step({ action: "tap", target: 4, write: "D-Mart", risky: false, say: "डी-मार्ट लिख रहा हूँ।" }),
      // 2) Model outputs action="other" with fake progress text -> must hand off honestly, NOT say "डी-मार्ट टाइप कर रहा हूँ।"!
      step({ action: "other", target: 4, risky: false, say: "डी-मार्ट टाइप कर रहा हूँ।" }),
    ];

    await session.handle(speak({ device, screen: RAPIDO_DROP }));
    const schemaActions = JSON.parse(fake.asked.at(-1)!).response_format.json_schema.schema.properties.action.enum;
    expect(schemaActions).toContain("type");
    const act = sent.at(-1) as Of<"act">;
    expect(act).toMatchObject({ type: "act", action: "type", target: 4, text: "D-Mart" });
    expect(act.submit).toBeUndefined(); // Ride apps keep autocomplete suggestions open.

    // Next screen: model mistakenly outputs action="other" with progress wording -> honest handoff.
    await session.handle(screenMsg(RAPIDO_DROP, true));
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      target: 4,
      say: "यह विकल्प अपने आप नहीं हो पा रहा। आप एक बार देखकर कर दीजिए।",
    });

    // Repeat tap on a "Drop location" button wrapper (without write field) also upgrades to type on the 2nd tap!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "Rapido पे D Mart जाना है।";
    fake.replies = [
      appWish({
        goal: "Book a Rapido ride to D-Mart.",
        app_name: "Rapido",
        search_query: "D-Mart",
        confirm_say: "मैं Rapido पर D-Mart के लिए बुक कर दूँ?",
      }),
      step({ action: "tap", target: 4, risky: false, say: "ड्रॉप लोकेशन दबा रहा हूँ।" }),
      step({ action: "tap", target: 4, risky: false, say: "डी-मार्ट टाइप कर रहा हूँ।" }),
    ];
    await session.handle(speak({ device, screen: RAPIDO_DROP }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 4 });
    await session.handle(screenMsg(RAPIDO_DROP, true));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "type", target: 4, text: "D-Mart" });
  });

  test("passive 'screen interrupted' / 'screen changed' events never restart reading during read-only screen readout", async () => {
    const IG_POST: Screen = {
      app: INSTAGRAM,
      appName: "Instagram",
      title: "thetatvaindia",
      canScrollDown: true,
      labels: [
        label("thetatvaindia", 80),
        label(
          "A 40-year-old US national was re-arrested in Tamil Nadu after a five-hour search involving police teams, drones, and villagers.",
          500,
          { role: "text", tappable: false },
        ),
      ],
    };
    fake.heard = "पूरा पढ़ो।";
    fake.replies = [
      appWish({
        goal: "Read the full text of the Instagram post.",
        app_name: "Instagram",
        is_reading_screen_text: true,
        say: "मैं पूरा पढ़कर सुनाता हूँ।",
      }),
      "तमिलनाडु में 40 वर्षीय अमेरिकी नागरिक को पाँच घंटे की तलाश के बाद फिर गिरफ्तार किया गया।",
    ];

    await session.handle(speak({ screen: IG_POST }));
    expect(sent.at(-1)).toMatchObject({ type: "say", pickText: true, done: false });
    const callsAfterRead = fake.asked.length;

    // Passive screen interrupted / changed while speaking MUST be ignored (0 LLM calls, wait only)!
    await session.handle({ type: "screen", why: "interrupted", screen: IG_POST });
    await session.handle({ type: "screen", why: "changed", screen: IG_POST });
    expect(fake.asked.length).toBe(callsAfterRead);
    expect(sent.at(-1)).toMatchObject({ type: "wait", target: 0 });

    // Explicit user follow-up ("आगे पढ़ो") still works normally!
    fake.heard = "आगे पढ़ो।";
    await session.handle(speak({ screen: IG_POST }));
    expect(sent.at(-1)).toMatchObject({ type: "read_scroll" });
  });
});

describe("live session of 2026-12-27, 23:16 to 23:22", () => {
  const TAXI_DEVICE = { ...DEVICE, installedApps: [...DEVICE.installedApps, { app: RAPIDO, name: "Rapido" }, { app: "com.nothing.camera", name: "Camera" }] };
  const say = (heard: string, screen: Screen, more: Partial<Speak> = {}) => {
    fake.heard = heard;
    return session.handle(speak({ device: TAXI_DEVICE, names: [], openable: [], screen, ...more }));
  };
  const RIDES = page(
    RAPIDO, "Rapido",
    label("Nilambag Palace Hotel", 100), label("Bike", 400), label("Cab Economy", 500), label("Double tap to book Bike", 900),
  );
  const CAB_CHOSEN = page(
    RAPIDO, "Rapido",
    label("Nilambag Palace Hotel", 100), label("Bike", 400), label("Cab Economy", 500), label("Double tap to book Cab Economy", 900),
  );
  const rideWish = (changes: object = {}) =>
    appWish({ goal: "Book a Rapido ride to Neelam Bagh Palace.", app_name: "Rapido", search_query: "Neelam Bagh Palace", confirm_say: "मैं Rapido बुक कर दूँ?", ...changes });

  describe("the words to listen for come back as if they were said", () => {
    const TERMS = [
      "WhatsApp", "Ashutosh", "Settings", "Brightness", "Font", "Text size", "Ringtone", "Volume", "Silent", "Wi-Fi", "Hotspot", "Bluetooth", "Alarm", "YouTube",
      "YouTube Music", "YT Music", "Spotify", "Instagram", "Reels", "Playlist", "Camera", "Gallery", "अक्षर", "आवाज़", "घंटी", "रोशनी", "सेटिंग्स",
    ];
    // Exactly as in the log. "Battery" is not one of the words, and the order is another one.
    const ECHO =
      "अक्षर, आवाज़, घंटी, रोशनी, Camera, Gallery, YouTube, YouTube Music, Spotify, Instagram, Reels, Playlist, Settings, Wi-Fi, Bluetooth, Hotspot, Battery, Volume, Text size, Brightness, Silent,";

    test.each([[ECHO, true], ["Settings, Brightness, Font, Text size", true], ["", false], ["WhatsApp", false], ["Camera", false],
      ["Ashutosh को WhatsApp पे call करो।", false], ["YouTube Music खोलो", false], ["Wi-Fi, Bluetooth और Hotspot बंद करो", false],
      ["Wi-Fi Bluetooth Hotspot Volume बंद करो", false], ["Brightness और Volume बढ़ा दो, Text size भी", false]] as [string, boolean][])("%s: %p", (text, isEcho) => {
      expect(isKeytermEcho(text, TERMS)).toBe(isEcho);
    });

    test("nothing is understood or offered then", async () => {
      await say(ECHO, HOME);
      expect(sent).toMatchObject([{ type: "error", reason: "not_heard" }]);
      expect(fake.asked).toEqual([]);
    });
  });

  describe("another app during a video call", () => {
    const HIDDEN = page(WHATSAPP, "WhatsApp", label("Ashutosh", 60), label("You", 700));
    const SHOWN = page(WHATSAPP, "WhatsApp", label("Ashutosh", 60), label("You", 700), label("End call", 900));
    const RIDE = "Rapido पे नीलम बाग Palace के लिए गाड़ी।";

    test("opens the app that only the plan for the words has found", async () => {
      fake.errand = { goal: "Book a Rapido ride", app_name: "Rapido", words: "नीलम बाग Palace" };
      fake.replies = [rideWish({ app_name: "", needs_other_app: true })];
      await say(RIDE, HIDDEN);
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: RAPIDO });
    });

    test("opens it too when the call's buttons are there, because they name it", async () => {
      fake.errand = { goal: "Book a Rapido ride", app_name: "Rapido", words: "नीलम बाग Palace" };
      fake.replies = [rideWish({ app_name: "", needs_other_app: true })];
      await say(RIDE, SHOWN);
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: RAPIDO });
    });

    test("opens an app that they name, although the call's buttons are there", async () => {
      fake.replies = [rideWish()];
      await say(RIDE, SHOWN);
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: RAPIDO });
    });

    test.each(["कैमरा shift करो", "Camera खोलो", "आवाज़ कम है"])("stays in the call for %s", async (heard) => {
      fake.replies = [appWish({ goal: "Fix it.", app_name: "Camera", confirm_say: "कर दूँ?" }), step({ target: 2, risky: false })];
      await say(heard, SHOWN);
      expect(all("act").filter(({ action }) => action === "open_app")).toEqual([]);
    });
  });

  describe("the camera of a video call", () => {
    const call = (...more: Label[]) => page(WHATSAPP, "WhatsApp", label("You", 700), label("End call", 900), ...more);
    const start = async (screen: Screen, ...steps: object[]) => {
      fake.replies = [appWish({ goal: "Switch to the back camera.", confirm_say: "मैं बैक कैमरा खोल दूँ?" }), ...steps];
      await say("मुझे back camera पे shift करो।", screen);
    };

    test("looks again before the same button is pressed twice, because that would turn it back", async () => {
      const BACK = call(label("Switch to back camera", 100));
      const press = step({ target: 3, risky: false });
      await start(BACK, press, press, press);
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3 });
      await session.handle(screenMsg(BACK, true));
      expect(sent.at(-1)).toMatchObject({ type: "wait" });
      // It really has not worked, so once more is right.
      await session.handle(screenMsg(BACK));
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3 });
    });

    test("is done after one press when the button always has the same name", async () => {
      const SWITCH = call(label("Switch camera", 100));
      const press = step({ target: 3, risky: false });
      await start(SWITCH, press, press);
      await session.handle(screenMsg(SWITCH, true));
      expect(all("act")).toHaveLength(1);
      expect(sent.at(-1)).toMatchObject({ type: "say", done: true });
    });

    test("tries again when the phone could not press it", async () => {
      const SWITCH = call(label("Switch camera", 100));
      const press = step({ target: 3, risky: false });
      await start(SWITCH, press, press);
      await session.handle(screenMsg(SWITCH, false));
      expect(all("act")).toHaveLength(2);
    });

    test("touches the middle of the screen when the buttons are hidden, and only then", async () => {
      const HIDDEN = page(WHATSAPP, "WhatsApp", label("Ashutosh", 60), label("You", 700));
      await start(HIDDEN, step({ target: 0, risky: false }));
      expect(fake.asked.at(-1)).toContain("Never tap their own small picture");
      const act = sent.at(-1) as Of<"act">;
      expect(act).toMatchObject({ type: "act", action: "tap" });
      expect(act.target).toBeUndefined();
    });

    test.each([["a number that is not on the screen", WHATSAPP, 9], ["another app", INSTAGRAM, 0]] as [string, string, number][])(
      "presses nothing for %s", async (_, app, target) => {
        const screen = page(app, "App", label("Ashutosh", 60), label("You", 700));
        await start(screen, step({ target, risky: false }), step({ target, risky: false }));
        expect(all("act")).toEqual([]);
      });
  });

  describe("गाड़ी is a car", () => {
    test.each([["गाड़ी book करो।", "car"], ["Rapido पे cab चाहिए", "car"], ["कार बुला दो", "car"], ["bike book करो", "bike"], ["ऑटो कर दो", "auto"],
      ["bike नहीं, गाड़ी", ""], ["Cab Economy", "car"], ["कारण बताओ", ""], ["Rapido book करो", ""]])("%s: %p", (text, vehicle) => {
      expect(vehicleIn(text)).toBe(vehicle as ReturnType<typeof vehicleIn>);
    });

    test("does not offer the bike that Rapido has chosen by itself", async () => {
      fake.replies = [
        rideWish(),
        step({ target: 4, risky: true, confirm_say: "₹28 में बाइक बुक कर दूँ?" }),
        step({ target: 3, risky: false, say: "कैब चुन रहा हूँ।" }),
      ];
      await say("गाड़ी book करो।", RIDES);
      expect(fake.asked.at(-1)).toContain("STOP: That button books a bike, but they asked for a car (cab)");
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3 });
    });

    test("offers the bike when they want one, and does not look twice at Nilambag for Neelam Bagh", async () => {
      fake.replies = [rideWish(), step({ target: 4, risky: true, confirm_say: "₹28 में बाइक बुक कर दूँ?" })];
      await say("bike book करो।", RIDES);
      expect(fake.asked).toHaveLength(2);
      expect(sent.at(-1)).toMatchObject({ type: "say", offer: { kind: "risky" } });
    });

    test.each([["Neelam Bagh Palace", "Nilambag Palace Hotel", true], ["Sector 18", "Sector 21", false], ["Himalaya Mall", "Nilambag Palace", false]] as [string, string, boolean][])(
      "%s in %s: %p", (wanted, shown, same) => expect(placeSound(shown).includes(placeSound(wanted))).toBe(same));
  });

  describe("a correction of the last question", () => {
    const refuseBike = async (heard: string, wish: object, ...steps: object[]) => {
      fake.replies = [rideWish(), step({ target: 4, risky: true, confirm_say: "₹28 में बाइक बुक कर दूँ?" }), wish, ...steps];
      await say("Rapido book करो।", RIDES);
      expect(sent.at(-1)).toMatchObject({ offer: { kind: "risky" } });
      sent = [];
      await say(heard, RIDES);
    };

    test("switches vehicle directly and still gates the final booking", async () => {
      await refuseBike(
        "नहीं गाड़ी book करो।", rideWish({ goal: "Book a car on Rapido to Neelam Bagh Palace." }),
        step({ target: 3, risky: false }), step({ target: 4, risky: false }),
      );
      expect(sent).toMatchObject([{ type: "heard" }, { type: "act", action: "tap", target: 3 }]);
      await session.handle(screenMsg(CAB_CHOSEN, true));
      expect(sent.at(-1)).toMatchObject({ type: "say", listen: true, offer: { kind: "risky" } });
      expect(all("act")).toHaveLength(1);
    });

    test("switching to another app after refusing a risky booking launches that app directly", async () => {
      await refuseBike("नहीं, Instagram खोलो।", appWish({ goal: "Open Instagram.", app_name: "Instagram" }));
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: INSTAGRAM });
    });

    test("an earlier bike does not count any more after 'bike नहीं, गाड़ी'", async () => {
      fake.replies = [rideWish(), step({ target: 4, risky: true, confirm_say: "₹28 में बाइक बुक कर दूँ?" }), rideWish({ search_query: "" }), step({ target: 3, risky: false })];
      await say("Rapido पे bike book करो।", RIDES);
      expect(fake.asked.at(-1)).toContain("The vehicle they want: a bike");
      await say("bike नहीं, गाड़ी", RIDES);
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3 });
      expect(fake.asked.at(-1)).not.toContain("The vehicle they want");
    });

    test("from a voice to a video call re-gates on Video call", async () => {
      const CHAT = page(WHATSAPP, "WhatsApp", label("Ashutosh Choudhary", 40), label("Video call", 40), label("Voice call", 40), label("Message", 900, { role: "input" }));
      const wish = (kind: string, who: string) =>
        appWish({ goal: `Make a ${kind} call to ${who} on WhatsApp.`, call: kind, who, is_about_person: true, app_name: "WhatsApp", confirm_say: "कॉल लगा दूँ?" });
      const press = (target: number) => step({ target, risky: true, starts_call: true, reaches_right: true, call_reaches: ["Ashutosh Choudhary"], confirm_say: "कॉल लगा दूँ?" });
      fake.replies = [wish("voice", "आशुतोष"), press(3), wish("video", "आशुतोष"), press(2)];
      await say("आशुतोष को WhatsApp पे call करो।", CHAT);
      sent = [];
      await say("नहीं, video call.", CHAT);
      expect(sent).toMatchObject([{ type: "heard" }, { type: "say", target: 2, offer: { kind: "risky" } }]);
    });
  });

  describe("writing the place in Rapido", () => {
    const DROP = page(RAPIDO, "Rapido", label("Back", 40), label("Your Current Location", 140), label("Drop location", 280));
    const FOUND = page(RAPIDO, "Rapido", label("Back", 40), label("Himalaya Mall Bhavnagar", 280, { role: "input" }), label("Himalaya Mall, Iscon Mega City", 400));
    const WORDS = "Himalaya Mall Bhavnagar";
    const wish = rideWish({ goal: "Go to Himalaya Mall.", search_query: WORDS });

    test("never presses Enter, whatever the model says", async () => {
      fake.replies = [wish, step({ action: "type", target: 3, write: WORDS, submit: true, risky: false })];
      await say("Himalaya Mall जाना है", DROP);
      const act = sent.at(-1) as Of<"act">;
      expect(act).toMatchObject({ action: "type", target: 3, text: WORDS });
      expect(act.submit).toBeUndefined();
    });

    test("presses the place that was found, and does not write once more", async () => {
      fake.replies = [wish, step({ action: "type", target: 3, write: WORDS, risky: false }), step({ target: 3, write: WORDS, risky: false })];
      await say("Himalaya Mall जाना है", DROP);
      await session.handle(screenMsg(FOUND, true));
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3 });
    });

    test.each([["remove stop", false], ["Remove stop 1", false], ["Remove", true], ["Remove chat", true], ["remove stopwatch", true], ["Book Bike", true]] as [string, boolean][])(
      "%s must be allowed first: %p", (text, isRisky) => expect(RISKY_BUTTON.test(text)).toBe(isRisky));
  });
});

describe("Reliability, Prism confirmation gate, search language policy, and shortcuts", () => {
  const PHONE = "com.google.android.dialer";
  const CLOCK = "com.google.android.deskclock";
  const FULL_DEVICE: DeviceContext = {
    ...DEVICE,
    availableSettings: ["display", "sound", "wifi", "alarms"],
    installedApps: [
      ...DEVICE.installedApps,
      { app: RAPIDO, name: "Rapido" },
      { app: PHONE, name: "Phone" },
      { app: CLOCK, name: "Clock" },
    ],
  };

  test("calling guardrails: normal voice call uses Phone dialer, video or explicit WhatsApp uses WhatsApp", async () => {
    // 1) Plain voice call to saved contact -> dial shortcut (NOT WhatsApp open_chat).
    fake.heard = "मम्मी को कॉल करो";
    fake.replies = [
      appWish({ goal: "Voice call Mummy", call: "voice", who: "मम्मी", is_about_person: true, app_name: "" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, names: ["Mummy"], openable: ["Mummy"], alsoCalled: { Mummy: ["मम्मी", "माँ"] } }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "dial", app: "Mummy" });

    // 2) Video call to saved contact -> WhatsApp open_chat.
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "मम्मी को वीडियो कॉल करो";
    fake.replies = [
      appWish({ goal: "Video call Mummy", call: "video", who: "मम्मी", is_about_person: true, app_name: "" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, names: ["Mummy"], openable: ["Mummy"], alsoCalled: { Mummy: ["मम्मी"] } }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_chat", app: "Mummy" });

    // 3) Explicit WhatsApp voice call to saved contact -> WhatsApp open_chat.
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "मम्मी को WhatsApp पे वॉइस कॉल करो";
    fake.replies = [
      appWish({ goal: "Voice call Mummy on WhatsApp", call: "voice", who: "मम्मी", is_about_person: true, app_name: "WhatsApp" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, names: ["Mummy"], openable: ["Mummy"], alsoCalled: { Mummy: ["मम्मी"] } }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_chat", app: "Mummy" });

    // 4) Plain voice call to unsaved contact -> opens Phone dialer app (NOT WhatsApp).
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "स्वरूप को कॉल करो";
    fake.replies = [
      appWish({ goal: "Voice call Swaroop", call: "voice", who: "स्वरूप", is_about_person: true, app_name: "" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, names: ["Mummy"], openable: ["Mummy"] }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: PHONE });
  });

  test("search language policy: enforces English-first, allows at most 1 Hindi fallback, then stops and asks", async () => {
    const WA_SEARCH = page(WHATSAPP, "WhatsApp", label("Search...", 100, { role: "input" }));
    const WA_NO_RESULTS = page(
      WHATSAPP,
      "WhatsApp",
      label("Search...", 100, { role: "input" }),
      label("No results found", 400, { role: "text", tappable: false }),
    );
    fake.heard = "WhatsApp पे निहाल का आखिरी मैसेज दिखाओ";
    fake.replies = [
      appWish({
        goal: "Show Nihal's latest message on WhatsApp",
        who: "निहाल",
        is_about_person: true,
        app_name: "WhatsApp",
        search_query: "Nihal",
        hindi_search_query: "निहाल",
      }),
      // Turn 1: even if model ignores instructions and emits Devanagari "निहाल", code enforces English "Nihal" first!
      step({ action: "type", target: 1, write: "निहाल", submit: true, risky: false, say: "निहाल खोज रहा हूँ।" }),
      // Turn 2: model retries "Nihal" after "No results" -> code automatically swaps ONCE to Hindi fallback "निहाल"!
      step({ action: "type", target: 1, write: "Nihal", submit: true, risky: false, say: "निहाल खोज रहा हूँ।" }),
      // Turn 3: model tries "निहाल" AGAIN after "No results" -> code refuses loop and asks user!
      step({ action: "type", target: 1, write: "निहाल", submit: true, risky: false, say: "निहाल खोज रहा हूँ।" }),
      // Turn 4: user clarifies "अरे वह Nihar है" -> triedQueries clears and types "Nihar"!
      appWish({
        goal: "Show Nihar's latest message on WhatsApp",
        who: "Nihar",
        is_about_person: true,
        app_name: "WhatsApp",
        search_query: "Nihar",
        hindi_search_query: "",
      }),
      step({ action: "type", target: 1, write: "Nihar", submit: true, risky: false, say: "निहार खोज रहा हूँ।" }),
    ];

    await session.handle(speak({ screen: WA_SEARCH, names: [], openable: [] }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "type", target: 1, text: "Nihal" });

    // No results screen -> recorded in history, triggers reasoning_effort="low", swaps once to Hindi "निहाल".
    await session.handle(screenMsg(WA_NO_RESULTS, true));
    expect(fake.asked.at(-1)).toContain("No results found");
    expect(JSON.parse(fake.asked.at(-1)!).reasoning_effort).toBe("low");
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "type", target: 1, text: "निहाल" });

    // Still no results -> model tries again -> stopped immediately and asks user!
    await session.handle(screenMsg(WA_NO_RESULTS, true));
    expect(all("act")).toHaveLength(2);
    expect(sent.at(-1)).toMatchObject({ type: "say", listen: true, say: expect.stringContaining("नहीं मिला") });

    // User clarifies "Nihar" -> resets triedQueries and searches "Nihar".
    fake.heard = "अरे वह Nihar है";
    await session.handle(speak({ screen: WA_NO_RESULTS, names: [], openable: [] }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "type", target: 1, text: "Nihar" });
  });

  test("Rapido unserviceable blocker is captured in history, breaks multi-step A->B->A cycle, and resets budget on clarification", async () => {
    const RAPIDO_SEARCH = page(
      RAPIDO,
      "Rapido",
      label("Back", 40),
      label("Drop location", 180, { role: "input" }),
      label("D-Mart, Bhavnagar", 320),
      label("Himalaya Mall", 420),
    );
    const RAPIDO_BLOCKED = page(
      RAPIDO,
      "Rapido",
      label("We don't service your drop location", 400, { role: "text", tappable: false }),
      label("Okay", 560),
    );
    fake.heard = "Rapido में D-Mart जाना है";
    fake.replies = [
      appWish({ goal: "Book Rapido to D-Mart", app_name: "Rapido", search_query: "D-Mart" }),
      step({ action: "tap", target: 3, risky: false, say: "D-Mart चुन रहा हूँ।" }),
      step({ action: "tap", target: 2, risky: false, say: "Okay दबा रहा हूँ।" }),
      // Model tries to tap D-Mart AGAIN on the same search screen (2-step cycle A -> B -> A)!
      step({ action: "tap", target: 3, risky: false, say: "D-Mart चुन रहा हूँ।" }),
      // User clarifies with a new destination (Shri Takteshwar Mahadev) -> budget resets, proceeds immediately!
      appWish({ goal: "Book Rapido to Shri Takteshwar Mahadev", app_name: "Rapido", search_query: "Shri Takteshwar Mahadev" }),
      step({ action: "type", target: 2, write: "Shri Takteshwar Mahadev", risky: false, say: "नई जगह लिख रहा हूँ।" }),
    ];

    await session.handle(speak({ device: FULL_DEVICE, screen: RAPIDO_SEARCH }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3 });

    await session.handle(screenMsg(RAPIDO_BLOCKED, true));
    // Blocker text is appended to history and bumps reasoning_effort="low".
    expect(fake.asked.at(-1)).toContain("We don't service your drop location");
    expect(JSON.parse(fake.asked.at(-1)!).reasoning_effort).toBe("low");
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2 });

    // Back on RAPIDO_SEARCH -> cycle breaker catches repeat tap on D-Mart immediately and explains unserviceable location!
    await session.handle(screenMsg(RAPIDO_SEARCH, true));
    expect(all("act")).toHaveLength(2);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      listen: true,
      say: expect.stringContaining("उपलब्ध नहीं है"),
    });

    // User provides a new destination -> continues smoothly without hitting step limit!
    fake.heard = "श्री तख्तेश्वर महादेव जाना है";
    await session.handle(speak({ device: FULL_DEVICE, screen: RAPIDO_SEARCH }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "type", target: 2, text: "Shri Takteshwar Mahadev" });
  });

  test("Sarvam Prism gate skips reversible/already-confirmed steps, asks on real choices/errors, and NEVER skips hard-risky Send/Pay/Unsend", async () => {
    const RAPIDO_PICKUP = page(RAPIDO, "Rapido", label("Confirm pickup", 900));
    const RAPIDO_BOOK = page(RAPIDO, "Rapido", label("Nilambag Palace", 100), label("Cab Economy ₹120", 400), label("Book Cab Economy", 900));
    const WA_SEND = page(WHATSAPP, "WhatsApp", label("Shubham", 40), label("Message", 900, { role: "input" }), label("Send", 900));

    // 1) Reversible intermediate step ("Confirm pickup") -> Prism says intermediate_step -> proceeds without asking!
    fake.gate = { choice: "intermediate_step", probabilities: { intermediate_step: 0.94, irreversible_commit: 0.04, already_confirmed_continuation: 0.01, user_preference_choice: 0.01 } };
    fake.heard = "Rapido में कैब बुक करो";
    fake.replies = [
      appWish({ goal: "Book Cab Economy on Rapido to Nilambag Palace", app_name: "Rapido", search_query: "Nilambag Palace" }),
      step({ action: "tap", target: 1, risky: true, confirm_say: "पिकअप कन्फ़र्म कर दूँ?" }),
      // Next screen: Book Cab Economy (1st time) -> Prism says irreversible_commit -> asks user!
      step({ action: "tap", target: 3, risky: true, confirm_say: "₹120 में कैब बुक कर दूँ?" }),
      // After user approves, pickup adjusts and Book Cab Economy appears again -> Prism says already_confirmed_continuation -> skips asking!
      step({ action: "tap", target: 3, risky: true, confirm_say: "₹120 में कैब बुक कर दूँ?" }),
    ];

    await session.handle(speak({ device: FULL_DEVICE, screen: RAPIDO_PICKUP }));
    expect(fake.gated).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 1 });
    expect((sent.at(-1) as Of<"act">).risky).toBeUndefined();

    // First Book Cab Economy -> Prism asks!
    fake.gate = { choice: "irreversible_commit", probabilities: { irreversible_commit: 0.92, intermediate_step: 0.04, already_confirmed_continuation: 0.02, user_preference_choice: 0.02 } };
    await session.handle(screenMsg(RAPIDO_BOOK, true));
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 3, offer: { kind: "risky", yes: "हाँ, बुक करो" } });

    // User approves -> executes risky=true and records approval in approvedCommits.
    await session.handle(permit(true, RAPIDO_BOOK));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3, risky: true });

    // Second Book Cab Economy (same terms) -> Prism sees already_confirmed_by_user and skips re-asking!
    fake.gate = { choice: "already_confirmed_continuation", probabilities: { already_confirmed_continuation: 0.95, irreversible_commit: 0.03, intermediate_step: 0.01, user_preference_choice: 0.01 } };
    await session.handle(screenMsg(RAPIDO_BOOK, true));
    expect(JSON.stringify(fake.gated.at(-1))).toContain("Book Cab Economy");
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3 });

    // 2) Hard-risky floor: Send ALWAYS asks WITHOUT even calling Prism, even if fake.gate says intermediate_step 0.99!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.gate = { choice: "intermediate_step", probabilities: { intermediate_step: 0.99, irreversible_commit: 0.01, already_confirmed_continuation: 0, user_preference_choice: 0 } };
    fake.heard = "WhatsApp पे मैसेज भेजो";
    fake.replies = [
      appWish({ goal: "Send message on WhatsApp", app_name: "WhatsApp" }),
      step({ action: "tap", target: 3, risky: true, confirm_say: "भेज दूँ?" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: WA_SEND }));
    expect(fake.gated).toEqual([]);
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 3, offer: { kind: "risky", yes: "हाँ, भेज दो" } });

    // 3) Prism HTTP 500 fails safe to asking!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.gate = 500;
    fake.heard = "Rapido में कैब बुक करो";
    fake.replies = [
      appWish({ goal: "Book Cab Economy on Rapido to Nilambag Palace", app_name: "Rapido", search_query: "Nilambag Palace" }),
      step({ action: "tap", target: 3, risky: true, confirm_say: "₹120 में कैब बुक कर दूँ?" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: RAPIDO_BOOK }));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 3, offer: { kind: "risky" } });
  });

  test("retries once inside decide() when autonomous tap returns target=0 on a non-call screen", async () => {
    fake.heard = "Instagram पे Messages खोलो";
    fake.replies = [
      appWish({ goal: "Open Messages on Instagram", app_name: "Instagram" }),
      // First reply mistakenly returns target=0 for action=tap -> decide() retries once!
      step({ action: "tap", target: 0, risky: false, say: "मैसेज खोल रहा हूँ।" }),
      step({ action: "tap", target: 2, risky: false, say: "मैसेज खोल रहा हूँ।" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: IG_HOME }));
    expect(fake.asked.at(-1)).toContain("target=0");
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2 });
  });

  test("instant native set_alarm shortcut parses Hindi/English time, fast-paths done, and falls back if device refuses", async () => {
    expect(parseAlarmTime("सुबह 7 बजे का अलार्म लगा दो")).toEqual({ hour: 7, minute: 0 });
    expect(parseAlarmTime("शाम 6:30 बजे अलार्म")).toEqual({ hour: 18, minute: 30 });
    expect(parseAlarmTime("रात 10:15 पर जगा देना")).toEqual({ hour: 22, minute: 15 });
    expect(parseAlarmTime("दोपहर 12 बजे अलार्म")).toEqual({ hour: 12, minute: 0 });
    expect(parseAlarmTime("सुबह 7:45 am alarm")).toEqual({ hour: 7, minute: 45 });
    expect(parseAlarmTime("set alarm for 9 pm")).toEqual({ hour: 21, minute: 0 });
    expect(parseAlarmTime("अलार्म लगा दो")).toBeUndefined();

    // 1) Happy path: set_alarm -> Clock returns acted=true -> instant done with 0 vision LLM calls!
    const CLOCK_ALARMS = page(CLOCK, "Clock", label("Alarm", 60), label("7:00 AM", 300), label("Add alarm", 900));
    fake.heard = "सुबह 7 बजे का अलार्म लगा दो";
    fake.replies = [
      appWish({ goal: "Set an alarm for 7:00 AM", setting: "alarms", alarm_hour: 7, alarm_minute: 0 }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: HOME }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "set_alarm", hour: 7, minute: 0 });
    await session.handle(screenMsg(CLOCK_ALARMS, true));
    expect(fake.asked).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: expect.stringMatching(/^(आज|कल) सुबह 7 बजे का अलार्म लग गया है।$/) });

    // 2) OEM refuses direct intent (acted=false) -> automatically falls back to open_setting alarms!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "सुबह 7 बजे का अलार्म लगा दो";
    fake.replies = [
      appWish({ goal: "Set an alarm for 7:00 AM", setting: "alarms", alarm_hour: 7, alarm_minute: 0 }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: HOME }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "set_alarm", hour: 7, minute: 0 });
    await session.handle(screenMsg(HOME, false));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_setting", app: "alarms" });
  });

  test("alarm schedules: daily/repeating uses EXTRA_DAYS, specific calendar dates continue into Clock Schedule alarm UI", async () => {
    // Fixed reference date: Monday, 28 Dec 2026, 15:37.
    const MON_PM = new Date(2026, 11, 28, 15, 37, 0);
    const MON_6AM = new Date(2026, 11, 28, 6, 0, 0);

    expect(parseAlarmSchedule("1 January सुबह 5 बजे का alarm लगा दो।", { hour: 5, minute: 0 }, MON_PM)).toEqual({
      hour: 5, minute: 0, date: "Friday, 1 January 2027",
    });
    expect(parseAlarmSchedule("7 January Monday का alarm लगाओ सुबह 5:35 का।", { hour: 5, minute: 35 }, MON_PM)).toEqual({
      hour: 5, minute: 35, date: "Thursday, 7 January 2027",
    });
    expect(parseAlarmSchedule("Saturday का सुबह 7:30 बजे का alarm लगाओ।", { hour: 7, minute: 30 }, MON_PM)).toEqual({
      hour: 7, minute: 30, date: "Saturday, 2 January 2027",
    });
    // Tuesday 1:00 AM spoken on Monday 15:37 IS already tomorrow (the natural next occurrence)!
    expect(parseAlarmSchedule("Tuesday का सुबह 1:00 बजे का alarm लगाओ।", { hour: 1, minute: 0 }, MON_PM)).toEqual({
      hour: 1, minute: 0,
    });
    expect(parseAlarmSchedule("Friday का सुबह 1 बजे का alarm लगाओ।", { hour: 1, minute: 0 }, MON_PM)).toEqual({
      hour: 1, minute: 0, date: "Friday, 1 January 2027",
    });
    expect(parseAlarmSchedule("हर रोज़ 3:38 PM का alarm लगाओ।", { hour: 15, minute: 38 }, MON_PM)).toEqual({
      hour: 15, minute: 38, days: [1, 2, 3, 4, 5, 6, 7],
    });
    expect(parseAlarmSchedule("हर Saturday सुबह 7:30 बजे", { hour: 7, minute: 30 }, MON_PM)).toEqual({
      hour: 7, minute: 30, days: [7],
    });
    expect(parseAlarmSchedule("सोमवार से शुक्रवार सुबह 6 बजे", { hour: 6, minute: 0 }, MON_PM)).toEqual({
      hour: 6, minute: 0, days: [2, 3, 4, 5, 6],
    });
    expect(parseAlarmSchedule("परसों सुबह 6 बजे", { hour: 6, minute: 0 }, MON_PM)).toEqual({
      hour: 6, minute: 0, date: "Wednesday, 30 December 2026",
    });
    // "कल सुबह 7 बजे" at 6:00 AM is NOT the next occurrence (today 7 AM is) -> needs date! At 15:37 -> natural next occurrence!
    expect(parseAlarmSchedule("कल सुबह 7 बजे", { hour: 7, minute: 0 }, MON_6AM)).toEqual({
      hour: 7, minute: 0, date: "Tuesday, 29 December 2026",
    });
    expect(parseAlarmSchedule("कल सुबह 7 बजे", { hour: 7, minute: 0 }, MON_PM)).toEqual({
      hour: 7, minute: 0,
    });

    // 1) Daily alarm -> sends days=[1..7] and fast-paths done!
    const CLOCK_ALARMS = page(CLOCK, "Clock", label("Alarm", 60), label("3:38 PM", 300), label("Every day", 360));
    fake.heard = "हर रोज़ 3:38 PM का alarm लगाओ।";
    fake.replies = [
      appWish({ goal: "Set a daily alarm at 3:38 PM", setting: "alarms", alarm_hour: 15, alarm_minute: 38, alarm_days: ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: HOME }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "set_alarm", hour: 15, minute: 38, days: [1, 2, 3, 4, 5, 6, 7] });
    await session.handle(screenMsg(CLOCK_ALARMS, true));
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "हर रोज़ दोपहर 3:38 का अलार्म लग गया है।" });

    // 2) Specific future calendar date -> opens Clock via set_alarm, does NOT fast-path done, and taps "Schedule alarm" without risky block!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    const CLOCK_EXPANDED = page(
      CLOCK,
      "Clock",
      label("5:00 AM", 200),
      label("Tomorrow", 260, { role: "text", tappable: false }),
      label("Schedule alarm", 340),
    );
    expect(RISKY_BUTTON.test("Schedule alarm")).toBe(false);
    expect(RISKY_BUTTON.test("Schedule ride")).toBe(true);

    fake.heard = "15 August सुबह 5 बजे का alarm लगा दो।";
    fake.replies = [
      appWish({ goal: "Set an alarm for 15 August at 5:00 AM", setting: "alarms", alarm_hour: 5, alarm_minute: 0, alarm_date: "15 August" }),
      step({ action: "tap", target: 3, risky: false, say: "तारीख चुन रहा हूँ।" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: HOME }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "set_alarm", hour: 5, minute: 0 });
    await session.handle(screenMsg(CLOCK_EXPANDED, true));
    // Must NOT say "अलार्म लग गया है" while it still says Tomorrow — must tap "Schedule alarm" directly!
    expect(fake.asked.at(-1)).toContain("Required one-time alarm date to schedule in Clock:");
    expect(fake.asked.at(-1)).toContain("App hint (Clock):");
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3 });
  });

  test("Clock alarm-sound follow-up never contradicts itself by opening Phone Sound Settings, and tap cycle key ignores unused direction", async () => {
    const CLOCK_SCREEN = page(CLOCK, "Clock", label("3:38 PM", 200), label("Default (Cesium)", 300));
    fake.heard = "इस अलार्म की घंटी बदल दो";
    // Even if understand() says setting="ringtone" with goal "... in the Clock app", stays on Clock ("alarms")!
    fake.replies = [
      appWish({ goal: "Change alarm ringtone sound in the Clock app", setting: "ringtone" }),
      step({ action: "tap", target: 2, risky: false, say: "अलार्म की घंटी खोल रहा हूँ।" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: CLOCK_SCREEN }));
    // Must stay in Clock and tap #2 directly instead of opening Android Sound Settings!
    expect(all("act").filter(({ action }) => action === "open_setting")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2 });

    // Action-scoped cycle key catches 2-step tap cycles even if model emits different unused direction ("up" vs "down"),
    // gives ONE reasoned corrective retry on non-blocker cycles, and preserves decision.note in <history>!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    const S1 = page(INSTAGRAM, "Instagram", label("Settings", 200), label("Expand menu", 300), label("Home", 900));
    const S2 = page(INSTAGRAM, "Instagram", label("Back", 40), label("Search", 200));
    fake.heard = "Instagram में सेटिंग्स खोलो";
    fake.replies = [
      appWish({ goal: "Open Settings in Instagram", app_name: "Instagram" }),
      step({ action: "tap", target: 1, direction: "up", note: "Trying Settings row", risky: false }),
      step({ action: "back", target: 1, direction: "up", note: "Wrong menu opened; going back", risky: false }),
      // 1) Repeated tap #1 with a DIFFERENT unused direction ("down") -> triggers 1 corrective retry with reasoning_effort="low"!
      step({ action: "tap", target: 1, direction: "down", risky: false }),
      // Corrective retry picks a DIFFERENT button (#2 Expand menu) -> succeeds instead of quitting prematurely!
      step({ action: "tap", target: 2, direction: "up", note: "Trying Expand menu instead", risky: false }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: S1 }));
    await session.handle(screenMsg(S2, true));
    await session.handle(screenMsg(S1, true));
    // Verify decision.note was preserved in <history>, corrective prompt + reasoning_effort="low" fired, and #2 ran!
    expect(fake.asked.at(-1)).toContain("Wrong menu opened; going back");
    expect(fake.asked.at(-1)).toContain('Do NOT repeat tap on \\"Settings\\"');
    expect(JSON.parse(fake.asked.at(-1)!).reasoning_effort).toBe("low");
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2 });

    // If the corrective retry STILL repeats the same cyclic button, it stops and asks; user follow-up resets loop history.
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "Instagram में सेटिंग्स खोलो";
    fake.replies = [
      appWish({ goal: "Open Settings in Instagram", app_name: "Instagram" }),
      step({ action: "tap", target: 1, direction: "up", risky: false }),
      step({ action: "back", target: 1, direction: "up", risky: false }),
      step({ action: "tap", target: 1, direction: "down", risky: false }),
      // Corrective retry STILL insists on #1 -> stops and asks user!
      step({ action: "tap", target: 1, direction: "up", risky: false }),
      // User speaks a continuation -> recentAutoSteps cleared so next action isn't immediately blocked!
      appWish({ only_going_on: true, goal: "Try again" }),
      step({ action: "tap", target: 1, direction: "up", risky: false }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: S1 }));
    await session.handle(screenMsg(S2, true));
    await session.handle(screenMsg(S1, true));
    expect(sent.at(-1)).toMatchObject({ type: "say", listen: true, say: expect.stringContaining("बार-बार") });

    fake.heard = "फिर से कोशिश करो";
    await session.handle(speak({ device: FULL_DEVICE, screen: S1 }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 1 });
  });

  test("generic ride request opens sole installed ride app directly, or asks when multiple ride apps exist", async () => {
    // 1) Only Rapido installed -> "गौरीशंकर लेक जाने के लिए गाड़ी book करो" opens Rapido directly (never searches Google!).
    fake.heard = "गौरीशंकर लेक जाने के लिए गाड़ी book करो।";
    fake.replies = [
      appWish({ goal: "Book a cab to Gauri Shankar Lake.", app_name: "", search_query: "Gauri Shankar Lake" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: HOME }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: RAPIDO });

    // 2) Multiple ride apps installed (Rapido + Uber) -> asks which one!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    const TWO_RIDE_DEVICE: DeviceContext = {
      ...FULL_DEVICE,
      installedApps: [...FULL_DEVICE.installedApps, { app: "com.ubercab", name: "Uber" }],
    };
    fake.heard = "गौरीशंकर लेक जाने के लिए गाड़ी book करो।";
    fake.replies = [
      appWish({ goal: "Book a cab to Gauri Shankar Lake.", app_name: "", search_query: "Gauri Shankar Lake" }),
    ];
    await session.handle(speak({ device: TWO_RIDE_DEVICE, screen: HOME }));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      listen: true,
      say: "Rapido या Uber, किसमें बुक करूँ?",
    });
  });

  test("YouTube hint guides video-player quality tap and autonomous wait caps at 3 consecutive waits", async () => {
    const YT_PLAYER = page(
      YOUTUBE,
      "YouTube",
      label("Video player", 200),
      label("More actions", 900),
    );
    fake.heard = "इस video का quality सबसे ज्यादा बढ़ा दो।";
    fake.replies = [
      appWish({ goal: "Increase video quality to highest on YouTube", app_name: "YouTube" }),
      step({ action: "tap", target: 1, risky: false, say: "वीडियो दबा रहा हूँ।" }),
      step({ kind: "wait", action: "other", target: 0, say: "" }),
      step({ kind: "wait", action: "other", target: 0, say: "" }),
      step({ kind: "wait", action: "other", target: 0, say: "" }),
      step({ action: "tap", target: 1, risky: false, say: "वीडियो दबा रहा हूँ।" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: YT_PLAYER }));
    expect(fake.asked.at(-1)).toContain("App hint (YouTube):");
    expect(fake.asked.at(-1)).toContain("NEVER tap 'More actions'");

    // 3 consecutive waits allowed, then 4th screen removes "wait" from the schema!
    await session.handle(screenMsg(YT_PLAYER, true));
    expect(sent.at(-1)).toMatchObject({ type: "wait" });
    await session.handle(screenMsg(YT_PLAYER, true));
    expect(sent.at(-1)).toMatchObject({ type: "wait" });
    await session.handle(screenMsg(YT_PLAYER, true));
    expect(sent.at(-1)).toMatchObject({ type: "wait" });
    await session.handle(screenMsg(YT_PLAYER, true));
    const fourthKinds = JSON.parse(fake.asked.at(-1)!).response_format.json_schema.schema.properties.kind.enum;
    expect(fourthKinds).not.toContain("wait");
  });

  test("cross-app Share routes to source app (YouTube, not WhatsApp), accepts 'आ भेज दो।', and avoids bank-SMS OTP on YouTube", async () => {
    // 1) "आ भेज दो।" (dropped leading ह from "हाँ भेज दो") counts as YES; bare "आ" still returns undefined!
    expect(yesOrNo("आ भेज दो।")).toBe(true);
    expect(yesOrNo("अह कर दो")).toBe(true);
    expect(yesOrNo("आ नहीं")).toBe(false);
    expect(yesOrNo("आ")).toBeUndefined();

    // 2) Sharing currently playing YouTube song to WhatsApp from Instagram opens YouTube (SOURCE), NOT WhatsApp!
    fake.heard = "YouTube पे अभी जो गाना बज रहा है वो तुम WhatsApp में आशु Airtel number को share करो।";
    fake.replies = [
      appWish({
        goal: "Share the currently playing YouTube song in WhatsApp with Ashu Airtel.",
        who: "आशु",
        is_about_person: true,
        app_name: "WhatsApp",
      }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: IG_HOME, names: ["Ashu"], openable: ["Ashu"] }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: YOUTUBE });

    // 3) Sharing "इस गाने को WhatsApp पे share करो" while ALREADY on YouTube stays on YouTube and taps Share directly (no risky block)!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    const YT_SONG = page(YOUTUBE, "YouTube", label("SANAM - Apna Bana De", 200), label("Share", 400));
    fake.heard = "इस गाने को WhatsApp पे आशु Airtel number को share करो।";
    fake.replies = [
      appWish({
        goal: "Share the currently playing song on YouTube via WhatsApp to Ashu Airtel.",
        who: "आशु",
        is_about_person: true,
        app_name: "WhatsApp",
      }),
      step({ action: "tap", target: 2, risky: false, say: "शेयर खोल रहा हूँ।" }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: YT_SONG, names: ["Ashu"], openable: ["Ashu"] }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2 });

    // 4) explain_message on YouTube ("क्या हुआ?") NEVER runs bank-SMS/OTP boilerplate!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "क्या हुआ?";
    fake.replies = [
      appWish({ goal: "Explain what happened on YouTube", app_name: "YouTube" }),
      step({ kind: "explain_message", action: "other", target: 1, say: "" }),
      "यूट्यूब पर सनम का गाना चल रहा है।",
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: YT_SONG }));
    expect(fake.checked).toEqual([]);
    expect((sent.at(-1) as Of<"say">).say).toBe("यूट्यूब पर सनम का गाना चल रहा है।");
    expect((sent.at(-1) as Of<"say">).say).not.toContain("ओटीपी");

    // 5) Non-settings YouTube prompt omits unrelated device volume/brightness state from <device>!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    const DEVICE_WITH_STATE: DeviceContext = {
      ...FULL_DEVICE,
      state: { fontScale: 1, densityScale: 1, ringerMode: "normal", darkMode: false, mediaVolume: 6, mediaVolumeMax: 15, brightness: 120 },
    };
    fake.heard = "इस video की quality बढ़ा दो";
    fake.replies = [
      appWish({ goal: "Increase video quality to highest on YouTube", app_name: "YouTube" }),
      step({ action: "tap", target: 1, risky: false }),
    ];
    await session.handle(speak({ device: DEVICE_WITH_STATE, screen: YT_SONG }));
    expect(fake.asked.at(-1)).not.toContain("Set now:");
    expect(fake.asked.at(-1)).not.toContain("media volume");

    // 6) Follow-up clarification ("वो जिसका गाना अभी बज रहा है") receives recent earlier task context!
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    const PLAYED_SANAM: Earlier = {
      secondsAgo: 60,
      asked: "YouTube पे सनम का सबसे latest गाना बजाओ।",
      appName: "YouTube",
      answer: "सनम का नया गाना 'अपना बना दे' चल रहा है, हो गया।",
    };
    const IG_RESULTS = page(INSTAGRAM, "Instagram", label("sana.malhotraa", 200), label("sanamband", 320));
    fake.heard = "सनम का Instagram page ढूंढो।";
    fake.goesOn = 0.05;
    fake.replies = [
      appWish({ goal: "Find Sanam's Instagram page", app_name: "Instagram", search_query: "Sanam" }),
      step({ kind: "ask", action: "other", target: 0, say: "कौन सा सनम खोलूँ?" }),
      appWish({ goal: "Open sanamband Instagram page", app_name: "Instagram" }),
      step({ action: "tap", target: 2, risky: false }),
    ];
    await session.handle(speak({ device: FULL_DEVICE, screen: IG_RESULTS, earlier: [PLAYED_SANAM] }));
    expect(sent.at(-1)).toMatchObject({ type: "say", listen: true });

    fake.heard = "वो जिसका गाना अभी बज रहा है।";
    await session.handle(speak({ device: FULL_DEVICE, screen: IG_RESULTS, earlier: [PLAYED_SANAM] }));
    // Second understand() call received the recent YouTube SANAM task!
    expect(fake.asked[2]).toContain("अपना बना दे");
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2 });
  });
});

describe("live session of 2026-12-28, 16:31 to 16:44", () => {
  const CLOCK = "com.google.android.deskclock";
  const device: DeviceContext = {
    ...DEVICE, availableSettings: ["display", "alarms"], installedApps: [...DEVICE.installedApps, { app: CLOCK, name: "Clock" }],
  };
  const TUESDAY: Earlier = { secondsAgo: 60, asked: "हर Tuesday के लिए।", appName: "Clock", answer: "हर मंगलवार सुबह 10:45 का अलार्म लग गया है।" };
  const FRIDAY: Earlier = { secondsAgo: 15, asked: "हर Friday 4:40 का अलार्म", appName: "Clock", answer: "हर शुक्रवार शाम 4:40 का अलार्म लग गया है।" };
  const alarm = (time: string, on: boolean, top: number) => label(`${time} alarm (${on ? "on" : "off"})`, top, { role: "switch" });
  const acts = () => all("act").map(({ action, target }) => (target ? `${action} ${target}` : action));

  describe("the day of an alarm", () => {
    const at = { hour: 10, minute: 45 };
    const MONDAY = new Date(2026, 11, 28, 16, 37);

    test.each([
      ["हर ट्यूज़डे सुबह 10:45 का अलार्म", [3]],
      ["हर मंगल को सुबह 10:45", [3]],
      ["सोम, बुध और शुक्र को सुबह 10:45", [2, 4, 6]],
      ["हर शनि और रवि को", [1, 7]],
      ["हर वेडनेसडे और फ़्राइडे", [4, 6]],
    ])("%s", (words, days) => {
      expect(parseAlarmSchedule(words, at, MONDAY).days).toEqual(days);
    });

    test("comes from the model by name, and never as a number", () => {
      expect(parseAlarmSchedule("वैसा ही", at, MONDAY, ["tuesday"]).days).toEqual([3]);
      expect(parseAlarmSchedule("वैसा ही", at, MONDAY, [2] as unknown as string[]).days).toBeUndefined();
    });

    test("is not taken from a word that only looks like one", () => {
      expect(parseAlarmSchedule("शुक्रिया, मंगल भवन का अलार्म", at, MONDAY).days).toBeUndefined();
    });

    test("is said with the time and the name", () => {
      expect(alarmIsSet({ ...at, days: [3], label: "BP की दवाई" }, MONDAY)).toBe("हर मंगलवार सुबह 10:45 का अलार्म लग गया है। इसका नाम है, BP की दवाई।");
      expect(alarmIsSet({ hour: 6, minute: 0, days: [2, 3, 4, 5, 6] }, MONDAY)).toBe("सोमवार से शुक्रवार सुबह 6 बजे का अलार्म लग गया है।");
      expect(alarmIsSet({ hour: 16, minute: 40, days: [2, 4, 6] }, MONDAY)).toBe("हर सोमवार, बुधवार और शुक्रवार शाम 4:40 का अलार्म लग गया है।");
      expect(alarmIsSet({ hour: 21, minute: 5 }, MONDAY)).toBe("आज रात 9:05 का अलार्म लग गया है।");
      expect(alarmIsSet(at, MONDAY)).toBe("कल सुबह 10:45 का अलार्म लग गया है।");
    });
  });

  test("the name goes to the phone with a new alarm, but never a name made of the time", async () => {
    fake.heard = "हर मंगलवार सुबह 10:45 पर BP की दवाई का अलार्म लगा दो";
    fake.replies = [appWish({ goal: "Set an alarm", setting: "alarms", alarm_hour: 10, alarm_minute: 45, alarm_label: "BP की दवाई" })];
    await session.handle(speak({ device }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "set_alarm", days: [3], text: "BP की दवाई" });
    await session.handle(screenMsg(page(CLOCK, "Clock", alarm("१०:४५", true, 300)), true));
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "हर मंगलवार सुबह 10:45 का अलार्म लग गया है। इसका नाम है, BP की दवाई।" });

    fake.heard = "सुबह 7 बजे का अलार्म लगा दो";
    fake.replies = [appWish({ goal: "Set an alarm", setting: "alarms", alarm_hour: 7, alarm_minute: 0, alarm_label: "सुबह 7 बजे का अलार्म" })];
    await session.handle(speak({ device }));
    expect(all("act").at(-1)!.text).toBeUndefined();
  });

  test("does not say that an alarm is set when the clock does not show it", async () => {
    fake.heard = "सुबह 7 बजे का अलार्म लगा दो";
    fake.replies = [
      appWish({ goal: "Set an alarm for 7:00 AM", setting: "alarms", alarm_hour: 7, alarm_minute: 0 }),
      step({ target: 2, say: "अलार्म जोड़ रहा हूँ।" }),
    ];
    await session.handle(speak({ device }));
    const WITHOUT = page(CLOCK, "Clock", alarm("17:00", true, 300), label("Add alarm", 900));
    await session.handle(screenMsg(WITHOUT, true));
    expect(sent.at(-1)).toEqual({ type: "wait", target: 0 }); // The clock can still be opening.
    await session.handle(screenMsg(WITHOUT));
    expect(all("say")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2 });
  });

  describe("a new alarm in a long list", () => {
    const list = (times: string[], canScrollDown: boolean): Screen => ({
      ...page(CLOCK, "Clock", ...times.map((time, i) => alarm(time, true, 100 + i * 200))), canScrollDown, canScrollUp: true,
    });
    const TOP = list(["1:00", "2:20", "3:40"], true);

    beforeEach(async () => {
      fake.heard = "शाम 4:40 का अलार्म लगा दो";
      fake.replies = [appWish({ goal: "Set an alarm for 4:40 PM", setting: "alarms", alarm_hour: 16, alarm_minute: 40 })];
      await session.handle(speak({ device }));
      await session.handle(screenMsg(TOP, true));
      await session.handle(screenMsg(TOP));
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "swipe", direction: "up" });
    });

    test("is looked for further down, and only then Madad says that it is set", async () => {
      await session.handle(screenMsg(list(["5:00", "6:20", "7:40"], true), true));
      expect(all("say")).toEqual([]);
      await session.handle(screenMsg(list(["8:30", "9:00", "4:40"], false), true));
      expect(all("say")).toMatchObject([{ done: true, say: expect.stringContaining("शाम 4:40 का अलार्म लग गया है।") }]);
      expect(fake.asked).toHaveLength(1); // All of that without a question to the model.
    });

    test("is not said to be set when it is nowhere in it", async () => {
      fake.replies = [step({ target: 1 })];
      await session.handle(screenMsg(list(["8:30", "9:00", "10:20"], false), true));
      expect(all("say")).toEqual([]);
      expect(fake.asked.at(-1)).toContain("Only if it is really not in the list with the right days, add it");
    });

    test("is not taken for an older one that is switched off", async () => {
      fake.replies = [step({ target: 1 })];
      const OFF = page(CLOCK, "Clock", alarm("4:40", false, 300));
      await session.handle(screenMsg({ ...OFF, canScrollDown: false, canScrollUp: true }, true));
      expect(all("say")).toEqual([]);
    });

    test("does not start all over when the list could not be moved", async () => {
      fake.replies = [step({ target: 1 })];
      await session.handle(screenMsg(TOP, false));
      expect(all("act").filter(({ action }) => action === "open_setting")).toEqual([]);
      expect(fake.asked).toHaveLength(2);
    });
  });

  describe("a clock that opened too slowly for the phone", () => {
    const card = (day: string) => [label(`Alarm ${day} 4:50 PM Alarm is currently on`, 200), alarm("4:50 PM", true, 300)];

    beforeEach(async () => {
      fake.heard = "हर शुक्रवार शाम 4:50 का अलार्म लगा दो";
      fake.replies = [appWish({ goal: "Set an alarm", setting: "alarms", alarm_hour: 16, alarm_minute: 50 }), step({ target: 3 })];
      await session.handle(speak({ device }));
      await session.handle(screenMsg(HOME, false));
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_setting", app: "alarms" });
    });

    test("has set the alarm all the same, and Madad says which one", async () => {
      await session.handle(screenMsg(page(CLOCK, "Clock", ...card("Friday")), true));
      expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "हर शुक्रवार शाम 4:50 का अलार्म लग गया है।" });
      expect(fake.asked).toHaveLength(1);
    });

    test.each(["Tomorrow", "Tuesday", "Monday Friday"])("but an older one for %s is not that alarm, so it is added", async (day) => {
      await session.handle(screenMsg(page(CLOCK, "Clock", ...card(day), label("Add alarm", 900)), true));
      expect(all("say")).toEqual([]);
      expect(fake.asked.at(-1)).toContain("Only if it is really not in the list with the right days, add it");
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 3 });
    });
  });

  test.each([
    ["इस alarm का नाम रखो दवाई खा लो BP की दवाई।", { alarm_label: "दवाई खा लो BP की दवाई" }],
    ["7 बजे वाला अलार्म हटा दो", { alarm_hour: 7, alarm_minute: 0 }],
    ["हर Tuesday के लिए", { alarm_change: true, alarm_days: ["tuesday"] }],
  ])("%s changes that alarm, and makes no new one", async (heard, more) => {
    fake.heard = heard;
    fake.goesOn = 0.9;
    fake.replies = [appWish({ goal: "Change the alarm", setting: "alarms", alarm_hour: 10, alarm_minute: 45, ...more }), step({ target: 1 })];
    await session.handle(speak({ device, earlier: [TUESDAY] }));
    expect(acts()).toEqual(["open_setting"]);
    await session.handle(screenMsg(page(CLOCK, "Clock", alarm("10:45", true, 300)), true));
    expect(fake.asked.at(-1)).toContain("Never press + for this");
    if ("alarm_label" in more) expect(fake.asked.at(-1)).toContain("दवाई खा लो BP की दवाई");
  });

  test("the name of an alarm is written as it was said, without Enter", async () => {
    fake.heard = "इस alarm का नाम रखो BP की दवाई";
    const dialog = page(CLOCK, "Clock", label("Label", 300, { role: "input" }), label("OK", 500));
    fake.replies = [
      appWish({ goal: "Name the alarm", setting: "alarms", alarm_label: "BP की दवाई", search_query: "BP medicine", hindi_search_query: "दवाई" }),
      step({ action: "type", target: 1, write: "BP की दवाई", submit: true }),
    ];
    await session.handle(speak({ device, screen: dialog }));
    const act = sent.at(-1) as Of<"act">;
    expect(act).toMatchObject({ action: "type", text: "BP की दवाई" });
    expect(act.submit).toBeUndefined();
  });

  test("which alarm it was is answered with the last one, without looking at the clock", async () => {
    fake.heard = "कौन सा alarm लगाया है तुमने?";
    fake.goesOn = 0.66;
    fake.replies = [appWish({ goal: "Read the alarm", app_name: "Clock", answer_from_earlier: TUESDAY.answer })];
    await session.handle(speak({ device, earlier: [TUESDAY, FRIDAY] }));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: FRIDAY.answer });

    // It got another name since.
    const renamed = { ...FRIDAY, secondsAgo: 10, asked: "इसका नाम रखो पूजा", answer: "शुक्रवार 4:40 का अलार्म अब पूजा नाम से सेव हो गया।" };
    fake.replies = [appWish({ goal: "Read the alarm", app_name: "Clock" })];
    await session.handle(speak({ device, earlier: [TUESDAY, FRIDAY, renamed] }));
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: renamed.answer });
  });

  test.each([
    ["switched off", { asked: "Friday वाला हटा दो", answer: "शुक्रवार 4:40 का अलार्म बंद कर दिया है, मिटाया नहीं।" }],
    ["given a name, without its time", { asked: "इस अलार्म का नाम रखो पूजा", answer: "नाम बदल दिया है।" }],
    ["stopped", { asked: "alarm का समय बदलो", answer: "ठीक है, रुक गया।" }],
  ])("but if it was %s since, Madad looks at the clock, and changes nothing", async (_, since) => {
    fake.heard = "कौन सा alarm लगाया है तुमने?";
    fake.goesOn = 0.9;
    fake.replies = [
      appWish({ goal: "Change the existing alarm to every Friday", setting: "alarms", alarm_change: true, alarm_hour: 16, alarm_minute: 40, answer_from_earlier: FRIDAY.answer }),
      step({ kind: "done", action: "other", say: "कोई अलार्म चालू नहीं है।" }),
    ];
    await session.handle(speak({ device, earlier: [FRIDAY, { ...FRIDAY, secondsAgo: 5, ...since }] }));
    expect(acts()).toEqual(["open_setting"]);
    await session.handle(screenMsg(page(CLOCK, "Clock", alarm("4:40", false, 300)), true));
    expect(fake.asked.at(-1)).toContain("Change nothing.");
    expect(fake.asked.at(-1)).not.toContain("Change the existing alarm");
  });

  test.each(["क्या आप 6 बजे का alarm set कर दोगे?", "क्या तुम सुबह 6 बजे का अलार्म लगा सकते हो?"])("%s sets a new one", async (heard) => {
    fake.heard = heard;
    fake.goesOn = 0.9;
    fake.replies = [appWish({ goal: "Set a 6:00 AM alarm", setting: "alarms", alarm_hour: 6, alarm_minute: 0, answer_from_earlier: FRIDAY.answer })];
    await session.handle(speak({ device, earlier: [FRIDAY] }));
    expect(all("say")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "set_alarm", hour: 6, minute: 0 });
  });

  test.each([
    ["सुबह 7 बजे वाला alarm किस दिन का लगाया है तुमने?", ""],
    ["मंगलवार वाला alarm कितने बजे का लगाया है तुमने?", ""],
    ["4:40 वाला alarm किस दिन का लगाया है तुमने?", FRIDAY.answer],
    ["शुक्रवार वाला alarm कितने बजे का लगाया है तुमने?", FRIDAY.answer],
  ])("%s is about that alarm only", async (heard, answer) => {
    fake.heard = heard;
    fake.goesOn = 0.9;
    fake.replies = [appWish({ goal: "Read the alarm", setting: "alarms", answer_from_earlier: FRIDAY.answer }), step({ kind: "wait", action: "other" })];
    await session.handle(speak({ device, earlier: [FRIDAY] }));
    expect(all("say").map(({ say }) => say)).toEqual(answer ? [answer] : []);
    if (!answer) expect(acts()).toEqual(["open_setting"]);
  });

  test("an answer with a number that nobody said is not used", async () => {
    fake.heard = "किसको भेजा तुमने?";
    fake.goesOn = 0.9;
    fake.replies = [appWish({ goal: "Look", answer_from_earlier: "9:15 पर भेजा।" }), step({ target: 1 })];
    await session.handle(speak({ device, earlier: [FRIDAY] }));
    expect(all("say")).toEqual([]);
  });

  describe("after Send", () => {
    const SHARE = page(WHATSAPP, "WhatsApp", label("Ashutosh", 200), label("Send", 900));
    const LEAVING = page(WHATSAPP, "WhatsApp", label("Ashutosh", 200, { role: "text", tappable: false }));
    const nothing = step({ target: 0, say: "भेज रहा हूँ।" });

    beforeEach(async () => {
      fake.heard = "इस video को share करो WhatsApp पे आशुतोष के साथ।";
      fake.replies = [appWish({ goal: "Share the video", app_name: "WhatsApp" }), step({ target: 2, risky: true, confirm_say: "भेज दूँ?" })];
      await session.handle(speak({ device, screen: SHARE }));
      await session.handle(permit(true, SHARE));
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 2, risky: true });
    });

    test("a page that is just closing is looked at again, instead of saying that it does not work", async () => {
      fake.replies = [nothing, step({ kind: "done", action: "other", say: "वीडियो भेज दिया है।" })];
      const before = all("say").length;
      await session.handle(screenMsg(LEAVING, true));
      expect(sent.at(-1)).toEqual({ type: "wait", target: 0 }); // And no touch in the middle of the chat, as in a call.
      await session.handle(screenMsg(page(WHATSAPP, "WhatsApp", label("Video link, Delivered", 700))));
      expect(all("say").slice(before)).toMatchObject([{ say: "वीडियो भेज दिया है।", done: true }]);
    });

    test("but it says so if there is still nothing to press", async () => {
      fake.replies = Array.from({ length: 6 }, () => nothing);
      for (let i = 0; i < 3; i++) await session.handle(screenMsg(LEAVING, true));
      expect(sent.at(-1)).toMatchObject({ type: "say", say: "यह विकल्प अपने आप नहीं हो पा रहा। आप एक बार देखकर कर दीजिए।" });
    });
  });

  describe("a WhatsApp page that is still opening", () => {
    const LEAVING = page(WHATSAPP, "WhatsApp", label("Ashutosh", 200, { role: "text", tappable: false }));

    test("gets no touch in its middle, also after a step that needed no question", async () => {
      fake.heard = "WhatsApp में आशुतोष की chat खोलो";
      fake.replies = [appWish({ goal: "Open the chat", app_name: "WhatsApp" }), step({ target: 1 }), step({ target: 0, risky: false })];
      const CHATS = page(WHATSAPP, "WhatsApp", ...Array.from({ length: 9 }, (_, i) => label(`Chat ${i}`, 100 + i * 80)));
      await session.handle(speak({ device, screen: CHATS }));
      expect(acts()).toEqual(["tap 1"]);
      await session.handle(screenMsg(LEAVING, true));
      expect(acts()).toEqual(["tap 1"]);
      expect(sent.at(-1)).toEqual({ type: "wait", target: 0 });
    });

    test("but a call that hides its buttons again still does", async () => {
      const HIDDEN = page(WHATSAPP, "WhatsApp", label("Ashutosh", 60), label("You", 700));
      const SHOWN = page(WHATSAPP, "WhatsApp", label("You", 700), label("End call", 900), label("More", 100));
      fake.heard = "कैमरा shift करो";
      const middle = step({ target: 0, risky: false });
      fake.replies = [appWish({ goal: "Switch to the back camera." }), middle, step({ target: 3, risky: false }), middle];
      await session.handle(speak({ device, screen: HIDDEN }));
      await session.handle(screenMsg(SHOWN, true));
      await session.handle(screenMsg(page(WHATSAPP, "WhatsApp", label("12:40", 60), label("Your video", 700), label("Muted", 500)), true));
      expect(acts()).toEqual(["tap", "tap 3", "tap"]);
    });
  });

  test("does not swipe on at the end of a list, but asks the model once for another step", async () => {
    const END: Screen = { ...page(CLOCK, "Clock", alarm("5:10", false, 300)), canScrollDown: false, canScrollUp: true };
    const swipe = step({ action: "swipe", direction: "up", target: 0 });
    fake.heard = "देखो 6 बजे का अलार्म है क्या";
    const wish = appWish({ goal: "Look for the alarm", app_name: "Clock" });
    fake.replies = [wish, swipe, step({ kind: "done", action: "other", say: "6 बजे का अलार्म नहीं है।" })];
    await session.handle(speak({ device, screen: END }));
    expect(acts()).toEqual([]);
    expect(fake.asked.at(-1)).toContain("already at its end");
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true });

    // On a page that loads more at its end, the model may insist.
    fake.replies = [wish, swipe, swipe];
    await session.handle(speak({ device, screen: END }));
    expect(acts()).toEqual(["swipe"]);
  });

  describe("सारे alarms हटा दो", () => {
    /** The next alarm is always the first in the list that is on. */
    const list = (off: number) => page(CLOCK, "Clock", ...Array.from({ length: 5 }, (_, i) => alarm(`0${(off + i) % 10}:${10 + off + i}`, i > 0 || off === 0, 100 + i * 150)));
    const tapNext = (off: number) => step({ target: off ? 2 : 1 });

    const start = async () => {
      fake.heard = "सारे alarms जो अभी लगे हुए हैं वो सारे हटा दो।";
      fake.replies = [appWish({ goal: "Delete all currently set alarms in the Clock app.", setting: "alarms", alarm_change: true }), tapNext(0)];
      await session.handle(speak({ device, screen: list(0) }));
    };

    test("switches them off, and says that they are not deleted", async () => {
      await start();
      expect(fake.asked.at(-1)).toContain("Turn off all currently set alarms in the Clock app. Only switch alarms off, never delete one.");
      fake.replies = [tapNext(1), step({ kind: "done", action: "other", say: "सारे अलार्म हटा दिए। हो गया।" })];
      await session.handle(screenMsg(list(1), true));
      await session.handle(screenMsg(list(2), true));
      expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "2 अलार्म बंद कर दिए हैं, मिटाए नहीं।" });
    });

    test("does not say that they are deleted when they were off already", async () => {
      fake.heard = "सारे अलार्म हटा दो";
      fake.replies = [
        appWish({ goal: "Delete all alarms.", setting: "alarms", alarm_change: true }),
        step({ kind: "done", action: "other", say: "सारे अलार्म मिटा दिए हैं।" }),
      ];
      await session.handle(speak({ device, screen: page(CLOCK, "Clock", alarm("5:10", false, 300)) }));
      expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "अलार्म बंद हैं, मिटाए नहीं।" });
    });

    test("मिटा दो is a yes when Madad asks whether to delete, but not when it asks whether to send", async () => {
      const EDIT = page(CLOCK, "Clock", label("Delete", 700), label("Save", 900));
      fake.heard = "3:20 वाला alarm मिटा दो";
      fake.replies = [
        appWish({ goal: "Delete the 3:20 alarm.", setting: "alarms", alarm_change: true }),
        step({ target: 1, risky: true, confirm_say: "3:20 वाला अलार्म मिटा दूँ?" }),
      ];
      await session.handle(speak({ device, screen: EDIT }));
      expect(all("act")).toEqual([]);
      expect(sent.at(-1)).toMatchObject({ type: "say", say: "3:20 वाला अलार्म मिटा दूँ?", offer: { kind: "risky" } });
      fake.heard = "हाँ, मिटा दो";
      await session.handle(speak({ screen: EDIT }));
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap", target: 1, risky: true });

      expect(yesOrNo("मिटा दो")).toBeUndefined();
      expect(yesOrNo("नहीं, मत मिटाओ", "delete")).toBe(false);
      expect(yesOrNo("शाम वाला मिटा दो", "delete")).toBeUndefined();
    });

    test("मिटा दो still means to delete", async () => {
      fake.heard = "सारे अलार्म मिटा दो";
      fake.replies = [appWish({ goal: "Delete all alarms.", setting: "alarms", alarm_change: true }), step({ target: 1 })];
      await session.handle(speak({ device, screen: list(0) }));
      expect(fake.asked.at(-1)).not.toContain("never delete one");
    });

    test("asks once whether to go on after many steps, and goes on after a yes", async () => {
      await start();
      for (let off = 1; all("say").length === 0 && off < 40; off++) {
        fake.replies = [tapNext(off)];
        await session.handle(screenMsg(list(off), true));
      }
      expect(all("act")).toHaveLength(20);
      expect(sent.at(-1)).toMatchObject({ type: "say", say: "20 अलार्म बंद कर दिए हैं, अभी और बाकी हैं। आगे भी कर दूँ?", listen: true, done: false, offer: { kind: "task" } });

      // What changes on the screen meanwhile is no reason to say it again, and costs no question to the model.
      const asked = fake.asked.length;
      await session.handle(screenMsg(list(21)));
      expect(sent.at(-1)).toEqual({ type: "wait", target: 0 });
      expect(fake.asked).toHaveLength(asked);

      fake.replies = [tapNext(21)];
      await session.handle(permit(true, list(21)));
      expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap" });
    });

    describe("at that question", () => {
      const untilAsked = async () => {
        await start();
        for (let off = 1; all("say").length === 0 && off < 40; off++) {
          fake.replies = [tapNext(off)];
          await session.handle(screenMsg(list(off), true));
        }
        expect(sent.at(-1)).toMatchObject({ offer: { kind: "task" } });
      };

      // Without "allows" the phone refuses every step from here on.
      test.each(["हाँ, आगे करो", "आगे भी कर दो", "जारी रखो", "आगे बढ़ो", "बाकी भी कर दो", "go ahead"])("%s is a yes", async (heard) => {
        await untilAsked();
        fake.heard = heard;
        fake.replies = [tapNext(21)];
        await session.handle(speak({ screen: list(21) }));
        expect(all("heard").at(-1)).toMatchObject({ allows: true });
        expect(all("act")).toHaveLength(21);
      });

      test.each([true, false])("other words for the same wish go on too (is_new: %p)", async (is_new) => {
        await untilAsked();
        fake.heard = "जो बचे हैं उनको बंद करो";
        fake.replies = [appWish({ goal: "Turn off the remaining alarms", setting: "alarms", alarm_change: true, is_new }), tapNext(21)];
        await session.handle(speak({ screen: list(21) }));
        expect(all("heard").at(-1)).toMatchObject({ allows: true });
        expect(all("act")).toHaveLength(21);
      });

      test.each(["आगे मत करो", "रहने दो", "बस", "नहीं, जारी मत रखो"])("%s ends it", async (heard) => {
        await untilAsked();
        fake.heard = heard;
        await session.handle(speak({ screen: list(21) }));
        expect(all("heard").at(-1)!.allows).toBeUndefined();
        expect(sent.at(-1)).toMatchObject({ type: "say", done: true });
        expect(all("act")).toHaveLength(20);
      });

      test("the words for going on are no yes to anything else", () => {
        for (const words of ["आगे", "जारी रखो", "मिटा दो"]) expect([words, yesOrNo(words)]).toEqual([words, undefined]);
        expect(yesOrNo("मिटा दो", "go_on")).toBeUndefined();
      });
    });

    test("and ends after a no", async () => {
      await start();
      for (let off = 1; all("say").length === 0 && off < 40; off++) {
        fake.replies = [tapNext(off)];
        await session.handle(screenMsg(list(off), true));
      }
      await session.handle(permit(false, list(21)));
      expect(sent.at(-1)).toMatchObject({ type: "say", done: true });
      expect(all("act")).toHaveLength(20);
    });
  });

  test("रुको stops a task that is running", async () => {
    fake.heard = "Instagram में शुभम के मैसेज खोलो";
    fake.replies = [appWish({ goal: "Open messages", app_name: "Instagram", search_query: "Shubham" }), step({ target: 2 })];
    await session.handle(speak({ screen: IG_HOME }));
    expect(sent.at(-1)).toMatchObject({ type: "act" });
    fake.heard = "रुको रुको";
    await session.handle(speak({ screen: IG_INBOX }));
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "ठीक है, रुक गया।" });

    for (const words of ["रुको", "रुक जाओ", "रहने दो", "बस करो", "बस", "नहीं नहीं", "छोड़ दो", "stop"]) expect([words, wantsToStop(words)]).toEqual([words, true]);
    for (const words of ["बस बुक करो", "नहीं, लाल किला", "गाना रोको और दूसरा चलाओ", "हाँ कर दो", ""]) expect([words, wantsToStop(words)]).toEqual([words, false]);
  });

  describe("1080p Premium", () => {
    const QUALITY = page(YOUTUBE, "YouTube", label("1080p Premium", 200), label("1080p", 300), label("720p", 400));
    const wish = appWish({ goal: "Set the video quality to maximum", app_name: "YouTube" });

    test("is not pressed, and the best free one is", async () => {
      fake.heard = "इस video की quality maximum कर दो।";
      fake.replies = [wish, step({ target: 1 }), step({ target: 2 })];
      await session.handle(speak({ screen: QUALITY }));
      expect(acts()).toEqual(["tap 2"]);
    });

    test("nor when that word stands under the name", async () => {
      fake.heard = "इस video की quality maximum कर दो।";
      fake.replies = [wish, step({ target: 1 }), step({ target: 2 })];
      const SPLIT = page(YOUTUBE, "YouTube", label("1080p", 200, { more: "Premium • Enhanced bitrate" }), label("1080p", 300));
      await session.handle(speak({ screen: SPLIT }));
      expect(acts()).toEqual(["tap 2"]);

      // The name of a channel under a video is something else.
      fake.replies = [wish, step({ target: 1 })];
      await session.handle(speak({ screen: page(YOUTUBE, "YouTube", label("Tea recipe", 200, { more: "Premium Kitchen • 2M views" })) }));
      expect(acts()).toEqual(["tap 2", "tap 1"]);
    });

    test("nor when the model insists", async () => {
      fake.heard = "इस video की quality maximum कर दो।";
      fake.replies = [wish, step({ target: 1 }), step({ target: 1 })];
      await session.handle(speak({ screen: QUALITY }));
      expect(acts()).toEqual([]);
      expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "यहाँ पैसे वाला विकल्प आ रहा है, इसलिए मैंने उसे नहीं दबाया।" });
    });

    test("but it is if they ask for it", async () => {
      fake.heard = "quality 1080p premium कर दो";
      fake.replies = [wish, step({ target: 1 })];
      await session.handle(speak({ screen: QUALITY }));
      expect(acts()).toEqual(["tap 1"]);
    });

    test("and a video with that word in its long title is no offer", async () => {
      fake.heard = "यह वाला चला दो";
      fake.replies = [wish, step({ target: 1 })];
      await session.handle(speak({ screen: page(YOUTUBE, "YouTube", label("Is YouTube Premium worth it in India? My honest review", 200)) }));
      expect(acts()).toEqual(["tap 1"]);
    });
  });
});

describe("a box that the phone cannot write in", () => {
  const BLINKIT = "com.grofers.customerapp";
  const SEARCH = page(BLINKIT, "Blinkit", label("Search for atta, dal, coke and more", 40), label("moisturizer", 200));
  const failed = (screen: Screen): ClientMessage => ({ ...screenMsg(screen, false), problem: "no box has the keyboard" }) as ClientMessage;
  const writes = (target = 1) => step({ action: "type", target, write: "headphones", submit: true, say: "", risky: false });

  const start = async (...replies: object[]) => {
    fake.heard = "इसपे headphone ढूंढो।";
    fake.replies = [appWish({ goal: "Search for headphones on Blinkit", app_name: "Blinkit", search_query: "headphones" }), ...replies];
    await session.handle(speak({ screen: SEARCH }));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "type", target: 1, text: "headphones" });
  };

  test("asks them to write it after the second failure, and shows where", async () => {
    await start(writes(), writes());
    await session.handle(failed(SEARCH));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "type" });
    await session.handle(failed(SEARCH));
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 1 });
    expect(all("say").at(-1)!.say).toContain("headphones");
    expect(all("say").at(-1)!.done).toBeFalsy();
  });

  test("goes on by itself once they wrote it", async () => {
    await start(writes(), writes(), step({ kind: "done", action: "other", target: 0, say: "हेडफ़ोन मिल गए। हो गया।" }));
    await session.handle(failed(SEARCH));
    await session.handle(failed(SEARCH));
    await session.handle(screenMsg(page(BLINKIT, "Blinkit", label("headphones", 40), label("boAt headphones", 300))));
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true });
  });

  test("goes on if the box is gone after the second failure", async () => {
    await start(writes(), writes(), step({ action: "tap", target: 1, say: "", risky: false }));
    await session.handle(failed(SEARCH));
    await session.handle(failed(page(BLINKIT, "Blinkit", label("Earbuds & Headsets", 300))));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "tap" });
  });
});

describe("a photo in the gallery", () => {
  // As on a real phone: the app has more words on its buttons than an empty page, and tells nothing about the photo.
  const GALLERY = page(
    "com.nothing.gallery", "Gallery",
    label("Navigate up", 40), label("29 December 2026", 40, { more: "12:22 pm" }), label("More options", 40),
    label("Photo taken on 29 December 2026", 300, { role: "image" }),
    label("Share", 920), label("Edit", 920), label("Favourite", 920), label("Delete", 920),
  );
  const picks = (more: Partial<Screen>): ClientMessage => ({ type: "pick", target: 0, mode: "page", screen: { ...GALLERY, screenshot: "ZmFrZQ==", ...more } });
  const ask = async () => {
    fake.heard = "इस photo में क्या लिखा हुआ है वो पढ़ के बताओ।";
    fake.replies = [appWish({ goal: "Read the text in the open photo", app_name: "", is_reading_screen_text: true })];
    await session.handle(speak({ screen: { ...GALLERY, screenshot: "ZmFrZQ==" } }));
    // In the small picture that comes with the words, nobody can read small print.
    expect(sent.at(-1)).toMatchObject({ type: "need_picture" });
  };

  test("is read in a sharp picture, as carefully as a paper", async () => {
    await ask();
    fake.replies = ["यह बिजली का बिल है।", { problem: "none", is_right: true }];
    await session.handle(picks({ isSharp: true }));
    expect(sent.at(-1)).toMatchObject({ type: "say", say: "यह बिजली का बिल है।" });
  });

  test("is asked for again if the screen changed in the meantime", async () => {
    await ask();
    await session.handle({ type: "screen", why: "changed", screen: GALLERY });
    expect(sent.at(-1)).toMatchObject({ type: "need_picture" });
    expect(fake.asked).toHaveLength(1);
  });

  test("is read when they call it a paper or a message, and the camera stays closed", async () => {
    for (const wish of [{ is_about_paper: true }, { is_asking_message_meaning: true }]) {
      fake.heard = "यह बिल पढ़ दो";
      fake.replies = [appWish({ goal: "Read the bill", ...wish })];
      session = new Session((message) => sent.push(message));
      await session.handle(speak({ screen: GALLERY }));
      expect(sent.at(-1)).toMatchObject({ type: "need_picture" });
    }
    fake.heard = "फ़ोटो खींच कर यह कागज़ पढ़ दो";
    fake.replies = [appWish({ goal: "Read the paper", is_about_paper: true })];
    session = new Session((message) => sent.push(message));
    await session.handle(speak({ screen: GALLERY }));
    expect(sent.at(-1)).toMatchObject({ type: "photo" });
  });

  test("is told without the names of the buttons and the date of the photo", () => {
    expect(withoutButtons("13:45 84%\n29 December 2026\n12:22 pm\nBill 1,240.00\nPay by 10 January 2027\nShare\nEdit", GALLERY)).toBe("Bill 1,240.00\nPay by 10 January 2027");
  });

  test("a caption under a photo is still read as text", () => {
    expect(isInPicture(IG_HOME, "इस photo के नीचे क्या लिखा है")).toBe(false);
    expect(isInPicture(IG_HOME, "इस फ़ोटो में क्या लिखा है")).toBe(true);
  });

  test("is not guessed when it cannot be read, also not with an older app that sends no sharp picture", async () => {
    await ask();
    fake.page = { printed: [{ text: "Read a page" }], mixed: [{ text: "कुछ और" }] };
    await session.handle(picks({}));
    expect(sent.filter(({ type }) => type === "need_picture")).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true });
    expect(all("say").at(-1)!.say).toContain("ठीक से नहीं पढ़े जा रहे");
  });
});

describe("a fraud in the chat that they want to answer", () => {
  const SCAM = "Papa mera phone kho gaya hai, ye mera naya number hai. Jaldi 10,000 rupaye bhej do.";
  const chat = (...messages: string[]) => page(
    WHATSAPP, "WhatsApp",
    label("Back", 40), label("+91 90000 00000", 40),
    ...messages.map((text, i) => label(text, 300 + i * 100, { role: "text", tappable: false })),
    label("Message", 920, { role: "input" }), label("Voice message", 920),
  );
  const box = (screen: Screen) => screen.labels.findIndex(({ role }) => role === "input") + 1;
  const wish = appWish({ goal: "Ask which UPI to send money to", app_name: "WhatsApp", is_about_person: true, message_text: "मैं पैसे किस UPI पर भेजूँ?" });

  test("is told at once, although they did not ask whether it is true, and nothing is written", async () => {
    fake.heard = "ये जो message आया है, उससे पूछो कि मैं कौन से UPI पे भेजू पैसे।";
    fake.prism = { scam: 0.92, trick: "relative" };
    fake.replies = [wish];
    await session.handle(speak({ screen: chat(SCAM) }));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, callHome: true });
    const { say } = all("say").at(-1)!;
    expect(say).toContain("रुकिए! यह मैसेज धोखा लगता है।");
    expect(say).toContain("पुराने नंबर पर फ़ोन");
  });

  test("is told when they only ask whether to send it", async () => {
    fake.heard = "ये जो message आया है, उसे मैं भेज दूँ?";
    fake.prism = { scam: 0.92, trick: "relative" };
    fake.replies = [appWish({ goal: "Check the message", is_asking_message_meaning: true })];
    await session.handle(speak({ screen: chat(SCAM) }));
    expect(all("say").at(-1)!.say).toContain("रुकिए!");
  });

  test("is found in a chat that Madad opened itself", async () => {
    fake.heard = "WhatsApp में जो message आया है, उसको जवाब दो कि ठीक है भेजता हूँ";
    fake.prism = { scam: 0.92, trick: "relative" };
    fake.replies = [wish, step({ action: "type", target: box(chat(SCAM)), write: "ठीक है, भेजता हूँ", say: "लिख रहा हूँ।" })];
    await session.handle(speak({ screen: HOME }));
    expect(fake.checked).toEqual([]);
    await session.handle(screenMsg(chat(SCAM), true));
    expect(all("act").filter(({ action }) => action === "type")).toEqual([]);
    expect(all("say").at(-1)!.say).toContain("रुकिए!");
  });

  test("does not get in the way of other chats, and each message is checked once", async () => {
    fake.heard = "उससे पूछो कि पैसे कहाँ भेजूँ";
    const screen = chat("कल किराया देना है, याद रखना");
    fake.replies = [wish, step({ action: "type", target: box(screen), write: "मैं पैसे किस UPI पर भेजूँ?", say: "लिख रहा हूँ।" })];
    await session.handle(speak({ screen }));
    expect(all("act").at(-1)).toMatchObject({ action: "type", text: "मैं पैसे किस UPI पर भेजूँ?" });
    expect(fake.checked).toHaveLength(1);
  });

  test("knows the wishes to act from the questions about a message", () => {
    for (const said of ["उससे पूछो कि मैं कौन से UPI पे भेजू पैसे।", "उसे मैं भेज दूँ?", "इसको reply करो", "उसको मेरा नंबर दे दो"]) expect(actsOnMessage(said, false)).toBe(true);
    for (const said of ["जो photo भेजी है वो खोलो", "ये message सही है या गलत?", "ऊपर scroll करो"]) expect(actsOnMessage(said, false)).toBe(false);
    expect(actsOnMessage("इसमें पैसे कटे हैं, सच है?", true)).toBe(false);
  });

  test("looks at the newest messages, and not at the name or the box", () => {
    expect(newestMessages(chat("एक बहुत पुराना मैसेज है", "दूसरा पुराना मैसेज है", "Today", "तीसरा पुराना मैसेज है", SCAM)))
      .toEqual([SCAM, "तीसरा पुराना मैसेज है", "दूसरा पुराना मैसेज है"]);
  });

  test("the message is only what the other person should read", () => {
    const said = "ये जो message आया है उससे पूछो कि मैं कौन से UPI पे भेजू पैसे।";
    expect(onlyTheMessage(said, said)).toBe("मैं कौन से UPI पे भेजू पैसे।");
    expect(onlyTheMessage("All the best", "उसे लिखो कि All the best")).toBe("All the best");
    expect(onlyTheMessage("आप बहुत अच्छा काम कर रहे हो।", "आप बहुत अच्छा काम कर रहे हो।")).toBe("आप बहुत अच्छा काम कर रहे हो।");
  });
});
