import { beforeEach, describe, expect, test } from "bun:test";
import { opensMessagesDirectly } from "./errand.ts";
import { fake, request, resetFake, step } from "./fake-sarvam.ts";
import type { ClientMessage, DeviceContext, Earlier, Label, Screen, ServerMessage } from "./protocol.ts";
import { cleanMixedSearchQuery, isPureOpenAppRequest, matchPlainOpenAppUtterance } from "./request.ts";
import { isAppLockerScreen, isFillerNoise, Session } from "./session.ts";
import { asksAboutMessage, extractPageText, isBrowserOrNewsApp } from "./sms.ts";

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
    // Must ask permission first, and NEVER open Messages or ask "WhatsApp में या मैसेज में?".
    expect(all("act")).toEqual([]);
    expect(all("understood")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      say: "मैं Instagram में शुभम के मैसेज खोल दूँ?",
      listen: true,
      offer: { yes: "हाँ, कर दो", kind: "task" },
    });

    // User approves -> autonomously taps Messages icon -> taps Shubham -> done.
    await session.handle(permit(true, IG_HOME));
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
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      say: "मैं Instagram खोलकर शुभम के मैसेज खोल दूँ?",
      offer: { kind: "task" },
    });

    // User says "हाँ" by voice!
    fake.heard = "हाँ";
    await session.handle(speak({ screen: SMS_LIST }));
    expect(all("heard").at(-1)).toMatchObject({ allows: true });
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
  test("asks first, then triggers play_media on Spotify", async () => {
    fake.heard = "Spotify पे Kesariya गाना चलाओ";
    fake.replies = [
      appWish({
        goal: "Play Kesariya on Spotify", app_name: "Spotify", search_query: "Kesariya", play_media: true,
        say: "Spotify पर Kesariya चलाते हैं।", confirm_say: "मैं Spotify पर Kesariya चला दूँ?",
      }),
      step({ kind: "done", action: "other", target: 0, say: "Kesariya चल रहा है। हो गया।" }),
    ];

    await session.handle(speak());
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", say: "मैं Spotify पर Kesariya चला दूँ?", offer: { kind: "task" } });

    await session.handle(permit(true, HOME));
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
    await session.handle(permit(true, HOME));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "play_media", app: YT_MUSIC, text: "Arijit Singh" });
  });
});

describe("Ask-first and risky-action confirmation gates", () => {
  test("declining task confirmation (button or voice) performs zero actions", async () => {
    fake.heard = "Spotify खोलो";
    fake.replies = [appWish({ goal: "Open Spotify", app_name: "Spotify", confirm_say: "मैं Spotify खोल दूँ?" })];
    await session.handle(speak());
    await session.handle(permit(false, HOME));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: "ठीक है, रहने देते हैं।" });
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
    await session.handle(permit(true, HOME));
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
    await session.handle(permit(true, WA_CHAT));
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
    await session.handle(permit(true, IG_HOME));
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
    await session.handle(permit(true, LINK_CHAT));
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
    await session.handle(permit(true, IG_INBOX));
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
    await session.handle(permit(true, BEFORE));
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
    await session.handle(permit(true, BEFORE));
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
    await session.handle(permit(true, BEFORE));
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
    await session.handle(permit(true, RAPIDO_RIDE));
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
    await session.handle(permit(true, UNNAMED_SEND));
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
    await session.handle(permit(true, WA_CHAT));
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
    await session.handle(permit(true, IG_CHAT));
    expect(all("act")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true, say: expect.stringContaining("मैसेज खुल गए हैं") });

    // Non-chat screen: reversing swipe direction stops the loop.
    resetFake();
    sent = [];
    session = new Session((m) => sent.push(m));
    fake.heard = "Instagram पर पोस्ट देखो";
    fake.replies = [
      appWish({ goal: "Browse posts on Instagram", app_name: "Instagram", confirm_say: "खोल दूँ?" }),
      step({ action: "swipe", target: 0, direction: "up", say: "नीचे स्क्रॉल कर रहा हूँ।" }),
      step({ action: "swipe", target: 0, direction: "down", say: "ऊपर स्क्रॉल कर रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: IG_HOME }));
    await session.handle(permit(true, IG_HOME));
    expect(all("act")).toHaveLength(1);
    await session.handle(screenMsg(IG_HOME, true));
    expect(all("act")).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ type: "say", done: true });
  });

  test("does not re-ask task permission after the user answers Madad's own clarifying question", async () => {
    fake.heard = "Instagram पे शुभम के मैसेज खोलो";
    fake.replies = [
      appWish({ goal: "Open Shubham's messages on Instagram", app_name: "Instagram", confirm_say: "खोल दूँ?" }),
      step({ kind: "ask", action: "other", target: 0, say: "कई शुभम मिले हैं, कौन सा शुभम है?" }),
      appWish({ goal: "Open Shubham Amrelia's messages on Instagram", app_name: "Instagram", search_query: "Shubham Amrelia", confirm_say: "पहला शुभम खोल दूँ?" }),
      step({ action: "tap", target: 2, say: "पहला शुभम खोल रहा हूँ।" }),
    ];
    await session.handle(speak({ screen: IG_INBOX }));
    await session.handle(permit(true, IG_INBOX));
    expect(sent.at(-1)).toMatchObject({ type: "say", listen: true, say: "कई शुभम मिले हैं, कौन सा शुभम है?" });

    // User answers clarification -> immediately taps Shubham without asking task permission a 2nd time!
    fake.heard = "पहला वाला शुभम अमरेलिया";
    await session.handle(speak({ screen: IG_INBOX }));
    expect(all("say").filter(({ offer }) => offer?.kind === "task")).toHaveLength(1);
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
    // Must ask autonomous task permission instead of dropping into guide-only mode!
    expect(sent.at(-1)).toMatchObject({ type: "say", offer: { kind: "task" } });

    await session.handle(permit(true, PROFILE));
    // Intermediate tap executes autonomously without blocking on TTS synthesis (audio: "").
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
    expect(sent.at(-1)).toMatchObject({ type: "say", offer: { kind: "task" } });

    await session.handle(permit(true, SENT_CHAT));
    // Must execute hold #2, NOT hijack into explain_message / fraud check!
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
  test("pure 'open <App>' skips both understand() and post-open vision LLM calls, asks cleanly, and sets needsScreen=false / openOnly=true", async () => {
    fake.heard = "Instagram खोलो।";
    fake.replies = []; // Zero LLM calls needed!

    await session.handle(speak({ screen: HOME }));
    expect(fake.asked).toHaveLength(0);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      say: "मैं Instagram खोल दूँ?",
      offer: { kind: "task", needsScreen: false },
    });

    await session.handle(permit(true, HOME));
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
    await session.handle(permit(true, HOME));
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
    await session.handle(permit(true, HOME));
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
    await session.handle(permit(true, IG_CHAT));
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
    await session.handle(permit(true, IG_INBOX));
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
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      say: "मैं Instagram खोल दूँ?",
      offer: { kind: "task", needsScreen: false },
    });

    await session.handle(permit(true, HOME));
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
    await session.handle(permit(true, HOME));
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
    await session.handle(permit(true, HOME));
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

  test("unsaved-contact WhatsApp call opens WhatsApp directly after task permission", async () => {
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
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      say: "मैं WhatsApp पर स्वरूप को कॉल करूँ?",
      offer: { kind: "task", needsScreen: false },
    });

    await session.handle(permit(true, HOME));
    expect(sent.at(-1)).toMatchObject({ type: "act", action: "open_app", app: WHATSAPP });
  });

  test("fallback confirmSay uses searchQuery instead of vague 'यह कर दूँ?'", async () => {
    fake.heard = "YouTube पे Sarvam AI search करो।";
    fake.replies = [
      appWish({
        goal: "Search Sarvam AI on YouTube",
        app_name: "YouTube",
        search_query: "Sarvam AI",
        play_media: false,
        confirm_say: "",
      }),
    ];

    await session.handle(speak({ screen: HOME }));
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      say: "मैं YouTube पर Sarvam AI खोज दूँ?",
      offer: { kind: "task", needsScreen: false },
    });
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

  test("scanned image-only e-paper triggers need_picture and reads directly from screenshot via vision model", async () => {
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

    // Phone captures screenshot and sends pick(0, "page") -> server reads via vision model!
    fake.replies = ["मुख्य खबर में बताया गया है कि मानसून इस साल समय से पहले पहुँच गया है।"];
    await session.handle({ type: "pick", target: 0, mode: "page", screen: { ...EPAPER, screenshot: "ZmFrZQ==" } });
    expect(fake.asked.at(-1)).toContain("data:image/jpeg;base64,ZmFrZQ==");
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
    // Must NOT hijack into reading BBC Chrome! Must ask permission to open Instagram first.
    expect(fake.asked).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      say: "मैं Instagram पर The Tatva India खोलकर पढ़ दूँ?",
      offer: { kind: "task", needsScreen: false },
    });

    // User approves -> opens Instagram directly!
    await session.handle(permit(true, BBC_CHROME));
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
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      say: "मैं BBC पर Trump का article ढूंढूँ?",
      offer: { kind: "task", needsScreen: false },
    });

    await session.handle(permit(true, HOME));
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
    await session.handle(permit(true, RAPIDO_CHECKOUT));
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
    await session.handle(permit(true, STALE_RAPIDO));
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
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      say: "मैं Chrome पर Trump US newspaper article खोज दूँ?",
      offer: { kind: "task", needsScreen: false },
    });

    await session.handle(permit(true, IG_HOME));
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
    ];
    await session.handle(speak({ screen: IG_HOME, device: WITH_CHROME }));
    expect(sent.at(-1)).toMatchObject({
      type: "say",
      say: "मैं Instagram पर Trump article खोज दूँ?",
      offer: { kind: "task", needsScreen: true },
    });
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
});
