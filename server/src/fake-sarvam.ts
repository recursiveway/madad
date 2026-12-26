// A stand-in for Sarvam, for tests. It answers over HTTP with whatever the test lined up, and costs nothing.
import { config } from "./config.ts";

export const fake = {
  /** What speech to text hears next. */
  heard: "आशु को वीडियो कॉल करना है",
  /** Replies of the chat models, in order. A number is an HTTP error, a string is sent as it is. */
  replies: [] as (object | string | number)[],
  /** The bodies that the chat models got. */
  asked: [] as string[],
  /** What Prism says about a message: how likely it is a scam, and its trick. A number is an HTTP error. */
  prism: { scam: 0.01, trick: "other" } as { scam: number; trick: string } | number,
  /** What Prism was asked about. */
  checked: [] as object[],
  /** Called before Prism answers, for example to be slow. */
  beforePrism: async () => {},
  /** What Document AI reads on a photo, in each of its two modes. */
  page: { printed: [{ text: "Bill 1,240.00" }], mixed: [{ text: "Bill 1240" }] } as Record<string, object[]>,
  /** Called before each chat reply, for example to be slow. */
  before: async () => {},
};

const server = Bun.serve({
  port: 0,
  routes: {
    "/speech-to-text": () => Response.json({ transcript: fake.heard }),
    "/text-to-speech": () => Response.json({ audios: ["QUJD"] }),
    "/translate": async (req) => {
      const { input, target_language_code } = (await req.json()) as { input: string; target_language_code: string };
      return Response.json({ translated_text: target_language_code === "en-IN" ? `In English: ${input}` : input });
    },
    "/systemone": async (req) => {
      fake.checked.push(((await req.json()) as { state: object }).state);
      await fake.beforePrism();
      if (typeof fake.prism === "number") return new Response("no", { status: fake.prism });
      const { scam, trick } = fake.prism;
      const kind = { choice: scam > 0.5 ? "scam" : "money", probabilities: { scam, money: 1 - scam } };
      return Response.json({ answers: { kind, trick: { choice: trick, probabilities: { [trick]: 0.9 } } } });
    },
    "/doc-ai/v1/job/parse": async (req) => Response.json({ job_id: (await req.formData()).get("content_type"), status: "pending" }),
    "/doc-ai/v1/job/:id/status": () => Response.json({ status: "completed" }),
    "/doc-ai/v1/job/:id/results": (req) => Response.json({ documents: [{ pages: [{ blocks: fake.page[req.params.id] }] }] }),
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
  fake.prism = { scam: 0.01, trick: "other" };
  fake.checked = [];
  fake.beforePrism = async () => {};
  fake.page = { printed: [{ text: "Bill 1,240.00" }], mixed: [{ text: "Bill 1240" }] };
}

/** What the model says about a request. */
export const request = (changes: object = {}) => ({
  only_going_on: false, goal: "Video call Ashu", call: "video", who: "आशु", is_group: false, is_about_person: true, is_about_paper: false,
  setting: "", app_name: "", say: "ठीक है।",
  ...changes,
});

/** What the model says about a screen. */
export const step = (changes: object = {}) => ({
  call_reaches: [], reaches_right: false, note: "", kind: "step", action: "tap", target: 0, starts_call: false, say: "यह दबाइए।",
  ...changes,
});
