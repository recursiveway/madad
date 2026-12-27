import { beforeEach, describe, expect, test } from "bun:test";
import { opensMessagesDirectly } from "./errand.ts";
import { fake, request, resetFake, step } from "./fake-sarvam.ts";
import type { ClientMessage, DeviceContext, Earlier, Label, Screen, ServerMessage } from "./protocol.ts";
import { Session } from "./session.ts";
import { asksAboutMessage } from "./sms.ts";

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
