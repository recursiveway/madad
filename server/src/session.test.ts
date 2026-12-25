import { beforeEach, expect, test } from "bun:test";
import { fake, request, resetFake, step } from "./fake-sarvam.ts";
import type { ClientMessage, Label, Screen, ServerMessage } from "./protocol.ts";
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
