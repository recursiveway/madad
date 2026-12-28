import { beforeEach, describe, expect, test } from "bun:test";
import { yesOrNo } from "./errand.ts";
import { fake, request, resetFake, step } from "./fake-sarvam.ts";
import type { ClientMessage, DeviceContext, DeviceState, Label, Screen, ServerMessage } from "./protocol.ts";
import { firstNameOf } from "./request.ts";
import { chosenOf, isFillerNoise, isPermissionQuestion, Session } from "./session.ts";
import { hasRiskyMore, sliderMeant } from "./steps.ts";

// What went wrong in the tests on a Samsung on 2026-12-28. All names and numbers here are made up.

type Speak = Extract<ClientMessage, { type: "speak" }>;

const DIALER = "com.samsung.android.dialer";
const INSTAGRAM = "com.instagram.android";
const WHATSAPP = "com.whatsapp";
const SETTINGS = "com.android.settings";
const CHROME = "com.android.chrome";
const HOME_APP = "com.sec.android.app.launcher";

const DEVICE: DeviceContext = {
  info: { manufacturer: "samsung", brand: "samsung", model: "SM-A000", sdkInt: 37, androidVersion: "17", locale: "en-IN", osSkin: "oneui" },
  availableSettings: ["settings", "display", "accessibility"],
  installedApps: [
    { app: DIALER, name: "Phone" }, { app: INSTAGRAM, name: "Instagram" }, { app: WHATSAPP, name: "WhatsApp" }, { app: CHROME, name: "Chrome" },
  ],
};
const label = (text: string, top: number, more: Partial<Label> = {}): Label => ({ text, role: "button", box: [0, top, 1000, top + 50], tappable: true, ...more });
const page = (app: string, appName: string, ...labels: Label[]): Screen => ({ app, appName, title: appName, labels });

const HOME = page(HOME_APP, "One UI Home", label("Phone", 900), label("Instagram", 800));
const KEYPAD = page(DIALER, "Phone", label("T.R. new no.", 100, { role: "text", tappable: false }), label("+91 98000 00010", 200, { role: "text", tappable: false }), label("Call", 850));

let sent: ServerMessage[];
let session: Session;
beforeEach(() => {
  resetFake();
  sent = [];
  session = new Session((message) => sent.push(message));
});

const speak = (more: Partial<Speak> = {}): ClientMessage => ({
  type: "speak", audio: "", names: ["Ashu"], openable: ["Ashu"], device: DEVICE, autonomous: true, findsContacts: true, screen: HOME, ...more,
});
const found = (names: string[], more: object = {}): ClientMessage => ({ type: "contacts", found: names, sure: true, screen: HOME, ...more });
const screenMsg = (screen: Screen, acted?: boolean): ClientMessage => ({ type: "screen", why: "changed", screen, ...(acted !== undefined && { acted }) });
const wish = (changes: object = {}) =>
  request({ call: "none", who: "", is_about_person: false, setting: "none", search_query: "", play_media: false, needs_other_app: false, confirm_say: "", ...changes });
const callTo = (who: string, search_query: string, hindi_search_query = "") =>
  wish({ goal: `Call ${search_query}`, call: "voice", who, is_about_person: true, search_query, hindi_search_query });
const last = () => sent.at(-1)!;
const says = () => sent.flatMap((m) => (m.type === "say" ? [m.say] : []));
const pressCall = (changes: object = {}) =>
  step({ target: 3, starts_call: true, call_reaches: ["T.R. new no."], reaches_right: true, risky: true, confirm_say: "T.R. new no. को कॉल लगा दूँ?", ...changes });

describe("a call to somebody in the phone's contacts", () => {
  test("asks the phone, fills in the number, and asks once before the call", async () => {
    fake.heard = "T R मिश्रा new number phone लगाइए।";
    fake.replies = [callTo("T.R. मिश्रा", "T.R. Mishra", "T.R. मिश्रा"), pressCall({ confirm_say: "T.R. मिश्रा के नंबर पर कॉल लगा दूँ?" })];
    await session.handle(speak());
    expect(last()).toMatchObject({ type: "find_contact", names: ["T.R. Mishra", "T.R. मिश्रा"], said: fake.heard });
    expect(sent.some((m) => m.type === "act")).toBe(false); // It does not go through the Phone app any more.

    await session.handle(found(["T.R. new no."]));
    expect(last()).toMatchObject({ type: "act", action: "dial", app: "T.R. new no." });

    await session.handle(screenMsg(KEYPAD, true));
    expect(fake.asked.at(-1)).toContain("Call T.R. new no.");
    expect(last()).toMatchObject({ type: "say", say: "T.R. new no. को कॉल लगा दूँ?", listen: true, offer: { kind: "risky" } });

    fake.heard = "On लगा दो।"; // This is how "हाँ, लगा दो" was written down.
    await session.handle(speak({ screen: KEYPAD }));
    expect(last()).toMatchObject({ type: "act", action: "tap", target: 3, risky: true });
  });

  test("names the contact only while the Phone app surely shows their number", async () => {
    fake.heard = "T.R. को phone लगाओ";
    fake.replies = [callTo("T.R.", "T.R."), pressCall({ confirm_say: "इस नंबर पर कॉल लगा दूँ?" })];
    await session.handle(speak());
    await session.handle(found(["T.R. new no."]));
    await session.handle(screenMsg(page(DIALER, "Phone", ...KEYPAD.labels.slice(0, 1), label("+91 98000 00077", 200, { role: "text", tappable: false }), label("Call", 850)), false)); // It failed to open.
    expect(says().at(-1)).not.toContain("T.R. new no. को");
  });

  test("lets them choose, by voice or with a button", async () => {
    const two = ["T.R. office", "T.R. new no."];
    fake.heard = "T.R. को call करो";
    fake.replies = [callTo("T.R.", "T.R.")];
    await session.handle(speak());
    await session.handle(found(two));
    expect(last()).toMatchObject({ type: "say", say: "T.R. office या T.R. new no., इनमें से कौन?", listen: true, choices: two });
    fake.heard = "दूसरा वाला";
    await session.handle(speak());
    expect(last()).toMatchObject({ type: "act", action: "dial", app: "T.R. new no." });

    session = new Session((message) => sent.push(message));
    fake.heard = "T.R. को call करो";
    fake.replies = [callTo("T.R.", "T.R.")];
    await session.handle(speak());
    await session.handle(found(two));
    await session.handle(found(["T.R. office"])); // The button.
    expect(last()).toMatchObject({ type: "act", action: "dial", app: "T.R. office" });
  });

  test("looks again with what they add, and never just calls a name that only sounds alike", async () => {
    fake.heard = "लीना मिश्रा को call लगाओ";
    fake.replies = [callTo("लीना मिश्रा", "Leena Mishra", "लीना मिश्रा")];
    await session.handle(speak());
    await session.handle(found(["Leela Airtel"], { sure: false }));
    expect(last()).toMatchObject({ type: "say", say: "“लीना मिश्रा” नाम नहीं मिला। क्या आप Leela Airtel कह रहे हैं?", listen: true, choices: ["Leela Airtel"] });

    fake.heard = "नहीं, मोहन ऑफिस को";
    fake.replies = [callTo("मोहन ऑफिस", "Mohan Office")];
    await session.handle(speak());
    expect(last()).toMatchObject({ type: "find_contact", names: ["Mohan Office", "मोहन ऑफिस"] });
    await session.handle(found([]));
    expect(last()).toMatchObject({ type: "say", say: "फ़ोन में “मोहन ऑफिस” नाम नहीं मिला। यह किस नाम से सेव है?", listen: true, done: false });

    // The model can take the bare name for no new request.
    fake.heard = "मोहन जियो";
    fake.replies = [wish({ only_going_on: true, goal: "" })];
    await session.handle(speak());
    expect(last()).toMatchObject({ type: "find_contact", names: ["मोहन जियो"] });
  });

  test("a yes to the only similar name opens it, and रहने दो stops", async () => {
    for (const [answer, expected] of [["हाँ", { type: "act", action: "dial", app: "Leela Airtel" }], ["नहीं रहने दो", { type: "say", done: true }]] as const) {
      session = new Session((message) => sent.push(message));
      fake.heard = "लीना को call लगाओ";
      fake.replies = [callTo("लीना", "Leena")];
      await session.handle(speak());
      await session.handle(found(["Leela Airtel"], { sure: false }));
      fake.heard = answer;
      await session.handle(speak());
      expect(last()).toMatchObject(expected);
    }
  });

  test("with many of one name it reads out three and asks for the whole name", async () => {
    fake.heard = "मोहन को call करो";
    fake.replies = [callTo("मोहन", "Mohan")];
    await session.handle(speak());
    await session.handle(found(["Mohan A", "Mohan B", "Mohan C"], { more: true }));
    expect(says().at(-1)).toBe("इस नाम के कई लोग हैं, जैसे Mohan A, Mohan B या Mohan C। इनमें से कौन? या पूरा नाम बोलिए।");
  });

  test("an app without the permission gets the old way, with a shorter search", async () => {
    fake.heard = "T.R. मिश्रा को phone लगाओ";
    fake.replies = [callTo("T.R. मिश्रा", "T.R. Mishra", "T.R. मिश्रा"), step({ action: "type", target: 1, write: "T.R. मिश्रा", submit: true })];
    await session.handle(speak({ findsContacts: undefined }));
    expect(last()).toMatchObject({ type: "act", action: "open_app", app: DIALER });
    await session.handle(screenMsg(page(DIALER, "Phone", label("Search", 100, { role: "input" })), true));
    expect(last()).toMatchObject({ type: "act", action: "type", text: "T.R." });
    expect(sent.some((m) => m.type === "find_contact")).toBe(false);
  });

  test("the saved family still comes first, and guide-only mode stays as it was", async () => {
    fake.heard = "आशु को call करो";
    fake.replies = [callTo("आशु", "Ashu")];
    await session.handle(speak());
    expect(last()).toMatchObject({ type: "act", action: "dial", app: "Ashu" });

    session = new Session((message) => sent.push(message));
    fake.replies = [callTo("तारा", "Tara")];
    await session.handle(speak({ autonomous: undefined }));
    expect(last()).toMatchObject({ type: "understood", openApp: DIALER });
  });
});

describe("listening for the names in the contacts", () => {
  const begin = async (more: Partial<Speak> = {}) => {
    fake.heard = "अक्षर मिश्रा को phone लगाओ।"; // A name can be misheard as quite another word.
    fake.replies = [callTo("अक्षर मिश्रा", "Akshar Mishra", "अक्षर मिश्रा")];
    await session.handle(speak({ audio: "QUJD", ...more }));
  };
  const EVERYBODY = ["T.R. new no.", "Tara", "Mohan Office"];

  test("the few or starred ones come before the words about the phone, and after the family", async () => {
    await begin({ contactNames: ["T.R. new no.", "Amma 🙏", "ashu"] });
    expect(fake.listenedFor[0]!.slice(0, 5)).toEqual(["WhatsApp", "Ashu", "T.R. new no.", "Amma", "Settings"]); // Each only once.
    expect(fake.listenedFor[0]!.length).toBeLessThanOrEqual(50);
    expect(last()).toMatchObject({ type: "find_contact", wantsNames: true });
  });

  test("they never push out the words about the phone", async () => {
    await begin({ contactNames: Array.from({ length: 60 }, (_, i) => `Name ${i}`) });
    expect(fake.listenedFor[0]!.length).toBe(50);
    expect(fake.listenedFor[0]).toContain("Name 0");
    for (const word of ["Settings", "अक्षर", "टाइमर"]) expect(fake.listenedFor[0]).toContain(word);
  });

  test("a name that Sarvam refuses does not leave Madad deaf", async () => {
    fake.hearsFor = (words) => (words.includes("Tara") ? 400 : undefined);
    await begin({ contactNames: ["Tara"] });
    expect(fake.listenedFor.length).toBe(2);
    expect(fake.listenedFor[1]).not.toContain("Tara");
    expect(sent.some((m) => m.type === "heard")).toBe(true);
    expect(last()).toMatchObject({ type: "find_contact" });
  });

  test("if nobody is found, it listens to the same words again for all of them", async () => {
    await begin();
    fake.hearsFor = (words) => (words.includes("T.R. new no.") ? "T.R. Mishra को phone लगाओ।" : undefined);
    await session.handle(found([], { sure: false, names: EVERYBODY }));
    expect(fake.listenedFor.at(-1)).toEqual(EVERYBODY); // Only the names, so that there is room for them.
    expect(last()).toMatchObject({ type: "find_contact", names: ["T R"], said: "T.R. Mishra को phone लगाओ।" });
    expect(last()).not.toHaveProperty("wantsNames");

    // It is not what was heard first, so they are asked, and nobody is dialed yet.
    await session.handle(found(["T.R. new no."]));
    expect(last()).toMatchObject({ type: "say", say: "“अक्षर मिश्रा” नाम नहीं मिला। क्या आप T.R. new no. कह रहे हैं?", choices: ["T.R. new no."] });
    await session.handle(found(["T.R. new no."])); // The button.
    expect(last()).toMatchObject({ type: "act", action: "dial", app: "T.R. new no." });
  });

  test("a name that sounded alike and is heard then needs no extra question", async () => {
    fake.heard = "मीरू मिश्रा को call लगाओ।";
    fake.replies = [callTo("मीरू मिश्रा", "Miru Mishra", "मीरू मिश्रा")];
    await session.handle(speak({ audio: "QUJD" }));
    fake.hearsFor = () => "Neeru Mishra को call लगाओ।";
    await session.handle(found(["Neeru Jio", "Meeru"], { sure: false, names: ["Neeru Jio", "Meeru", "Tara"] }));
    expect(last()).toMatchObject({ type: "find_contact", names: ["Neeru"] });
    await session.handle(found(["Neeru Jio"]));
    expect(last()).toMatchObject({ type: "act", action: "dial", app: "Neeru Jio" });
  });

  test("many names go in parts of 50, and a part that fails does no harm", async () => {
    await begin();
    fake.hearsFor = (words) => (words.includes("Name 60") ? 400 : words.includes("Name 110") ? "Name मिश्रा को phone लगाओ।" : undefined);
    await session.handle(found([], { sure: false, names: Array.from({ length: 400 }, (_, i) => `Name ${i}`) }));
    expect(fake.listenedFor.slice(1).map((words) => words.length)).toEqual([50, 50, 50, 50, 50, 50]); // 300 at most.
    expect(last()).toMatchObject({ type: "find_contact", names: ["Name"] });
  });

  test("it listens again only once, and then asks for the name", async () => {
    await begin();
    await session.handle(found([], { sure: false, names: EVERYBODY })); // It hears the same words.
    expect(last()).toMatchObject({ type: "say", say: "फ़ोन में “अक्षर मिश्रा” नाम नहीं मिला। यह किस नाम से सेव है?", listen: true });
    const before = fake.listenedFor.length;
    await session.handle(found([], { sure: false, names: EVERYBODY }));
    expect(fake.listenedFor.length).toBe(before);
  });

  test("what was heard then can fit nobody, and the similar name from before is still offered", async () => {
    await begin();
    fake.hearsFor = () => "Akshay को phone लगाओ।";
    await session.handle(found(["Akshara Rao"], { sure: false, names: EVERYBODY }));
    await session.handle(found([], { sure: false }));
    expect(last()).toMatchObject({ type: "say", say: "“अक्षर मिश्रा” नाम नहीं मिला। क्या आप Akshara Rao कह रहे हैं?" });
  });

  test("the number of a shop needs no names", async () => {
    fake.heard = "Google पे sweet shop का number ढूँढो";
    fake.replies = [wish({ goal: "Find the number of sweet shop", search_query: "sweet shop number", app_name: "" })];
    await session.handle(speak());
    expect(last()).toMatchObject({ type: "find_contact" });
    expect(last()).not.toHaveProperty("wantsNames");
  });
});

describe("asking for a number", () => {
  const numberOf = (query: string, app_name: string) => wish({ goal: `Find the number of ${query}`, search_query: query, app_name });

  test("shows it and offers the call", async () => {
    fake.heard = "TR नाम का number ढूँढिए।";
    fake.replies = [numberOf("TR", "Phone"), pressCall()];
    await session.handle(speak());
    expect(last()).toMatchObject({ type: "find_contact", names: ["TR"] });
    await session.handle(found(["T.R. new no."]));
    await session.handle(screenMsg(KEYPAD, true));
    expect(last()).toMatchObject({ type: "say", say: "T.R. new no. का नंबर यह रहा। कॉल लगा दूँ?", offer: { kind: "risky" } });
  });

  test("of a shop is still searched for on the web", async () => {
    fake.heard = "Google पे sweet shop का number ढूँढो";
    fake.replies = [numberOf("sweet shop number", ""), step({ target: 1 })];
    await session.handle(speak());
    expect(last()).toMatchObject({ type: "find_contact" });
    await session.handle(found(["Sweety"], { sure: false }));
    expect(last()).toMatchObject({ type: "act", action: "open_app", app: CHROME });
  });

  test("and saving or sending one is something else", async () => {
    for (const words of ["TR का number save करो", "TR का नंबर मोहन को भेज दो"]) {
      session = new Session((message) => sent.push(message));
      sent = [];
      fake.heard = words;
      fake.replies = [numberOf("TR", ""), step({ target: 1 })];
      await session.handle(speak());
      expect(sent.some((m) => m.type === "find_contact")).toBe(false);
    }
  });
});

test("which of the names they mean", () => {
  const names = ["Mohan (21 वाला नंबर)", "Mohan (54 वाला नंबर)", "Tara Mishra"];
  for (const [said, expected] of [
    ["पहला", names[0]], ["दूसरे वाले को", names[1]], ["तीसरा", names[2]], ["54 वाला", names[1]], ["तारा मिश्रा को", names[2]], ["तारा", names[2]],
    ["मोहन", ""], ["हाँ", ""], ["कोई और", ""],
  ] as const) expect([said, chosenOf(said, names)]).toEqual([said, expected!]);
  expect(chosenOf("तीसरा", ["Tara", "Mohan"])).toBe("");
  expect(chosenOf("हाँ वही", ["Tara"])).toBe("Tara");
});

test("the first name is what the Phone app finds", () => {
  for (const [name, first] of [
    ["T.R. Mishra", "T.R."], ["T R Mishra", "T R"], ["Leela Mishra", "Leela"], ["लीला मिश्रा", "लीला"], ["Leela", "Leela"],
    ["Dr. Kapoor", "Dr. Kapoor"], ["T Mishra", "T Mishra"], ["", ""],
  ] as const) expect([name, firstNameOf(name)]).toEqual([name, first]);
});

describe("small things that were misheard", () => {
  test("“On लगा दो” is a yes, but “on” is not", () => {
    for (const text of ["On लगा दो।", "ऑन लगा दो", "on कॉल लगाओ"]) expect([text, yesOrNo(text)]).toEqual([text, true]);
    for (const text of ["on", "ऑन", "on कर दो", "WiFi on कर दो", "speaker on लगा दो"]) expect([text, yesOrNo(text)]).toEqual([text, undefined]);
    expect(yesOrNo("On मत लगाओ")).toBe(false);
  });

  test("a bare “बोलिए” is no request, and does not start the last task again", async () => {
    for (const text of ["बोलिए।", "हैलो", "सुनो"]) expect([text, isFillerNoise(text)]).toEqual([text, true]);
    for (const text of ["मम्मी से बोलिए", "हैलो आशु को call करो"]) expect([text, isFillerNoise(text)]).toEqual([text, false]);
    fake.heard = "बोलिए।";
    fake.goesOn = 0.61;
    await session.handle(speak({ earlier: [{ secondsAgo: 400, asked: "अक्षर बड़े कर दो", appName: "Settings", answer: "" }] }));
    expect(sent).toMatchObject([{ type: "error", reason: "not_heard" }]);
  });
});

describe("a video call on Instagram", () => {
  const onInstagram = wish({ goal: "Video call on Instagram", call: "video", who: "आशु", is_about_person: true, app_name: "Instagram", search_query: "Ashu" });

  test("opens Instagram at once, also for somebody in the family", async () => {
    for (const names of [[], ["Ashu"]]) {
      session = new Session((message) => sent.push(message));
      fake.heard = "Instagram पे आशु को video call करो।";
      fake.replies = [onInstagram];
      await session.handle(speak({ names, openable: names }));
      expect(last()).toMatchObject({ type: "act", action: "open_app", app: INSTAGRAM });
    }
  });

  test("but without its name the family's call stays in WhatsApp", async () => {
    fake.heard = "आशु को video call करो।";
    fake.replies = [onInstagram]; // The model can name the app that is open.
    await session.handle(speak({ screen: page(INSTAGRAM, "Instagram", label("Home", 900)) }));
    expect(last()).toMatchObject({ type: "act", action: "open_chat", app: "Ashu" });
  });

  test("tells them which button allows the camera, and presses nothing", async () => {
    const ASKS = page("com.google.android.permissioncontroller", "Permission controller", label("Allow Instagram to take pictures?", 500, { role: "text", tappable: false }));
    expect(isPermissionQuestion(ASKS)).toBe(true);
    const good = "Instagram को कैमरा चाहिए। देना हो तो “While using the app” दबाइए।";
    for (const [reply, expected] of [
      [step({ kind: "ask", action: "other", say: good }), good],
      [step({ target: 1, say: "अनुमति दे रहा हूँ।" }), "यह ऐप फ़ोन की कोई चीज़ इस्तेमाल करने की इजाज़त माँग रहा है। देनी हो तो इजाज़त देने वाला बटन दबाइए।"],
      [step({ kind: "ask", action: "other", say: "Instagram को कैमरा चाहिए।" }), "यह ऐप फ़ोन की कोई चीज़ इस्तेमाल करने की इजाज़त माँग रहा है। देनी हो तो इजाज़त देने वाला बटन दबाइए।"],
    ] as const) {
      session = new Session((message) => sent.push(message));
      fake.heard = "Instagram पे आशु को video call करो।";
      fake.replies = [onInstagram, reply, step({ target: 1 })];
      await session.handle(speak());
      sent = [];
      await session.handle(screenMsg(ASKS, true));
      // It is no end of the task: once they pressed something, it goes on.
      expect(sent).toMatchObject([{ type: "say", say: expected, done: false, listen: false }]);
      await session.handle(screenMsg(page(INSTAGRAM, "Instagram", label("Video call", 900)), undefined));
      expect(sent.length).toBe(2);
    }
  });
});

describe("making the text bigger", () => {
  const LIST = page(SETTINGS, "Settings", ...Array.from({ length: 8 }, (_, i) => label(`Row ${i}`, 100 + i * 100)));
  const start = async () => {
    fake.heard = "अक्षर बड़े कर दो";
    fake.replies = [wish({ goal: "Make the text bigger", setting: "font_size" })];
    await session.handle(speak());
    expect(last()).toMatchObject({ type: "act", action: "open_setting", app: "display" });
  };

  describe("is not done while the text is as large as before", () => {
    const FONT_PAGE = (now: number) => page(SETTINGS, "Settings", label("Font size", 500, { role: "slider", range: [0, 6, now] }), label("Display size", 700, { role: "slider", range: [0, 4, 4] }));
    const state = (fontScale: number) => ({ deviceState: { fontScale } as DeviceState });
    const doneSay = "अक्षर सबसे बड़े कर दिए गए हैं, हो गया।";
    const begin = async () => {
      fake.heard = "अक्षर बड़े कर दो";
      fake.replies = [wish({ goal: "Make the text bigger", setting: "font_size" })];
      await session.handle(speak({ device: { ...DEVICE, state: { fontScale: 1 } as DeviceState } }));
    };

    test("so it moves the slider after all", async () => {
      await begin();
      fake.replies = [step({ kind: "done", action: "other", say: doneSay }), step({ action: "slide", target: 1, direction: "right" })];
      await session.handle({ ...screenMsg(FONT_PAGE(1), true), ...state(1) } as ClientMessage);
      expect(fake.asked.at(-1)).toContain("exactly as large as when they asked");
      expect(last()).toMatchObject({ type: "act", action: "slide", target: 1 });
      // The phone needs a second for it, so one more look comes before another question to the model.
      fake.replies = [step({ kind: "done", action: "other", say: "अक्षर बड़े हो गए।" }), step({ kind: "done", action: "other", say: "अक्षर बड़े हो गए।" })];
      await session.handle({ ...screenMsg(FONT_PAGE(1), true), ...state(1) } as ClientMessage);
      expect(last()).toMatchObject({ type: "wait" });
      await session.handle({ ...screenMsg(FONT_PAGE(1)), ...state(1.3) } as ClientMessage);
      expect(last()).toMatchObject({ type: "say", say: "अक्षर बड़े हो गए।", done: true });
    });

    test("and if the model insists, it does not say that it worked", async () => {
      await begin();
      fake.replies = [step({ kind: "done", action: "other", say: doneSay }), step({ kind: "done", action: "other", say: doneSay })];
      await session.handle({ ...screenMsg(FONT_PAGE(1), true), ...state(1) } as ClientMessage);
      expect(last()).toMatchObject({ type: "say", say: "अक्षर अभी भी पहले जितने ही हैं। मुझसे यह बदला नहीं गया।", done: true });
    });

    test("and a wrong number for the slider is put right", async () => {
      await begin();
      const ROWS = page(SETTINGS, "Settings", label("Display size & text", 50, { role: "text", tappable: false }), ...FONT_PAGE(1).labels);
      fake.replies = [step({ action: "slide", target: 1, direction: "right", note: "Font size slider visible at normal level; slide it to max." })];
      await session.handle({ ...screenMsg(ROWS, true), ...state(1) } as ClientMessage);
      expect(last()).toMatchObject({ type: "act", action: "slide", target: 2 });

      const slider = (text: string) => label(text, 100, { role: "slider" });
      expect(sliderMeant(page(SETTINGS, "Settings", slider("Brightness")), "slide it")).toBe(1);
      expect(sliderMeant(page(SETTINGS, "Settings", slider("Ring"), slider("Media")), "Move the slider")).toBe(0);
      expect(sliderMeant(page(SETTINGS, "Settings", label("Row", 100)), "Move the slider")).toBe(0);
    });

    test("but a slider that has moved is enough, whatever the phone says", async () => {
      await begin();
      fake.replies = [step({ action: "slide", target: 1, direction: "right" }), step({ kind: "done", action: "other", say: "अक्षर बड़े हो गए।" })];
      await session.handle({ ...screenMsg(FONT_PAGE(1), true), ...state(1) } as ClientMessage);
      await session.handle({ ...screenMsg(FONT_PAGE(3), true), ...state(1) } as ClientMessage);
      expect(last()).toMatchObject({ type: "say", say: "अक्षर बड़े हो गए।", done: true });
    });

    test("but at the end of its slider it can go no further", async () => {
      await begin();
      fake.replies = [step({ kind: "done", action: "other", say: "अक्षर पहले से सबसे बड़े हैं।" })];
      await session.handle({ ...screenMsg(FONT_PAGE(6), true), ...state(1) } as ClientMessage);
      expect(last()).toMatchObject({ type: "say", say: "अक्षर पहले से सबसे बड़े हैं।", done: true });
    });
  });

  test("comes back once if it falls out of the settings", async () => {
    await start();
    fake.replies = [step({ action: "back" })];
    await session.handle(screenMsg(LIST, true));
    await session.handle(screenMsg(HOME, true));
    expect(last()).toMatchObject({ type: "act", action: "open_setting", app: "display" });
    fake.replies = [step({ action: "back" }), step({ kind: "cannot_help", action: "other", say: "नहीं हो पाया।" })];
    await session.handle(screenMsg(LIST, true));
    await session.handle(screenMsg(HOME, true));
    expect(last()).toMatchObject({ type: "say", say: "नहीं हो पाया।" });
  });

  test("a page that never opened is not opened again and again", async () => {
    await start();
    fake.replies = [step({ target: 1 })];
    await session.handle(screenMsg(HOME, false));
    expect(last()).toMatchObject({ type: "act", action: "tap" });
  });

  test("swipes further than elsewhere, and then says honestly that it was not found", async () => {
    await start();
    const pages = Array.from({ length: 9 }, (_, n) => ({
      ...page(SETTINGS, "Settings", ...Array.from({ length: 6 }, (_, i) => label(`Row ${n}-${i}`, 100 + i * 100))), canScrollDown: true, canScrollUp: n > 0,
    }));
    fake.replies = pages.map(() => step({ action: "swipe", direction: "up" }));
    for (const one of pages) if (last().type === "act") await session.handle(screenMsg(one, true));
    expect(sent.filter((m) => m.type === "act" && m.action === "swipe").length).toBe(6);
    expect(last()).toMatchObject({ type: "say", done: true, say: "मैंने यहाँ ढूँढा, पर वह नहीं मिला। काम पूरा नहीं हो पाया।" });
  });
});

test("the last message under a name in WhatsApp's list is no button", () => {
  const row = (text: string, more: string, app = WHATSAPP) => hasRiskyMore(label(text, 100, { more }), app);
  for (const more of ["Video call | 18:29", "18:29 | Missed voice call", "Send me the photo | Yesterday", "27/12/26 | Voice call"]) expect([more, row("Leela", more)]).toEqual([more, false]);
  expect(row("Leela", "Video call")).toBe(true); // Without a time it can be a button.
  expect(row("Leela", "Video call | 18:29", INSTAGRAM)).toBe(true);
  expect(row("Leela", "Call | 18:29", DIALER)).toBe(true); // Such a row can start a call.
  expect(row("", "Video call | 18:29")).toBe(true);
  expect(row("Bike", "Book now | ₹80", "com.rapido.passenger")).toBe(true);
});

test("a search that found nothing is not typed again, even if the model wants to", async () => {
  const RESULTS = page(INSTAGRAM, "Instagram", label("Search", 100, { role: "input", canWrite: true }), label("No results found", 400, { role: "text", tappable: false }));
  const typeIt = (write: string) => step({ action: "type", target: 1, write, submit: true });
  fake.heard = "Instagram पे रोहन को ढूँढो";
  fake.replies = [wish({ goal: "Find Rohan on Instagram", app_name: "Instagram", search_query: "Rohan", hindi_search_query: "रोहन" }), typeIt("Rohan"), typeIt("Rohan"), typeIt("Rohan")];
  await session.handle(speak());
  for (let i = 0; i < 3; i++) await session.handle(screenMsg(RESULTS, true));
  expect(sent.flatMap((m) => (m.type === "act" && m.action === "type" ? [m.text] : []))).toEqual(["Rohan", "रोहन"]);
  expect(last()).toMatchObject({ type: "say", listen: true });
  expect(says().at(-1)).toContain("यह नाम यहाँ नहीं मिला");
});
