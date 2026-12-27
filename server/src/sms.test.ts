import { afterEach, beforeEach, expect, test } from "bun:test";
import { config } from "./config.ts";
import { fake, request, resetFake, step } from "./fake-sarvam.ts";
import type { Label, Screen, ServerMessage } from "./protocol.ts";
import { Session } from "./session.ts";
import { explainMessage } from "./sms.ts";

const { checkTimeoutMs } = config;
beforeEach(resetFake);
afterEach(() => void (config.checkTimeoutMs = checkTimeoutMs));

/** A fraud is answered without waiting for the explanation. Without this, that request would take the next test's reply. */
afterEach(async () => {
  for (let i = 0; i < 100 && fake.checked.length > fake.asked.length; i++) await Bun.sleep(1);
});

const never = new AbortController().signal;
const about = (message: string, sender = "") => explainMessage(message, sender, never);

const OTP = "ओटीपी किसी को मत बताइए।";
const ASK_FAMILY = "कुछ भी करने से पहले घर में किसी से पूछ लीजिए।";
const EXPLAINED = "बिजली के पैसे कटे।";

test("explains a message without warning signs as before (without redundant Mayura translate)", async () => {
  fake.replies = [EXPLAINED];
  expect(await about("Rs 2,500 debited")).toEqual({ verdict: "clear", say: `${EXPLAINED} ${OTP}` });
  expect(fake.translateCalls).toBe(0);
});

test("warns about a likely fraud, and repeats nothing of it", async () => {
  fake.replies = ["आपने कार जीती है।"];
  fake.prism = { scam: 0.92, trick: "prize" };
  const { verdict, say } = await about("You won a car! http://car.example");
  expect(verdict).toBe("fraud");
  expect(say).toStartWith("सावधान! यह मैसेज धोखा लगता है। ऐसे मैसेज पैसे या इनाम का लालच");
  expect(say).toEndWith(OTP);
  expect(say).not.toContain("कार जीती");
});

test("warns about a fraud even when it cannot be explained", async () => {
  fake.replies = [400];
  fake.prism = { scam: 0.92, trick: "other" };
  expect((await about("Send me money")).verdict).toBe("fraud");
});

test.each([0.1, 0.4, 0.79])("a scam probability of %d is explained, with the advice to ask the family", async (scam) => {
  fake.replies = [EXPLAINED];
  fake.prism = { scam, trick: "blocked" };
  expect(await about("Not you? Call us.")).toEqual({ verdict: "unsure", say: `${EXPLAINED} ${ASK_FAMILY} ${OTP}` });
});

test("is unsure when Prism fails", async () => {
  fake.replies = [EXPLAINED];
  fake.prism = 422;
  expect(await about("Rs 2,500 debited")).toEqual({ verdict: "unsure", say: `${EXPLAINED} ${ASK_FAMILY} ${OTP}` });
});

test("does not wait long for Prism", async () => {
  config.checkTimeoutMs = 50;
  fake.replies = [EXPLAINED];
  fake.beforePrism = () => Bun.sleep(1_000);
  const started = performance.now();
  expect((await about("Rs 2,500 debited")).verdict).toBe("unsure");
  expect(performance.now() - started).toBeLessThan(500);
});

test("stops when the person stops", async () => {
  const stop = new AbortController();
  fake.beforePrism = async () => stop.abort();
  fake.replies = [EXPLAINED];
  await expect(explainMessage("Rs 2,500 debited", "", stop.signal)).rejects.toThrow();
});

test("Prism reads Hindi messages in English, and the sender if there is one", async () => {
  fake.replies = [EXPLAINED, EXPLAINED];
  await about("आपका बिल 1,240 रुपये है।", "AD-POWERC");
  await about("Your bill is Rs 1,240.");
  expect(fake.checked).toEqual([
    { sender: "AD-POWERC", message: "In English: आपका बिल 1,240 रुपये है।" },
    { message: "Your bill is Rs 1,240." },
  ]);
});

// --- On the phone ---

const item = (text: string, box: Label["box"], tappable = false): Label => ({ text, role: "text", box, tappable });
const chat: Screen = {
  app: "com.google.android.apps.messaging", appName: "Messages", title: "Messages",
  labels: [item("Back", [0, 61, 115, 113], true), item("+91 90000 00000", [130, 64, 600, 110]), item("Your account is blocked", [28, 500, 880, 640])],
};

/** What the phone is told at the end when they ask about the message in [chat]. */
async function askAboutIt(): Promise<ServerMessage | undefined> {
  const sent: ServerMessage[] = [];
  const wish = request({ goal: "Explain the message", call: "none", who: "", is_about_person: false });
  // The explanation is asked for while the check still runs, so its reply comes last.
  fake.replies = [wish, step({ kind: "explain_message", action: "other", target: 3, say: "" }), EXPLAINED];
  await new Session((message) => sent.push(message)).handle({ type: "speak", audio: "", names: [], openable: [], screen: chat });
  return sent.at(-1);
}

test("a fraud ends the task and offers to phone the family", async () => {
  fake.prism = { scam: 0.92, trick: "blocked" };
  expect(await askAboutIt()).toMatchObject({ type: "say", done: true, callHome: true, say: expect.stringContaining("धोखा") });
  expect(fake.checked).toEqual([{ sender: "+91 90000 00000", message: "Your account is blocked" }]);
});

test("an ordinary message ends the task without that offer", async () => {
  expect(await askAboutIt()).toMatchObject({ type: "say", done: true, callHome: false, say: `${EXPLAINED} ${OTP}` });
});
