// A stand-in for Sarvam, for tests. It answers over HTTP with whatever the test lined up, and costs nothing.
import { config } from "./config.ts";

export const fake = {
  /** What speech to text hears next. */
  heard: "आशु को वीडियो कॉल करना है",
  /** What it hears instead if it was given certain words to listen for. A number is an HTTP error. */
  hearsFor: null as ((keyterms: string[]) => string | number | undefined) | null,
  /** The words to listen for, of each request. */
  listenedFor: [] as string[][],
  /** Replies of the chat models, in order. A number is an HTTP error, a string is sent as it is. */
  replies: [] as (object | string | number)[],
  /** The bodies that the chat models got. */
  asked: [] as string[],
  /** What Prism says about a message: how likely it is a scam, and its trick. A number is an HTTP error. */
  prism: { scam: 0.01, trick: "other" } as { scam: number; trick: string } | number,
  /** What Prism was asked about. */
  checked: [] as object[],
  /** How likely Prism finds it that a request goes on with an earlier one. A number above 1 is an HTTP error. */
  goesOn: 0,
  /** The states that Prism got for that. */
  linked: [] as object[],
  /**
   * What Prism says for the action confirmation gate ("gate" question).
   * Defaults to irreversible_commit (0.9) so risky buttons ask unless a test sets intermediate/continuation.
   * A number is an HTTP error.
   */
  gate: { choice: "irreversible_commit", probabilities: { irreversible_commit: 0.9, intermediate_step: 0.05, already_confirmed_continuation: 0.03, user_preference_choice: 0.02 } } as
    | { choice: string; probabilities: Record<string, number> }
    | number,
  /** The states that Prism got for action-gate checks. */
  gated: [] as object[],
  /**
   * What the model says about words that an app needs, and about where these are in a message. They are asked for beside
   * the other questions, so they are not in `replies`. A number is an HTTP error.
   */
  errand: {} as object | number,
  found: {} as object | number,
  /** The bodies that the model got for these two. */
  planned: [] as string[],
  /** Called before Prism answers, for example to be slow. */
  beforePrism: async () => {},
  /** What Document AI reads on a photo, in each of its two modes. */
  page: { printed: [{ text: "Bill 1,240.00" }], mixed: [{ text: "Bill 1240" }] } as Record<string, object[]>,
  /** The languages that it was told to read in. */
  pageLanguages: [] as string[],
  /** How many times /text-to-speech and /translate were called. */
  ttsCalls: 0,
  translateCalls: 0,
  /** Called before each chat reply, for example to be slow. */
  before: async () => {},
};

const NO_ERRAND = { goal: "", app_name: "", words: "", in_message: false, message_app: "", wants_to_copy: false };

const server = Bun.serve({
  port: 0,
  routes: {
    "/speech-to-text": async (req) => {
      const keyterms = JSON.parse(String((await req.formData()).get("keyterms"))) as string[];
      fake.listenedFor.push(keyterms);
      const heard = fake.hearsFor?.(keyterms) ?? fake.heard;
      return typeof heard === "number" ? new Response("no", { status: heard }) : Response.json({ transcript: heard });
    },
    "/text-to-speech": () => {
      fake.ttsCalls++;
      return Response.json({ audios: ["QUJD"] });
    },
    "/translate": async (req) => {
      fake.translateCalls++;
      const { input, target_language_code } = (await req.json()) as { input: string; target_language_code: string };
      return Response.json({ translated_text: target_language_code === "en-IN" ? `In English: ${input}` : input });
    },
    "/systemone": async (req) => {
      const { state, questions } = (await req.json()) as { state: object; questions: object };
      if ("link" in questions) {
        fake.linked.push(state);
        await fake.beforePrism();
        if (fake.goesOn > 1) return new Response("no", { status: fake.goesOn });
        const probabilities = { goes_on: fake.goesOn, new_wish: 1 - fake.goesOn };
        return Response.json({ answers: { link: { choice: fake.goesOn > 0.5 ? "goes_on" : "new_wish", probabilities } } });
      }
      if ("gate" in questions) {
        fake.gated.push(state);
        await fake.beforePrism();
        if (typeof fake.gate === "number") return new Response("no", { status: fake.gate });
        return Response.json({ answers: { gate: fake.gate } });
      }
      fake.checked.push(state);
      await fake.beforePrism();
      if (typeof fake.prism === "number") return new Response("no", { status: fake.prism });
      const { scam, trick } = fake.prism;
      const kind = { choice: scam > 0.5 ? "scam" : "money", probabilities: { scam, money: 1 - scam } };
      return Response.json({ answers: { kind, trick: { choice: trick, probabilities: { [trick]: 0.9 } } } });
    },
    "/doc-ai/v1/job/parse": async (req) => {
      const form = await req.formData();
      fake.pageLanguages.push(String(form.get("language")));
      const isHalf = (await (form.get("file") as File).text()).startsWith("half");
      return Response.json({ job_id: `${form.get("content_type")}${isHalf ? "-half" : ""}`, status: "pending" });
    },
    "/doc-ai/v1/job/:id/status": () => Response.json({ status: "completed" }),
    "/doc-ai/v1/job/:id/results": (req) => Response.json({ documents: [{ pages: [{ blocks: fake.page[req.params.id] }] }] }),
    "/chat/completions": async (req) => {
      const body = await req.text();
      const schema = /"json_schema":\{"name":"(errand|found_words)"/.exec(body)?.[1];
      if (schema) {
        fake.planned.push(body);
        const answer = schema === "errand" ? fake.errand : fake.found;
        if (typeof answer === "number") return new Response("no", { status: answer });
        const full = schema === "errand" ? { ...NO_ERRAND, ...answer } : { item: 0, words: "", ...answer };
        return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(full) } }] });
      }
      fake.asked.push(body);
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
  fake.hearsFor = null;
  fake.listenedFor = [];
  fake.replies = [];
  fake.asked = [];
  fake.before = async () => {};
  fake.prism = { scam: 0.01, trick: "other" };
  fake.checked = [];
  fake.goesOn = 0;
  fake.linked = [];
  fake.gate = { choice: "irreversible_commit", probabilities: { irreversible_commit: 0.9, intermediate_step: 0.05, already_confirmed_continuation: 0.03, user_preference_choice: 0.02 } };
  fake.gated = [];
  fake.errand = {};
  fake.found = {};
  fake.planned = [];
  fake.beforePrism = async () => {};
  fake.page = { printed: [{ text: "Bill 1,240.00" }], mixed: [{ text: "Bill 1240" }] };
  fake.pageLanguages = [];
  fake.ttsCalls = 0;
  fake.translateCalls = 0;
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
