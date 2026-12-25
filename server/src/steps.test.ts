import { beforeEach, expect, test } from "bun:test";
import { fake, resetFake, step } from "./fake-sarvam.ts";
import type { Label, Screen } from "./protocol.ts";
import { decide, type Question, reachesSomebodyElse } from "./steps.ts";

beforeEach(resetFake);

const label = (text: string, box: Label["box"], more = ""): Label => ({ text, more, role: "button", box, tappable: true });

/** A chat with [title], and what stands under the title. */
const chat = (title: string, under = "online"): Screen => ({
  app: "com.whatsapp", appName: "WhatsApp", title: "WhatsApp",
  labels: [
    label("Back", [0, 40, 100, 90]),
    label(title, [110, 40, 600, 90], under),
    label("Video call", [610, 40, 725, 90]),
    label("Voice call", [740, 40, 855, 90]),
    { ...label("Message", [150, 920, 560, 975]), role: "input" },
  ],
});
const VIDEO_CALL = 3;

const people = [{ name: "Ashu", alsoCalled: ["पोता"] }, { name: "Priya" }];
const about = (screen: Screen, more: Partial<Question> = {}): Question => ({
  turns: [{ who: "user", text: "आशु को वीडियो कॉल करना है" }], screen, people, callOnly: "Ashu", ...more,
});
const signal = new AbortController().signal;
const press = (who: string, more: object = {}) => step({ target: VIDEO_CALL, call_reaches: [who], reaches_right: true, starts_call: true, ...more });

test("points to the call button in the right chat", async () => {
  fake.replies = [press("Ashu")];
  expect(await decide(about(chat("Ashu")), signal)).toMatchObject({ target: VIDEO_CALL, startsCall: true });
  expect(fake.asked).toHaveLength(1);
});

test.each([
  ["a group, by its members", chat("Sharma Parivar", "Ashu, Priya, You"), "Sharma Parivar"],
  ["a group, by its hint", chat("Sharma Parivar", "tap here for group info"), "Sharma Parivar"],
  ["another saved person", chat("Priya Didi"), "Priya Didi"],
])("never lets a call go to %s, even if the model is sure", async (_, screen, title) => {
  expect(reachesSomebodyElse(about(screen))).toBe(title);
  // It claims twice that this is Ashu, and that the button starts no call.
  fake.replies = [press("Ashu", { starts_call: false }), press("Ashu", { starts_call: false })];
  const decision = await decide(about(screen), signal);
  expect(decision).toMatchObject({ action: "back", target: 1, startsCall: false });
  expect(fake.asked[1]).toContain(title);
});

test.each([
  ["the name they say", chat("Ashu")],
  ["a longer name", chat("Ashu Sharma ❤️", "last seen today at 5:30 PM")],
  ["last seen with commas", chat("Ashu", "last seen Mon, 12 Dec, 5:30 PM")],
  ["another word for the same person", chat("पोता")],
  ["a name nobody saved", chat("Golu")],
])("does not stand in the way of %s", (_, screen) => {
  expect(reachesSomebodyElse(about(screen))).toBe("");
});

test("trusts the chat that was opened by number, whatever its title", () => {
  const opened = { name: "Ashu", appeared: ["Back", "Priya ka Ashu", "Video call"] };
  expect(reachesSomebodyElse(about(chat("Priya ka Ashu"), { opened }))).toBe("");
  // "Back" and "Video call" appeared too, but they are in every chat.
  expect(reachesSomebodyElse(about(chat("Priya"), { opened }))).toBe("Priya");
});

test.each([
  ["Video call", true], ["Voice call", true], ["Call", true], ["Call Ashu", true], ["Start video call", true], ["वीडियो कॉल", true], ["कॉल करें", true],
  ["Calls", false], ["Call info", false], ["End call", false], ["Add call", false], ["Call history", false], ["Ashu", false],
])("%s starts a call: %p", async (text, starts) => {
  const screen = chat("Ashu");
  screen.labels[VIDEO_CALL - 1]!.text = text;
  fake.replies = [press("Ashu", { starts_call: false })];
  expect((await decide(about(screen), signal)).startsCall).toBe(starts);
});

test("asks again when a reply is of no use, but only once", async () => {
  fake.replies = ["not JSON", press("Ashu")];
  expect((await decide(about(chat("Ashu")), signal)).target).toBe(VIDEO_CALL);
  fake.replies = [step({ say: "" }), step({ kind: "explain_message" })];
  await expect(decide(about(chat("Ashu")), signal)).rejects.toThrow("did not point at a message");
});

test("tries again when Sarvam has a hiccup", async () => {
  fake.replies = [500, press("Ashu")];
  expect((await decide(about(chat("Ashu")), signal)).target).toBe(VIDEO_CALL);
});

const LINK = "http://kyc-update.example";
const message = (app: string, link: Partial<Label> = {}): Screen => ({
  app, appName: "", title: "", labels: [{ ...label(LINK, [30, 600, 880, 640]), ...link }],
});

test("explains the whole message, not only the link in it", async () => {
  const screen = message("com.google.android.apps.messaging");
  screen.labels.push(label(`Your KYC has expired. Update now: ${LINK}`, [30, 500, 880, 640]));
  fake.replies = [step({ kind: "explain_message", action: "other", target: 1, say: "" })];
  expect(await decide({ ...about(screen), callOnly: "" }, signal)).toMatchObject({ kind: "explain_message", target: 2 });
});

test("never points to a link in a message", async () => {
  fake.replies = [step({ target: 1, say: "लिंक दबाइए।" })];
  const decision = await decide(about(message("com.whatsapp"), { callOnly: "" }), signal);
  expect(decision).toMatchObject({ kind: "cannot_help", target: 0 });
  expect(decision.say).toContain("मत खोलिए");
});

test.each([
  ["a page in a browser", message("com.android.chrome")],
  ["the place where an address is typed", message("com.example.search", { role: "input" })],
  ["a chat whose last message has a link", message("com.whatsapp", { text: "Priya", more: LINK })],
])("still points to %s", async (_, screen) => {
  fake.replies = [step({ target: 1 })];
  expect(await decide(about(screen, { callOnly: "" }), signal)).toMatchObject({ kind: "step", target: 1 });
});

test.each([
  ["points at nothing", { target: 0 }],
  ["points at the title", { target: 2 }],
  ["points at an icon without a name", { target: 6 }],
  ["swipes", { target: 0, action: "swipe" }],
])("in a group, a step that %s but talks about calling is not said", async (_, more) => {
  const screen = chat("Sharma Parivar", "Ashu, Priya, You");
  screen.labels.push(label("", [870, 40, 990, 90]));
  screen.screenshot = "QUJD";
  const reply = step({ say: "ऊपर कैमरे वाला निशान दबाइए।", starts_call: false, ...more });
  fake.replies = [reply, reply];
  expect(await decide(about(screen), signal)).toMatchObject({ action: "back", target: 1, startsCall: false });
});

test.each([
  ["the Back button", step({ target: 1 })],
  ["the phone's home", step({ target: 0, action: "home" })],
])("in a group, leaving with %s is fine at once", async (_, reply) => {
  fake.replies = [reply];
  expect(await decide(about(chat("Sharma Parivar", "Ashu, Priya, You")), signal)).toMatchObject({ kind: "step", say: reply.say });
  expect(fake.asked).toHaveLength(1);
});

test("a call that rings a group by mistake can be ended", async () => {
  const screen = chat("Sharma Parivar", "Ashu, Priya, You");
  screen.labels.push(label("End call", [600, 880, 750, 950]));
  fake.replies = [step({ target: 6 })];
  expect(await decide(about(screen), signal)).toMatchObject({ target: 6 });
});
