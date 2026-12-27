import { beforeEach, describe, expect, test } from "bun:test";
import { isWritable, mayNeedWords, onlyPoints, yesOrNo } from "./errand.ts";
import { fake, request, resetFake, step } from "./fake-sarvam.ts";
import type { ClientMessage, DeviceContext, Earlier, Label, Screen, ServerMessage } from "./protocol.ts";
import { Session } from "./session.ts";
import { BACK_BY_SWIPE, HOME_BY_SWIPE } from "./steps.ts";

type Speak = Extract<ClientMessage, { type: "speak" }>;
type Of<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;

let sent: ServerMessage[];
let session: Session;
beforeEach(() => {
  resetFake();
  sent = [];
  session = new Session((message) => sent.push(message));
});
const all = <T extends ServerMessage["type"]>(type: T) => sent.filter((message): message is Of<T> => message.type === type);

const WHATSAPP = "com.whatsapp";
const MESSAGES = "com.google.android.apps.messaging";
const TAXI = "com.example.taxi";
const deviceWith = (navigation?: "gestures" | "buttons", apps = [[WHATSAPP, "WhatsApp"], [MESSAGES, "Messages"], [TAXI, "Rapido"]]): DeviceContext => ({
  info: { manufacturer: "Nothing", brand: "Nothing", model: "A142", sdkInt: 36, androidVersion: "16", locale: "en-IN", osSkin: "nothing", navigation },
  availableSettings: ["display"],
  installedApps: apps.map(([app, name]) => ({ app: app!, name: name! })),
});

const label = (text: string, top: number, more: Partial<Label> = {}): Label => ({ text, role: "button", box: [0, top, 1000, top + 50], tappable: true, ...more });
const page = (app: string, appName: string, ...labels: Label[]): Screen => ({ app, appName, title: "", labels });
const HOME = page("com.nothing.launcher", "Launcher", label("Phone", 100), label("Camera", 200), label("Rapido", 300));

const ADDRESS = "12, MG Road, near City Mall, Pune 411001";
const MESSAGE = label(`Beta, yahan aana: ${ADDRESS}. OTP mat dena`, 500);
const CHAT = page(WHATSAPP, "WhatsApp", label("Neha", 20), MESSAGE, label("Message", 900, { role: "input" }));
const MARKED = page(WHATSAPP, "WhatsApp", label("Reply", 20), label("Copy", 30), label("Delete", 40), MESSAGE);
const TAXI_HOME = page(TAXI, "Rapido", label("Where are you going?", 100), label("Bike", 300), label("Auto", 400));
const BOX = label("Drop location", 100, { role: "input", canWrite: true });
const TAXI_BOX = page(TAXI, "Rapido", BOX, label("Home", 300), label("Work", 400));

const speak = (more: Partial<Speak> = {}): ClientMessage => ({ type: "speak", audio: "", names: ["Neha"], openable: [], device: deviceWith(), screen: HOME, ...more });
const look = (screen: Screen, why: "changed" | "interrupted" | "stuck" = "changed", written?: boolean): ClientMessage => ({ type: "screen", why, screen, written });
const answer = (allowed: boolean, screen: Screen): ClientMessage => ({ type: "permission", allowed, screen });
const wish = (changes: object = {}) => request({ goal: "Book a Rapido", call: "none", who: "", is_about_person: false, app_name: "Rapido", say: "Rapido खोलते हैं।", ...changes });
const typing = (changes: object = {}) => step({ action: "type", target: 1, write: "Lal Qila", say: "यहाँ लिखिए।", ...changes });

/** "ये जो address आया है, उसके लिए Rapido करना है", said while the WhatsApp chat with it was the last thing they used. */
const IN_MESSAGE = { goal: "Book a Rapido to the address in the message", app_name: "Rapido", in_message: true, message_app: "WhatsApp" };
const TO_FORT = { goal: "Book a Rapido to Lal Qila", app_name: "Rapido", words: "Lal Qila" };

describe("an address in a message", () => {
  const reachChat = async () => {
    fake.errand = IN_MESSAGE;
    fake.found = { item: 2, words: ADDRESS };
    fake.replies = [wish()];
    await session.handle(speak());
    await session.handle(look(CHAT));
  };

  test("opens the message first, and not the app that needs the address", async () => {
    fake.errand = IN_MESSAGE;
    fake.replies = [wish()];
    await session.handle(speak());
    expect(sent.at(-1)).toMatchObject({ type: "understood", say: "पहले WhatsApp में वह मैसेज देखते हैं।", openApp: WHATSAPP });
  });

  test("reads it, says it back and asks, before anything is written or opened", async () => {
    await reachChat();
    expect(sent.at(-1)).toMatchObject({ type: "say", listen: true, done: false, offer: { yes: "हाँ, लिख दो", write: ADDRESS } });
    expect(all("say").at(-1)!.say).toContain(ADDRESS);
    expect(all("fill")).toEqual([]);
    expect(all("understood")).toHaveLength(1);
  });

  test("after a yes it opens the app, and writes exactly these words without asking twice", async () => {
    await reachChat();
    await session.handle(answer(true, CHAT));
    expect(sent.at(-1)).toMatchObject({ type: "understood", openApp: TAXI });
    fake.replies = [step({ target: 1 }), typing({ write: "something else" })];
    await session.handle(look(TAXI_HOME));
    await session.handle(look(TAXI_BOX));
    expect(all("fill")).toEqual([expect.objectContaining({ target: 1, text: ADDRESS })]);
  });

  test("a yes opens nothing during a call", async () => {
    await reachChat();
    fake.replies = [step({ target: 1 })];
    await session.handle(answer(true, page(WHATSAPP, "WhatsApp", label("Neha", 20), label("End call", 900), label("Mute", 800))));
    expect(all("understood")).toHaveLength(1);
  });

  test("after a no they copy it themselves, and nothing is opened until they say so", async () => {
    await reachChat();
    fake.replies = [step({ action: "hold", target: 2, say: "इस पर उँगली रखिए, और दबाए रखिए।" }), step({ target: 2, say: "Copy दबाइए।" })];
    await session.handle(answer(false, CHAT));
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 2 });
    await session.handle(look(MARKED));
    // They press before the sentence ends.
    await session.handle(look(CHAT, "interrupted"));
    expect(sent.at(-1)).toMatchObject({ type: "say", offer: { yes: "हाँ, खोलो", write: "" } });
    expect(all("understood")).toHaveLength(1);

    await session.handle(answer(true, CHAT));
    expect(sent.at(-1)).toMatchObject({ type: "understood", openApp: TAXI });
    fake.replies = [step({ target: 1 }), step({ action: "hold", target: 1 }), step({ target: 2 })];
    await session.handle(look(TAXI_HOME));
    expect(fake.asked.at(-1)).toContain("press once where the search or the place is");
    await session.handle(look(TAXI_BOX));
    expect(fake.asked.at(-1)).toContain('The action is \\"hold\\"');
    await session.handle(look(page(TAXI, "Rapido", BOX, label("Paste", 200))));
    expect(fake.asked.at(-1)).toContain('\\"Paste\\" is on the screen now');
    expect(all("fill")).toEqual([]);
  });

  test("a yes that comes while the screen is being checked is not lost", async () => {
    await reachChat();
    const other = page(WHATSAPP, "WhatsApp", label("Neha", 20), label("Ok", 500), label("Hello", 600));
    const checking = session.handle(look(other));
    await session.handle(answer(true, CHAT));
    await checking;
    expect(sent.at(-1)).toMatchObject({ type: "understood", openApp: TAXI });
  });

  test("does not use words that are not in the message like that", async () => {
    for (const words of ["15, MG Road, Pune", "OTP 482913", "https://example.com/x"]) {
      fake.found = { item: 2, words };
      fake.errand = IN_MESSAGE;
      fake.replies = [wish(), step({ target: 2 })];
      session = new Session((message) => sent.push(message));
      await session.handle(speak());
      await session.handle(look(CHAT));
      expect(all("say").some(({ offer }) => offer)).toBe(false);
    }
  });

  test("asks which app it is in only if that is not clear", async () => {
    fake.errand = { ...IN_MESSAGE, message_app: "" };
    fake.replies = [wish()];
    await session.handle(speak());
    expect(sent.at(-1)).toMatchObject({ type: "say", say: "वह किसमें आया है, WhatsApp में या मैसेज में?", listen: true });

    session = new Session((message) => sent.push(message));
    fake.replies = [wish()];
    await session.handle(speak({ device: deviceWith("gestures", [[MESSAGES, "Messages"], [TAXI, "Rapido"]]) }));
    expect(sent.at(-1)).toMatchObject({ type: "understood", openApp: MESSAGES });
  });

  test("opens the chat of the person who sent it, if they say who", async () => {
    fake.errand = IN_MESSAGE;
    fake.heard = "Neha ने जो पता भेजा है वहाँ Rapido कर दो";
    fake.replies = [wish({ who: "Neha", is_about_person: true })];
    await session.handle(speak({ openable: ["Neha"] }));
    expect(sent.at(-1)).toMatchObject({ type: "understood", open: "Neha" });
  });
});

describe("words that they said", () => {
  const reachBox = async (written: object = {}) => {
    fake.errand = TO_FORT;
    fake.replies = [wish(), typing(written)];
    await session.handle(speak());
    await session.handle(look(TAXI_BOX));
  };

  test("asks first, and writes only after a yes", async () => {
    await reachBox();
    expect(sent.at(-1)).toMatchObject({ type: "say", say: 'यहाँ "Lal Qila" लिखना है। मैं लिख दूँ?', target: 1, listen: true, offer: { write: "Lal Qila" } });
    expect(all("fill")).toEqual([]);
    await session.handle(answer(true, TAXI_BOX));
    expect(sent.at(-1)).toMatchObject({ type: "fill", target: 1, text: "Lal Qila" });
  });

  test("a spoken yes counts too, and the phone hears that it was one", async () => {
    await reachBox();
    fake.heard = "हाँ, लिख दो।";
    await session.handle(speak({ screen: TAXI_BOX }));
    expect(all("heard").map(({ allows }) => allows)).toEqual([undefined, true]);
    expect(sent.at(-1)).toMatchObject({ type: "fill", text: "Lal Qila" });
  });

  test("a spoken no is no yes, and the question does not come again", async () => {
    await reachBox();
    fake.heard = "नहीं।";
    fake.replies = [typing(), typing({ say: "माइक दबाकर बोलिए।" })];
    await session.handle(speak({ screen: TAXI_BOX }));
    await session.handle(look(TAXI_BOX, "stuck"));
    expect(all("heard").at(-1)!.allows).toBeUndefined();
    expect(all("say").filter(({ offer }) => offer)).toHaveLength(1);
    expect(all("fill")).toEqual([]);
    expect(fake.asked.at(-1)).toContain("small microphone on the keyboard");
  });

  test("other words instead of a yes are a new wish, and allow nothing", async () => {
    await reachBox();
    fake.heard = "नहीं, इंडिया गेट जाना है";
    fake.errand = { ...TO_FORT, words: "India Gate" };
    fake.replies = [wish(), typing()];
    await session.handle(speak({ screen: TAXI_BOX }));
    expect(all("fill")).toEqual([]);
    expect(sent.at(-1)).toMatchObject({ type: "say", offer: { write: "India Gate" } });
  });

  test("another wish in the same task forgets them", async () => {
    await reachBox();
    fake.heard = "मुझे होम स्क्रीन पर जाना है";
    fake.replies = [wish({ app_name: "", goal: "Go to the home screen" }), step({ action: "home", target: 0 })];
    await session.handle(speak({ screen: TAXI_BOX }));
    expect(fake.planned).toHaveLength(1);
    expect(fake.asked.at(-1)).toContain("Go to the home screen");
    expect(fake.asked.at(-1)).not.toContain("They need");
  });

  test.each([
    ["इस मैसेज का मतलब क्या है, सच है?", 0.99],
    ["इस मैसेज का लिंक खोल दो", 0.99],
    ["मुझे होम स्क्रीन पर जाना है", 0.06],
  ])("%s forgets them even if the model takes it for the same wish", async (heard, goesOn) => {
    await reachBox();
    fake.heard = heard;
    fake.goesOn = goesOn;
    fake.replies = [wish({ only_going_on: true, app_name: "" }), step({ target: 1 })];
    await session.handle(speak({ screen: CHAT }));
    expect(fake.asked.at(-1)).not.toContain("They need");
    expect(fake.asked.at(-1)).not.toContain("Never ask them to type");
  });

  test("a message that they ask about during such a task is still checked for fraud", async () => {
    await reachBox();
    fake.heard = "यह मैसेज सच है क्या?";
    fake.goesOn = 0.99;
    fake.prism = { scam: 0.95, trick: "prize" };
    fake.replies = [wish({ only_going_on: true, app_name: "" }), step({ kind: "explain_message", action: "other", target: 2, say: "" }), "x"];
    await session.handle(speak({ screen: CHAT }));
    expect(fake.checked).toHaveLength(1);
    expect(all("say").at(-1)!.say).toContain("धोखा");
  });

  test("a wish that goes on with it keeps them", async () => {
    await reachBox();
    fake.heard = "तो अब क्या करूँ, समझाओ";
    fake.goesOn = 0.9;
    fake.replies = [wish({ app_name: "" }), typing()];
    await session.handle(speak({ screen: TAXI_BOX }));
    expect(fake.linked).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ type: "say", offer: { write: "Lal Qila" } });
  });

  test("the model cannot choose to type before a box is open", async () => {
    fake.errand = TO_FORT;
    fake.replies = [wish(), step({ target: 1 }), typing()];
    await session.handle(speak());
    await session.handle(look(TAXI_HOME));
    const actions = () => JSON.parse(fake.asked.at(-1)!).response_format.json_schema.schema.properties.action.enum;
    expect(actions()).not.toContain("type");
    expect(fake.asked.at(-1)).toContain("not open yet");
    await session.handle(look(TAXI_BOX));
    expect(actions()).toContain("type");
  });

  test("a yes does not count once the question is gone", async () => {
    await reachBox();
    fake.replies = [step({ target: 2 })];
    await session.handle(look(page(TAXI, "Rapido", label("Cancel", 100), label("Allow location", 200), label("Deny", 300))));
    fake.replies = [step({ target: 1 })];
    await session.handle(answer(true, TAXI_BOX));
    expect(all("fill")).toEqual([]);
  });

  test("does not try again when the words did not get there", async () => {
    await reachBox();
    await session.handle(answer(true, TAXI_BOX));
    fake.replies = [typing(), typing({ say: "माइक दबाकर बोलिए।" })];
    await session.handle(look(TAXI_BOX, "changed", false));
    await session.handle(look(TAXI_BOX, "stuck"));
    expect(all("fill")).toHaveLength(1);
  });

  test("goes on with the suggestions when they did", async () => {
    await reachBox();
    await session.handle(answer(true, TAXI_BOX));
    fake.replies = [step({ target: 2 })];
    await session.handle(look(page(TAXI, "Rapido", { ...BOX, text: "Lal Qila" }, label("Lal Qila, Delhi", 200)), "changed", true));
    expect(fake.asked.at(-1)).toContain("You have written");
    expect(sent.at(-1)).toMatchObject({ type: "say", target: 2 });
  });

  test("never offers to write in a box that the phone does not allow", async () => {
    fake.errand = TO_FORT;
    fake.replies = [wish(), typing()];
    await session.handle(speak());
    await session.handle(look(page(TAXI, "Rapido", { ...BOX, canWrite: undefined }, label("Home", 300))));
    expect(all("say").some(({ offer }) => offer)).toBe(false);
    expect(all("fill")).toEqual([]);
  });

  test("never offers to write in a chat", async () => {
    fake.replies = [wish({ app_name: "" }), typing()];
    await session.handle(speak({ screen: page(WHATSAPP, "WhatsApp", BOX) }));
    expect(all("say").some(({ offer }) => offer)).toBe(false);
  });

  test("words that only the model came up with are shown and asked about as well", async () => {
    fake.replies = [wish({ app_name: "" }), typing({ write: "purane gaane" })];
    await session.handle(speak({ screen: TAXI_BOX }));
    expect(sent.at(-1)).toMatchObject({ type: "say", offer: { write: "purane gaane" } });
    expect(all("fill")).toEqual([]);
  });

  test("a reply about the words that fails does not stop the task", async () => {
    fake.errand = 400;
    fake.replies = [wish()];
    await session.handle(speak());
    expect(sent.at(-1)).toMatchObject({ type: "understood", openApp: TAXI });
  });
});

test.each([
  ["a call", request(), "Ashu को वीडियो कॉल करो, पता पूछना है"],
  ["a setting", wish({ setting: "brightness", app_name: "" }), "रोशनी बढ़ा दो"],
  ["what a message means", wish({ app_name: "" }), "इस मैसेज में जो पता है वह सच है क्या"],
  ["a link in a message", wish({ app_name: "" }), "इस मैसेज का लिंक खोल दो, पता है"],
])("%s is never an errand", async (_, reply, heard) => {
  fake.heard = heard;
  fake.errand = IN_MESSAGE;
  fake.replies = [reply, step({ target: 1 })];
  await session.handle(speak({ screen: CHAT }));
  expect(fake.planned).toEqual([]);
  expect(all("say").some(({ offer }) => offer)).toBe(false);
});

describe("earlier requests", () => {
  const BRIGHT: Earlier = { secondsAgo: 120, asked: "रोशनी बढ़ा दो", appName: "Settings", answer: "रोशनी बढ़ गई।" };
  const ask = async (earlier: Earlier[] | undefined) => {
    fake.heard = "थोड़ी और बढ़ा दो";
    fake.replies = [wish({ app_name: "" }), step({ target: 1 }), step({ target: 2 })];
    await session.handle(speak({ earlier }));
    return fake.asked[0]!;
  };

  test("are given to the model when the new one goes on with them", async () => {
    fake.goesOn = 0.9;
    expect(await ask([BRIGHT])).toContain("रोशनी बढ़ा दो");
    expect(fake.linked).toEqual([{ earlier: [{ minutes_ago: 2, app: "Settings", they_asked: BRIGHT.asked, helper_said: BRIGHT.answer }], now: "थोड़ी और बढ़ा दो" }]);
  });

  test("do not include a plain yes or no", async () => {
    fake.goesOn = 0.9;
    await ask([BRIGHT, { ...BRIGHT, asked: "हाँ, लिख दो।" }, { ...BRIGHT, asked: "नहीं" }]);
    expect((fake.linked[0] as { earlier: object[] }).earlier).toHaveLength(1);
  });

  test("are left out when it is a new wish", async () => {
    fake.goesOn = 0.1;
    expect(await ask([BRIGHT])).not.toContain("रोशनी");
  });

  test("have to fit better the older they are", async () => {
    fake.goesOn = 0.6;
    expect(await ask([BRIGHT])).toContain("रोशनी");
    resetFake();
    session = new Session(() => {});
    fake.goesOn = 0.6;
    expect(await ask([{ ...BRIGHT, secondsAgo: 30 * 60 }])).not.toContain("रोशनी");
  });

  test("keeps a recent back-reference across app switches even when Prism scores 0.30-0.49", async () => {
    const BOROLINE: Earlier = {
      secondsAgo: 12,
      asked: "मेरे हाथ में है, phone पे नहीं",
      appName: "WhatsApp",
      answer: "यह बोरोलिन क्रीम का डिब्बा है। यह त्वचा की दरारें और घाव ठीक करता है।",
    };
    fake.goesOn = 0.4;
    fake.heard = "Google पे ये इसके बारे में search कर सकते हो।";
    fake.replies = [wish({ app_name: "Google" }), step({ target: 1 })];
    await session.handle(speak({ earlier: [BOROLINE] }));
    expect(fake.asked[0]).toContain("बोरोलिन");

    // Same score without a back-reference still does not carry over.
    resetFake();
    session = new Session(() => {});
    fake.goesOn = 0.4;
    fake.heard = "Google पे मौसम दिखाओ";
    fake.replies = [wish({ app_name: "Google" }), step({ target: 1 })];
    await session.handle(speak({ earlier: [BOROLINE] }));
    expect(fake.asked[0]).not.toContain("बोरोलिन");

    // Back-reference with a clearly unrelated score (0.15) or older than 2 minutes (180s at 0.40) does not carry over.
    resetFake();
    session = new Session(() => {});
    fake.goesOn = 0.15;
    fake.heard = "Google पे ये इसके बारे में search कर सकते हो।";
    fake.replies = [wish({ app_name: "Google" }), step({ target: 1 })];
    await session.handle(speak({ earlier: [BOROLINE] }));
    expect(fake.asked[0]).not.toContain("बोरोलिन");

    resetFake();
    session = new Session(() => {});
    fake.goesOn = 0.4;
    fake.heard = "Google पे ये इसके बारे में search कर सकते हो।";
    fake.replies = [wish({ app_name: "Google" }), step({ target: 1 })];
    await session.handle(speak({ earlier: [{ ...BOROLINE, secondsAgo: 180 }] }));
    expect(fake.asked[0]).not.toContain("बोरोलिन");
  });

  test("are forgotten after an hour, and Prism is not even asked", async () => {
    fake.goesOn = 0.99;
    expect(await ask([{ ...BRIGHT, secondsAgo: 61 * 60 }])).not.toContain("रोशनी");
    expect(fake.linked).toEqual([]);
  });

  test("do not matter when Prism fails, or when there are none", async () => {
    fake.goesOn = 500;
    expect(await ask([BRIGHT])).not.toContain("रोशनी");
    resetFake();
    session = new Session(() => {});
    await ask(undefined);
    expect(fake.linked).toEqual([]);
  });

  test("are no more than twenty", async () => {
    fake.goesOn = 0.9;
    await ask(Array.from({ length: 30 }, (_, i) => ({ ...BRIGHT, secondsAgo: 60 * (30 - i), asked: `wish ${i}` })));
    expect((fake.linked[0] as { earlier: object[] }).earlier).toHaveLength(20);
    expect(fake.asked[0]).toContain("wish 29");
    expect(fake.asked[0]).not.toContain("wish 9 ");
  });

  test("count only for the first words of a task", async () => {
    fake.goesOn = 0.9;
    await ask([BRIGHT]);
    fake.replies = [wish({ only_going_on: true }), step({ target: 1 })];
    await session.handle(speak({ earlier: [BRIGHT] }));
    expect(fake.linked).toHaveLength(1);
  });

  test("open no camera, even if one of them was about a paper", async () => {
    fake.goesOn = 0.9;
    fake.heard = "इसमें और क्या लिखा है";
    fake.replies = [wish({ app_name: "", is_about_paper: true }), step({ target: 1 })];
    await session.handle(speak({ earlier: [{ ...BRIGHT, asked: "यह बिजली का बिल पढ़ दो" }] }));
    expect(all("photo")).toEqual([]);
  });

  test("lead back to the message when they ask how to copy", async () => {
    fake.goesOn = 0.9;
    fake.heard = "copy कैसे करते हैं वो बता दो";
    fake.errand = { ...IN_MESSAGE, message_app: "", wants_to_copy: true };
    fake.replies = [wish({ app_name: "" })];
    await session.handle(speak({ earlier: [{ secondsAgo: 60, asked: "जो address आया है वहाँ Rapido करो", appName: "WhatsApp", answer: "यहाँ लिखिए।" }] }));
    expect(sent.at(-1)).toMatchObject({ type: "understood", openApp: WHATSAPP });
  });
});

describe("going home and back", () => {
  const say = async (action: string, navigation?: "gestures" | "buttons") => {
    fake.replies = [wish({ app_name: "" }), step({ action, target: 0, say: "नीचे बीच वाला बटन दबाइए।" })];
    await session.handle(speak({ device: deviceWith(navigation), screen: TAXI_HOME }));
    return all("say").at(-1)!.say;
  };
  test("is a swipe on a phone without buttons at the bottom", async () => {
    expect(await say("home", "gestures")).toBe(HOME_BY_SWIPE);
    expect(fake.asked.at(-1)).toContain("no buttons for that at the bottom");
    session = new Session((message) => sent.push(message));
    expect(await say("back", "gestures")).toBe(BACK_BY_SWIPE);
  });
  test.each(["buttons", undefined] as const)("stays as the model said it with %s", async (navigation) => {
    expect(await say("home", navigation)).toBe("नीचे बीच वाला बटन दबाइए।");
    expect(fake.asked.at(-1)).not.toContain("swiping from the edge");
  });
});

test.each([
  ["हाँ", true], ["हां जी", true], ["हाँ, लिख दो।", true], ["ठीक है", true], ["जी हाँ, लिख दीजिए", true], ["कर दो ना", true], ["खोल दो", true], ["ok", true],
  ["हाँ, बुक कर दो", true], ["हाँ, भेज दो", true], ["हाँ, कर दीजिए", true], ["भेज दो", true],
  ["नहीं", false], ["नहीं, रहने दो", false], ["मत लिखो", false], ["ना", false], ["no", false],
  ["नहीं, मत करना।", false], ["मत करिए", false], ["मत कीजिए", false], ["अभी नहीं", false], ["नहीं चाहिए", false],
  ["छोड़ो", false], ["छोड़ दो", false], ["रुक जाओ", false], ["कैंसल करो", false], ["cancel", false], ["stop", false],
  ["बुक मत करना", false], ["नहीं, मत भेजो", false], ["कॉल मत लगाओ", false], ["don't do it", false],
  ["नहीं, लाल किला", undefined], ["नहीं, बाइक बुक करो", undefined], ["नहीं, D-Mart जाना है", undefined],
  ["हाँ लेकिन इंडिया गेट", undefined], ["ये क्या है", undefined], ["", undefined], ["Neha को फ़ोन करो", undefined],
])("takes %p for %p", (text, answer) => expect(yesOrNo(text)).toBe(answer as boolean));

test.each(["Lal Qila", "लाल किला", ADDRESS])("may write %p", (words) => expect(isWritable(words)).toBe(true));
test.each(["", "482913", "OTP 482913", "मेरा ओटीपी 1234", "my password abc", "https://example.com", "bit.ly/abc", "a".repeat(201)])("may not write %p", (words) =>
  expect(isWritable(words)).toBe(false));

test.each(["उस पते पर", "उसी पते पर", "वहाँ", "वही जगह", "that address"])("%p is no address", (words) => expect(onlyPoints(words)).toBe(true));
test.each(["Lal Qila", "लाल किला", "उस पार्क के पास", ADDRESS, ""])("%p is no mere pointing", (words) => expect(onlyPoints(words)).toBe(false));

test("words that only point at an address are not written, and the message is looked up", async () => {
  fake.goesOn = 0.9;
  fake.heard = "उसी पते पर Rapido कर दो";
  fake.errand = { ...TO_FORT, words: "उस पते पर" };
  fake.replies = [wish()];
  await session.handle(speak({ earlier: [{ secondsAgo: 1500, asked: "Neha ने जो पता भेजा है वो देखना है", appName: "WhatsApp", answer: "यह रहा पता।" }] }));
  expect(sent.at(-1)).toMatchObject({ type: "understood", openApp: WHATSAPP });
});

test.each(["मुझे पता नहीं", "पता नहीं क्या हुआ"])("%p asks for no address", (text) => expect(mayNeedWords(text)).toBe(false));
