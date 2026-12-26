import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { fake, fakeUrl, request, resetFake, step } from "./fake-sarvam.ts";
import type { ServerMessage } from "./protocol.ts";

const PORT = 3987;
const address = `localhost:${PORT}`;
const headers = { Authorization: "Bearer secret" };
let server: Bun.Subprocess;

beforeAll(async () => {
  server = Bun.spawn(["bun", `${import.meta.dir}/index.ts`], {
    env: {
      ...process.env, PORT: String(PORT), MADAD_PASSWORD: "secret", SARVAM_API_KEY: "none",
      SARVAM_BASE_URL: fakeUrl, TOKEN_FACTORY_BASE_URL: fakeUrl, RECORD: "",
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://${address}/health`).then((res) => res.ok, () => false)) return;
    await Bun.sleep(50);
  }
  throw new Error("The server did not start");
});
afterAll(() => server.kill());
beforeEach(resetFake);

test("needs the password", async () => {
  const tts = (more: object) => fetch(`http://${address}/api/tts`, { method: "POST", body: '{"text":"नमस्ते"}', ...more });
  expect((await tts({})).status).toBe(401);
  expect((await tts({ headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
  expect((await tts({ headers })).status).toBe(200);
  expect((await fetch(`http://${address}/ws`)).status).toBe(401);
  // A hosting service checks /health without a password. Setup sends one, and must learn if it is wrong.
  expect((await fetch(`http://${address}/health`)).status).toBe(200);
  expect((await fetch(`http://${address}/health`, { headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
});

/** A phone, which collects what it gets. */
async function connect(task: string) {
  const got: ServerMessage[] = [];
  const socket = new WebSocket(`ws://${address}/ws?task=${task}`, { headers } as never);
  let news = Promise.withResolvers<void>();
  socket.onmessage = ({ data }) => {
    got.push(JSON.parse(String(data)));
    news.resolve();
    news = Promise.withResolvers();
  };
  await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)));
  return {
    got,
    send: (message: object) => socket.send(JSON.stringify(message)),
    drop: () => socket.close(),
    async until(type: string) {
      while (!got.some((message) => message.type === type)) await news.promise;
    },
  };
}

const screen = { app: "", appName: "", title: "", labels: [{ text: "Phone", role: "button", box: [0, 0, 9, 9], tappable: true }] };

test("sends nothing twice when an answer is ready before the phone asks for it again", async () => {
  const slow = Promise.withResolvers<void>();
  fake.replies = [request({ call: "none", who: "", is_about_person: false }), step()];
  fake.before = () => slow.promise;
  const question = { type: "speak", id: 1, audio: "", names: [], openable: [], screen };
  const first = await connect("t2");
  first.send(question);
  await first.until("heard");
  first.drop();

  const second = await connect("t2");
  slow.resolve();
  while (fake.asked.length < 2) await Bun.sleep(5);
  await Bun.sleep(50); // The whole answer is ready by now.
  second.send({ ...question, seen: 1 });
  await second.until("say");
  await Bun.sleep(50);
  expect(second.got.map(({ type }) => type)).toEqual(["understood", "say"]);
  second.send({ type: "stop" });
});

test("goes on with the task when the phone comes back", async () => {
  // The answer takes long enough for the connection to drop meanwhile.
  const slow = Promise.withResolvers<void>();
  fake.replies = [request({ call: "none", who: "", is_about_person: false }), step({ say: "फ़ोन दबाइए।" })];
  fake.before = async () => void (fake.replies.length === 1 && (await slow.promise));

  const question = { type: "speak", id: 1, audio: "", names: [], openable: [], screen };
  const first = await connect("t1");
  first.send(question);
  await first.until("heard");
  first.drop();

  const second = await connect("t1");
  second.send({ ...question, seen: first.got.length });
  slow.resolve();
  await second.until("say");
  expect([...first.got, ...second.got].map(({ type }) => type)).toEqual(["heard", "understood", "say"]);

  // Later screens belong to the same task too.
  fake.replies = [step({ say: "अब यह दबाइए।" })];
  second.send({ type: "screen", id: 2, why: "stuck", screen });
  while (second.got.at(-1)?.id !== 2) await Bun.sleep(5);
  expect(fake.asked.at(-1)).toContain("फ़ोन दबाइए।");

  // After "stop" nothing of it is left.
  second.send({ type: "stop" });
  second.drop();
  const third = await connect("t1");
  third.send({ type: "screen", id: 3, why: "changed", screen });
  await third.until("error");
  expect(third.got[0]).toMatchObject({ reason: "forgotten" });
});

test("takes a phone and its state for trying with curl, and any part of them can be missing", async () => {
  const post = (path: string, body: object) => fetch(`http://${address}/api/${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  fake.replies = [request({ call: "none", who: "", is_about_person: false, setting: "font_size" })];
  const understood = await post("understand", { request: "अक्षर बड़े करो", device: { availableSettings: ["display"] } });
  expect(await understood.json()).toMatchObject({ setting: "font_size", openSetting: "display", openApp: "" });

  fake.replies = [step({ target: 1 })];
  const about = { setting: "font_size", device: { info: { osSkin: "oneui" } }, initialState: { fontScale: 1 }, deviceState: { fontScale: 1.3 } };
  expect((await post("step", { request: "अक्षर बड़े करो", screen, ...about })).status).toBe(200);
  for (const text of ["Font size and style", "fontScale changed from 1.0 to 1.3"]) expect(fake.asked.at(-1)).toContain(text);
  expect(fake.asked.at(-1)).not.toMatch(/undefined|NaN/);
  expect((await post("step", { request: "अक्षर बड़े करो", screen, setting: "screen_lock" })).status).toBe(400);
});
