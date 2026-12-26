import { beforeEach, expect, test } from "bun:test";
import { fake, request, resetFake, step } from "./fake-sarvam.ts";
import type { ClientMessage, DeviceContext, DeviceState, Label, Screen, ServerMessage } from "./protocol.ts";
import { Session } from "./session.ts";

type Say = Extract<ServerMessage, { type: "say" }>;

let sent: ServerMessage[];
let session: Session;
beforeEach(() => {
  resetFake();
  sent = [];
  session = new Session((message) => sent.push(message));
});

const label = (text: string, top: number): Label => ({ text, role: "button", box: [0, top, 1000, top + 50], tappable: true });
const apps = (...names: string[]): Screen => ({ app: "home", appName: "Home", title: "", labels: names.map((name, i) => label(name, 200 + i * 60)) });
const HOME = apps("Phone", "Camera", "Photos", "Clock");

const speak = (more: Partial<Extract<ClientMessage, { type: "speak" }>> = {}): ClientMessage => ({
  type: "speak", audio: "", names: ["Ashu", "Priya"], openable: [], screen: HOME, ...more,
});
const look = (screen: Screen, why: "changed" | "stuck", id?: number): ClientMessage => ({ type: "screen", why, screen, id });
const says = () => sent.filter((message): message is Say => message.type === "say");
const openApp = request({ goal: "Open WhatsApp", call: "none", who: "", is_about_person: false });

test("says back a call, and opens the chat of a saved person", async () => {
  fake.replies = [request()];
  await session.handle(speak({ openable: ["Ashu"] }));
  expect(sent.at(-1)).toMatchObject({ type: "understood", say: "Ashu को वीडियो कॉल करते हैं।", open: "Ashu" });
});

test("finds a person by another word for them", async () => {
  fake.replies = [request({ who: "पोते" })];
  await session.handle(speak({ openable: ["Ashu"], alsoCalled: { Ashu: ["पोता"] } }));
  expect(sent.at(-1)).toMatchObject({ type: "understood", open: "Ashu" });
});

test("asks which one, and wants to hear the answer", async () => {
  fake.replies = [request({ who: "बेटी" })];
  const alsoCalled = { Priya: ["बेटी"], Neha: ["बेटी"] };
  await session.handle(speak({ names: ["Priya", "Neha"], openable: ["Priya", "Neha"], alsoCalled }));
  expect(says()).toEqual([expect.objectContaining({ say: "Priya या Neha, इनमें से कौन?", listen: true, done: false })]);
});

test("does not ask to choose between two people saved under one name", async () => {
  fake.replies = [request({ who: "प्रिया" }), step()];
  await session.handle(speak({ names: ["Priya", "Priya"], openable: ["Priya", "Priya"] }));
  expect(sent.find((message) => message.type === "understood")).toMatchObject({ open: "" });
  expect(says()[0]).toMatchObject({ listen: false });
});

test("listens after a question of the model too", async () => {
  fake.replies = [openApp, step({ kind: "ask", action: "other", say: "किसको भेजना है?" })];
  await session.handle(speak());
  expect(says().at(-1)).toMatchObject({ listen: true });
});

test.each(["tap", "swipe"])("a %s that nobody does never earns new patience", async (action) => {
  const worded = (i: number) => step({ action, target: action === "tap" ? 1 + (i % 4) : 0, say: `ऐसे कीजिए ${i}` });
  fake.replies = [openApp, ...[0, 1, 2, 3, 4].map(worded)];
  await session.handle(speak());
  for (let i = 0; i < 4; i++) await session.handle(look(HOME, "stuck"));
  expect(says().map(({ again }) => again)).toEqual([false, true, true, true, true]);
});

test("stays quiet about the same swipe, until the page has moved", async () => {
  const swipe = (say: string) => step({ action: "swipe", say });
  fake.replies = [openApp, swipe("ऊपर सरकाइए।"), swipe("थोड़ा ऊपर कीजिए।"), swipe("और ऊपर कीजिए।")];
  await session.handle(speak());
  await session.handle(look(HOME, "changed"));
  expect(sent.at(-1)).toMatchObject({ type: "wait" });
  await session.handle(look(apps("Photos", "Clock", "Maps", "Music"), "changed"));
  expect(says().at(-1)).toMatchObject({ say: "और ऊपर कीजिए।", again: false });
});

test("offers to call the family when Madad cannot help", async () => {
  fake.replies = [openApp, step({ kind: "cannot_help", action: "other", say: "इसमें घर वालों से पूछिए।" })];
  await session.handle(speak());
  expect(says().at(-1)).toMatchObject({ done: true, callHome: true });
});

test("a failed step does not lose the task", async () => {
  fake.replies = [openApp, 400];
  await session.handle(speak());
  expect(sent.at(-1)).toMatchObject({ type: "error", reason: "failed" });
  fake.replies = [step({ target: 1 })];
  await session.handle(look(HOME, "changed"));
  expect(says().at(-1)).toMatchObject({ target: 1 });
  expect(fake.asked.at(-1)).toContain("Open WhatsApp");
});

test("a question that is sent again gets the rest of its replies, and is not worked on twice", async () => {
  fake.replies = [openApp, step({ target: 2 })];
  await session.handle({ ...speak(), id: 7 } as ClientMessage);
  expect(sent.map(({ type }) => type)).toEqual(["heard", "understood", "say"]);
  expect(sent.every(({ id }) => id === 7)).toBe(true);

  const again: ServerMessage[] = [];
  session.deliver = (message) => again.push(message);
  await session.handle({ ...speak(), id: 7, seen: 1 } as ClientMessage);
  expect(again.map(({ type }) => type)).toEqual(["understood", "say"]);
  expect(fake.asked).toHaveLength(2);
});

test("asks again when the reply about a request is not one", async () => {
  fake.replies = [step(), request()];
  await session.handle(speak({ openable: ["Ashu"] }));
  expect(sent.at(-1)).toMatchObject({ type: "understood", open: "Ashu" });
});

test("says so when it does not know the task", async () => {
  await session.handle(look(HOME, "changed"));
  expect(sent).toEqual([expect.objectContaining({ type: "error", reason: "forgotten" })]);
});

// Settings and apps.

const state = (changes: Partial<DeviceState> = {}): DeviceState => ({ fontScale: 1, densityScale: 1, ringerMode: "normal", darkMode: false, ...changes });
const device = (more: Partial<DeviceContext> = {}): DeviceContext => ({
  info: { manufacturer: "Google", brand: "google", model: "Pixel 8", sdkInt: 36, androidVersion: "16", locale: "en-IN", osSkin: "aosp" },
  state: state(),
  availableSettings: ["settings", "display", "sound", "storage", "alarms", "volume_panel"],
  installedApps: [{ app: "com.google.android.youtube", name: "YouTube" }, { app: "com.google.android.deskclock", name: "Clock" }, { app: "com.google.android.GoogleCamera", name: "Camera" }],
  ...more,
});
/** What the model says when it is about no person. */
const wish = (changes: object) => request({ goal: "Make the text bigger", call: "none", who: "", is_about_person: false, ...changes });
const understood = () => sent.filter((message) => message.type === "understood").at(-1)!;
const settings = (...labels: Label[]): Screen => ({ app: "com.android.settings", appName: "Settings", title: "Display", labels });
const fontSlider = (now: number): Label => ({ text: "Font size", role: "slider", box: [100, 500, 900, 550], tappable: true, range: [0.85, 1.3, now] });
const changed = (screen: Screen, deviceState?: DeviceState): ClientMessage => ({ type: "screen", why: "changed", screen, deviceState });
/** The question that the model got last, without the system prompt. */
const lastAsked = (): string => JSON.parse(fake.asked.at(-1)!).messages[1].content;

test("opens the page of a setting, and waits for it before the first step", async () => {
  fake.replies = [wish({ setting: "font_size", say: "अक्षर बड़े करते हैं।" }), step({ target: 1 })];
  await session.handle(speak({ device: device() }));
  expect(sent.map(({ type }) => type)).toEqual(["heard", "understood"]);
  expect(understood()).toEqual({ id: undefined, type: "understood", say: "अक्षर बड़े करते हैं।", audio: "QUJD", open: "", openSetting: "display" });
  expect(fake.asked).toHaveLength(1);

  await session.handle(changed(settings(label("Font size", 300)), state()));
  expect(says().at(-1)).toMatchObject({ target: 1 });
  expect(lastAsked()).toContain("<setting_guide");
  expect(lastAsked()).not.toContain("the screen has not changed");
});

test("goes on from the same screen when the phone could not open the page", async () => {
  fake.replies = [wish({ setting: "font_size" }), step({ target: 1 })];
  await session.handle(speak({ device: device() }));
  await session.handle(changed(HOME, state()));
  expect(says().at(-1)).toMatchObject({ target: 1 });
  expect(lastAsked()).toContain("the screen has not changed");
});

test("opens an app", async () => {
  fake.replies = [wish({ goal: "Open YouTube", app_name: "यूट्यूब" })];
  await session.handle(speak({ device: device() }));
  expect(understood()).toMatchObject({ open: "", openApp: "com.google.android.youtube" });
  expect(understood()).not.toHaveProperty("openSetting");
  expect(says()).toEqual([]);
});

test("a song called घूमर is not a camera that turned around", async () => {
  fake.heard = "यूट्यूब पे घूमर गाना लगाओ";
  fake.replies = [wish({ app_name: "YouTube" })];
  await session.handle(speak({ device: device() }));
  expect(understood()).toMatchObject({ openApp: "com.google.android.youtube" });
});

test("does not open the app that they are in", async () => {
  fake.replies = [wish({ app_name: "YouTube" }), step({ target: 1 })];
  await session.handle(speak({ device: device(), screen: { ...HOME, app: "com.google.android.youtube" } }));
  expect(understood()).not.toHaveProperty("openApp");
  expect(says()).toHaveLength(1);
});

test.each([
  ["a setting before an app", wish({ setting: "media_volume", app_name: "YouTube" }), ["sound"], { openSetting: "sound" }],
  ["the alarms", wish({ setting: "alarms", app_name: "Clock" }), ["settings", "alarms"], { openSetting: "alarms" }],
  ["the clock, if its alarms cannot be opened", wish({ setting: "alarms" }), ["settings"], { openApp: "com.google.android.deskclock" }],
  ["a chat before both", request({ setting: "font_size", app_name: "YouTube" }), ["display"], { open: "Ashu" }],
])("opens only one thing: %s", async (_, reply, availableSettings, expected) => {
  fake.replies = [reply, step()];
  await session.handle(speak({ openable: ["Ashu"], device: device({ availableSettings }) }));
  const { open, openSetting, openApp } = understood() as Extract<ServerMessage, { type: "understood" }>;
  const opened: object = Object.fromEntries(Object.entries({ open, openSetting, openApp }).filter(([, value]) => value));
  expect(opened).toEqual(expected);
});

test.each([
  ["a paper", "यह कागज़ क्या है", wish({ is_about_paper: true, setting: "storage", app_name: "Camera" })],
  ["a call to somebody who is not saved", "रमेश को कॉल करो", request({ who: "रमेश", app_name: "Camera", setting: "ring_volume" })],
  ["a camera that flipped in a call, whose buttons are hidden", "कैमरा उल्टा हो गया", wish({ app_name: "Camera" })],
  ["a message, even about the storage", "इस मैसेज में लिखा है स्टोरेज भर गया, सच है क्या", wish({ setting: "storage", app_name: "Camera" })],
])("opens no setting and no app for %s", async (_, heard, reply) => {
  fake.heard = heard;
  fake.replies = [reply, step()];
  await session.handle(speak({ device: device() }));
  for (const message of sent) {
    expect(message).not.toHaveProperty("openSetting");
    expect(message).not.toHaveProperty("openApp");
  }
  for (const body of fake.asked.slice(1)) expect(body).not.toContain("<setting_guide");
});

test("a word for a message does not stand in the way of a setting", async () => {
  fake.heard = "मैसेज की घंटी बदलनी है";
  fake.replies = [wish({ setting: "ringtone" })];
  await session.handle(speak({ device: device() }));
  expect(understood()).toMatchObject({ openSetting: "sound" });
});

test("with Do Not Disturb on, says so at once instead of opening the page with grey sliders", async () => {
  const quiet = (dndOn: boolean) => device({ state: state({ dndOn, ringVolume: 0, ringVolumeMax: 7 }) });
  fake.replies = [wish({ setting: "ring_volume" }), step({ action: "swipe", say: "ऊपर से नीचे खिसकाइए।" })];
  await session.handle(speak({ device: quiet(true) }));
  expect(understood()).not.toHaveProperty("openSetting");
  expect(says()).toHaveLength(1);
  expect(lastAsked()).toContain("Do Not Disturb is ON");

  // Once it is off and they ask again, the page helps.
  fake.replies = [wish({ setting: "ring_volume" })];
  await session.handle(speak({ device: quiet(false) }));
  expect(understood()).toMatchObject({ openSetting: "sound" });
  // Another tune can be chosen meanwhile.
  fake.replies = [wish({ setting: "ringtone" })];
  await session.handle(speak({ device: quiet(true) }));
  expect(understood()).toMatchObject({ openSetting: "sound" });
});

test("the page of one setting is not taken for the page of another", async () => {
  fake.replies = [wish({ setting: "font_size" }), step(), wish({ setting: "torch" }), step(), wish({ setting: "font_size" })];
  await session.handle(speak({ device: device() }));
  await session.handle(changed(settings(fontSlider(1)), state()));
  await session.handle(speak({ device: device(), screen: settings(fontSlider(1)) }));
  await session.handle(speak({ device: device(), screen: settings(fontSlider(1)) }));
  expect(understood()).toMatchObject({ openSetting: "display" });
});

test("never leads them out of a call that is running", async () => {
  const call = { ...HOME, app: "com.whatsapp", labels: [label("Switch camera", 800), label("End call", 860)] };
  for (const reply of [wish({ app_name: "Camera" }), wish({ setting: "media_volume" })]) {
    fake.replies = [reply, step({ target: 1 })];
    await session.handle(speak({ device: device(), screen: call }));
    expect(understood()).toEqual({ id: undefined, type: "understood", say: "ठीक है।", audio: "QUJD", open: "" });
    expect(says().at(-1)).toMatchObject({ target: 1 });
    expect(lastAsked()).not.toContain("<setting_guide");
  }
});

test("still opens the page when the model has no words for it", async () => {
  fake.replies = [wish({ setting: "font_size", say: "" })];
  await session.handle(speak({ device: device() }));
  expect(understood()).toMatchObject({ openSetting: "display", say: "ठीक है, खोलते हैं।" });
});

test("a slider that moved gets a new answer, and one that did not is left in peace", async () => {
  const drag = (say = "दाईं तरफ़ खिसकाइए।") => step({ action: "slide", target: 1, say });
  fake.replies = [wish({ setting: "font_size" }), drag(), drag("थोड़ा दाईं तरफ़ कीजिए।"), drag(), drag()];
  await session.handle(speak({ device: device() }));
  await session.handle(changed(settings(fontSlider(1)), state()));
  expect(says()).toHaveLength(1);
  await session.handle(changed(settings(fontSlider(1)), state()));
  expect(sent.at(-1)).toMatchObject({ type: "wait", target: 1 });
  expect(lastAsked()).not.toContain("they moved the slider");
  await session.handle(changed(settings(fontSlider(1.15)), state({ fontScale: 1.15 })));
  expect(says().at(-1)).toMatchObject({ target: 1, again: false });
  expect(lastAsked()).toContain("fontScale changed from 1.0 to 1.15");
  expect(lastAsked()).toContain("they moved the slider Font size from 1 to 1.15");
  // Some sliders only have words for it, such as "80%".
  await session.handle(changed(settings({ ...fontSlider(1.15), state: "80%" }), state({ fontScale: 1.15 })));
  expect(says()).toHaveLength(3);
});

test("a slider with its value in its name is still the same one after they move it", async () => {
  const others = ["Wi-Fi", "Bluetooth", "Torch"].map((name, i) => label(name, 500 + i * 60));
  const slider = (text: string, top = 200): Label => ({ text, role: "slider", box: [0, top, 1000, top + 50], tappable: true });
  const drag = (target = 1) => step({ action: "slide", target, say: "दाईं तरफ़ खिसकाइए।" });
  fake.replies = [wish({ setting: "torch" }), drag(), drag(), drag()];
  await session.handle(speak({ device: device(), screen: settings(slider("Brightness, 50%"), ...others) }));
  await session.handle(changed(settings(slider("Brightness, 62%"), ...others)));
  expect(says()).toHaveLength(2);
  expect(says().at(-1)).toMatchObject({ again: false });
  expect(lastAsked()).toContain("from Brightness, 50% to Brightness, 62%");
  await session.handle(changed(settings(slider("Brightness, 62%"), ...others)));
  expect(sent.at(-1)).toMatchObject({ type: "wait", target: 1 });
});

test("two sliders whose names differ only in a number are not taken for each other", async () => {
  const slider = (sim: number, percent: number): Label => ({ text: `SIM ${sim}, ${percent}%`, role: "slider", box: [0, 100 + sim * 100, 1000, 150 + sim * 100], tappable: true });
  const page = (one: number, two: number) => settings(slider(1, one), slider(2, two), label("Vibrate", 600), label("Tune", 700));
  const drag = step({ action: "slide", target: 2, say: "दाईं तरफ़ खिसकाइए।" });
  fake.replies = [wish({ setting: "torch" }), drag, drag, drag];
  await session.handle(speak({ device: device(), screen: page(10, 50) }));
  await session.handle(changed(page(30, 50)));
  expect(sent.at(-1)).toMatchObject({ type: "wait" }); // They moved the other one.
  await session.handle(changed(page(30, 70)));
  expect(lastAsked()).toContain("from SIM 2, 50% to SIM 2, 70%");
});

test("changes are counted from what they asked, also after they say something in between", async () => {
  fake.replies = [wish({ setting: "font_size" }), step({ target: 1 }), wish({ only_going_on: true }), step({ target: 1 })];
  await session.handle(speak({ device: device() }));
  await session.handle(changed(settings(fontSlider(1)), state()));
  await session.handle(speak({ device: device({ state: state({ fontScale: 1.3 }) }), screen: settings(fontSlider(1.3)) }));
  expect(lastAsked()).toContain("fontScale changed from 1.0 to 1.3");
  expect(lastAsked()).toContain("<setting_guide");
});

test("asked for more of the same, it stays on the page", async () => {
  fake.replies = [wish({ setting: "font_size" }), step({ kind: "ask", action: "other", say: "और बड़ा करना है?" }), wish({ setting: "font_size" }), step({ target: 1 })];
  await session.handle(speak({ device: device() }));
  await session.handle(changed(settings(fontSlider(1.15)), state({ fontScale: 1.15 })));
  await session.handle(speak({ device: device({ state: state({ fontScale: 1.15 }) }), screen: settings(fontSlider(1.15)) }));
  expect(understood()).not.toHaveProperty("openSetting");
  expect(says().at(-1)).toMatchObject({ target: 1 });
  expect(lastAsked()).toContain("nothing yet"); // This is a new wish, so it counts from here.
});

test("remembers nothing about the phone after the task", async () => {
  fake.replies = [wish({ setting: "font_size" }), step({ kind: "done", action: "other", say: "हो गया।" }), openApp, step()];
  await session.handle(speak({ device: device() }));
  await session.handle(changed(settings(fontSlider(1.3)), state({ fontScale: 1.3 })));
  expect(says().at(-1)).toMatchObject({ done: true });
  await session.handle(speak());
  expect(lastAsked()).not.toContain("<device>");
  expect(lastAsked()).not.toContain("<setting_guide");
});
