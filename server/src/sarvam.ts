import { config } from "./config.ts";

export class ApiError extends Error {
  constructor(path: string, readonly status: number, body: string) {
    super(`${path} returned ${status}: ${body.slice(0, 500)}`);
  }
}

/** The model answered, but not with something that can be used. */
export class BadReply extends Error {}

/** Asks again once if the reply cannot be used. The same question often gets a good answer the second time. */
export async function askTwice<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof BadReply)) throw error;
    console.log(`  ${error.message.slice(0, 200)}, so asking again`);
    return ask();
  }
}

const RETRY_ONCE = new Set([429, 500, 502, 503, 504]);

async function post<T>(
  api: { baseUrl: string; key: string },
  path: string,
  body: FormData | object,
  signal: AbortSignal,
  timeoutMs = 8_000,
): Promise<T> {
  const headers: Record<string, string> = { "api-subscription-key": api.key };
  const isForm = body instanceof FormData;
  if (!isForm) headers["Content-Type"] = "application/json";

  for (let attempt = 0; ; attempt++) {
    const started = performance.now();
    let res: Response;
    try {
      res = await fetch(api.baseUrl + path, {
        method: "POST",
        headers,
        body: isForm ? body : JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
      console.log(`  ${path} ${res.status} ${Math.round(performance.now() - started)}ms`);
      if (res.ok) return (await res.json()) as T;
    } catch (error) {
      // Too slow, or the connection broke. These calls usually take under a second, so a new try is quicker.
      if (signal.aborted || attempt > 0) throw error;
      console.log(`  ${path} failed after ${Math.round(performance.now() - started)}ms, so trying again`);
      continue;
    }

    const text = await res.text();
    if (attempt === 0 && RETRY_ONCE.has(res.status)) {
      await Bun.sleep(600);
      signal.throwIfAborted();
      continue;
    }
    throw new ApiError(path, res.status, text);
  }
}

/** Speech to text. The REST endpoint takes up to 30 seconds of audio. */
export async function transcribe(wav: Uint8Array<ArrayBuffer>, names: string[], signal: AbortSignal): Promise<string> {
  const form = new FormData();
  form.set("file", new File([wav], "request.wav", { type: "audio/wav" }));
  form.set("model", config.sttModel);
  // codemix keeps English words such as "video call" in English, matching the labels on screen.
  form.set("mode", "codemix");
  form.set("language_code", "hi-IN");
  // Family names are what the model is most likely to mishear.
  // Names come from the phone's contacts. Sarvam rejects the whole request for a comma in one, or if one comes twice.
  const plain = (name: string) => name.replace(/[^\p{L}\p{M}\p{N}.'-]+/gu, " ").trim();
  const terms = ["WhatsApp", ...names].map(plain).filter((term) => term && term.length <= 64);
  const keyterms = [...new Map(terms.map((term) => [term.toLowerCase(), term])).values()];
  form.set("keyterms", JSON.stringify(keyterms.slice(0, 50)));

  const res = await post<{ transcript: string }>(config.sarvam, "/speech-to-text", form, signal);
  return res.transcript.trim();
}

/** Text to speech. Returns a base64 WAV. */
export async function synthesize(text: string, signal: AbortSignal): Promise<string> {
  const res = await post<{ audios: string[] }>(
    config.sarvam,
    "/text-to-speech",
    {
      text: text.slice(0, 2500),
      language_code: "hi-IN",
      model: config.ttsModel,
      speaker: config.ttsSpeaker,
      pace: config.ttsPace,
      output_audio_codec: "wav",
    },
    signal,
  );
  const audio = res.audios[0];
  if (!audio) throw new Error("/text-to-speech returned no audio");
  return audio;
}

const MAYURA_LIMIT = 1000;

export const isHindi = (text: string) => /[\u0900-\u097F]/.test(text);

/** English to everyday Hindi. */
export const translateToHindi = (text: string, signal: AbortSignal) =>
  translate(text, { source_language_code: "en-IN", target_language_code: "hi-IN", mode: "modern-colloquial" }, signal);

export const translateToEnglish = (text: string, signal: AbortSignal) =>
  translate(text, { source_language_code: "hi-IN", target_language_code: "en-IN", mode: "formal" }, signal);

/** Mayura takes at most 1,000 characters at a time. */
async function translate(text: string, how: object, signal: AbortSignal): Promise<string> {
  const chunks: string[] = [];
  for (let rest = text.trim(); rest; ) {
    let end = rest.length;
    if (end > MAYURA_LIMIT) {
      const space = rest.lastIndexOf(" ", MAYURA_LIMIT);
      end = space > 0 ? space : MAYURA_LIMIT;
    }
    chunks.push(rest.slice(0, end));
    rest = rest.slice(end).trim();
  }

  const parts = await Promise.all(
    chunks.map((input) =>
      post<{ translated_text: string }>(
        config.sarvam,
        "/translate",
        { input, model: config.translateModel, ...how },
        signal,
      ),
    ),
  );
  return parts.map((p) => p.translated_text).join(" ");
}

interface ChatOptions {
  model: string;
  system: string;
  user: string;
  /** Base64 JPEG. Token Factory only accepts images inline. */
  image?: string;
  schema?: { name: string; schema: object };
  maxTokens: number;
  signal: AbortSignal;
}

/** One chat completion on Token Factory. Returns the text of the reply. */
export async function chat(o: ChatOptions): Promise<string> {
  const body: Record<string, unknown> = {
    model: o.model,
    messages: [
      { role: "system", content: o.system },
      {
        role: "user",
        content: o.image
          ? [
              { type: "text", text: o.user },
              { type: "image_url", image_url: { url: `data:image/jpeg;base64,${o.image}` } },
            ]
          : o.user,
      },
    ],
    temperature: 0.2,
    max_tokens: o.maxTokens,
  };
  // Each model turns reasoning off in its own way. gemma4 only reasons if this field is sent.
  // qwen38-27b puts its JSON in the wrong place unless reasoning is off.
  if (o.model.startsWith("qwen")) {
    body.reasoning_effort = "none";
  } else if (!o.model.startsWith("gemma")) {
    body.reasoning_effort = config.reasoningEffort === "null" ? null : config.reasoningEffort;
  }
  if (o.schema) {
    body.response_format = { type: "json_schema", json_schema: { ...o.schema, strict: true } };
  }

  const res = await post<{
    choices: { finish_reason: string; message: { content: string | null } }[];
  }>(config.tokenFactory, "/chat/completions", body, o.signal, 10_000);

  const choice = res.choices[0];
  const content = choice?.message.content?.trim();
  if (!content) throw new BadReply(`${o.model} returned no text (finish_reason: ${choice?.finish_reason})`);
  return content;
}

/** The same for a reply that must be JSON. */
export async function chatJson(o: ChatOptions & { schema: object }): Promise<Record<string, unknown>> {
  const reply = await chat(o);
  try {
    return JSON.parse(reply);
  } catch {
    throw new BadReply(`${o.model} did not reply with JSON: ${reply}`);
  }
}

/** A question with a fixed set of answers. Each one is described by when it applies. */
export interface Choice {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
}

interface Chosen<Option extends string> {
  /** The most likely one. */
  choice: Option;
  probabilities: Partial<Record<Option, number>>;
}

/** Asks Sarvam Prism, which writes no text. It gives a probability for every answer to every question. */
export async function classify<Q extends Record<string, Choice>>(
  state: object,
  questions: Q,
  signal: AbortSignal,
): Promise<{ [K in keyof Q]: Chosen<keyof Q[K]["criteria"] & string> }> {
  const body = { model: config.decisionModel, state, questions };
  const { answers } = await post<{ answers?: Record<string, Partial<Chosen<string>>> }>(config.tokenFactory, "/systemone", body, signal);
  for (const id of Object.keys(questions)) {
    const answer = answers?.[id];
    if (!answer?.choice || !answer.probabilities) throw new BadReply(`${config.decisionModel} did not answer "${id}"`);
  }
  return answers as never;
}
