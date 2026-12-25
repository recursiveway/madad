// A stand-in for Sarvam, for tests. It answers over HTTP with whatever the test lined up, and costs nothing.
import { config } from "./config.ts";

export const fake = {
  /** What speech to text hears next. */
  heard: "आशु को वीडियो कॉल करना है",
  /** Replies of the chat models, in order. A number is an HTTP error, a string is sent as it is. */
  replies: [] as (object | string | number)[],
  /** The bodies that the chat models got. */
  asked: [] as string[],
  /** Called before each chat reply, for example to be slow. */
  before: async () => {},
};

const server = Bun.serve({
  port: 0,
  routes: {
    "/speech-to-text": () => Response.json({ transcript: fake.heard }),
    "/text-to-speech": () => Response.json({ audios: ["QUJD"] }),
    "/translate": async (req) => Response.json({ translated_text: ((await req.json()) as { input: string }).input }),
    "/chat/completions": async (req) => {
      fake.asked.push(await req.text());
      await fake.before();
      const reply = fake.replies.shift();
      if (reply === undefined) return new Response("The test lined up no reply", { status: 400 });
      if (typeof reply === "number") return new Response("no", { status: reply });
      const content = typeof reply === "string" ? reply : JSON.stringify(reply);
      return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
    },
  },
});
server.unref();

export const fakeUrl = server.url.origin;
config.sarvam.baseUrl = config.tokenFactory.baseUrl = fakeUrl;

export function resetFake(): void {
  fake.heard = "आशु को वीडियो कॉल करना है";
  fake.replies = [];
  fake.asked = [];
  fake.before = async () => {};
}

/** What the model says about a request. */
export const request = (changes: object = {}) => ({
  only_going_on: false, goal: "Video call Ashu", call: "video", who: "आशु", is_group: false, is_about_person: true, say: "ठीक है।",
  ...changes,
});

/** What the model says about a screen. */
export const step = (changes: object = {}) => ({
  call_reaches: [], reaches_right: false, note: "", kind: "step", action: "tap", target: 0, starts_call: false, say: "यह दबाइए।",
  ...changes,
});
