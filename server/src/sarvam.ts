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

interface Api {
  baseUrl: string;
  key: string;
}

const post = <T>(api: Api, path: string, body: FormData | object, signal: AbortSignal, timeoutMs?: number) =>
  send<T>(api, path, { method: "POST", body }, signal, timeoutMs);

async function send<T>(
  api: Api,
  path: string,
  { method, body, headers: more }: { method: "GET" | "POST"; body?: FormData | object; headers?: Record<string, string> },
  signal: AbortSignal,
  timeoutMs = 8_000,
): Promise<T> {
  const headers: Record<string, string> = { "api-subscription-key": api.key, ...more };
  const isForm = body instanceof FormData;
  if (body && !isForm) headers["Content-Type"] = "application/json";

  for (let attempt = 0; ; attempt++) {
    const started = performance.now();
    let res: Response;
    try {
      res = await fetch(api.baseUrl + path, {
        method,
        headers,
        body: isForm ? body : body && JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
      if (method === "POST") console.log(`  ${path} ${res.status} ${Math.round(performance.now() - started)}ms`);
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

/** What people say about their phone. The words on screen are English, and the rest is easily misheard. */
const PHONE_WORDS = [
  "Settings", "Brightness", "Font", "Text size", "Ringtone", "Volume", "Silent", "Wi-Fi", "Hotspot", "Bluetooth",
  "Alarm", "YouTube", "YouTube Music", "YT Music", "Spotify", "Instagram", "Reels", "Playlist", "Camera", "Gallery",
  "अक्षर", "आवाज़", "घंटी", "रोशनी", "सेटिंग्स", "अलार्म", "टाइमर",
];

/**
 * On noise, such as the sound of a call, the model can make up a sentence out of the words it was given to listen for:
 * "अक्षर, आवाज़, घंटी, रोशनी, Camera, Gallery, YouTube, ...". They come in any order, with a word of its own among them.
 * Nobody asks for something like that, and a real request has other words too.
 */
export function isKeytermEcho(text: string, keyterms: string[]): boolean {
  const plain = (words: string) => ` ${words.toLowerCase().normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()} `;
  const said = plain(text);
  let rest = said;
  let found = 0;
  // The longest first, so that "YouTube Music" is not taken for "YouTube".
  for (const term of keyterms.map(plain).sort((a, b) => b.length - a.length)) {
    if (term.trim() === "" || !rest.includes(term)) continue;
    found++;
    rest = rest.replaceAll(term, "  ");
  }
  const letters = (words: string) => words.replace(/\s+/g, "").length;
  const other = letters(rest) / Math.max(letters(said), 1);
  return found >= 6 ? other <= 0.25 : found >= 4 && other === 0;
}

/** Sarvam takes no more words to listen for in one request. */
const MAX_KEYTERMS = 50;

/**
 * Speech to text of a request. It listens for the [names] of the family, for words about the phone, and for as many
 * [contacts] as there is room for beside them.
 */
export async function transcribe(wav: Uint8Array<ArrayBuffer>, names: string[], signal: AbortSignal, contacts: string[] = []): Promise<string> {
  // Family names are what the model is most likely to mishear, so they come first.
  const family = keytermsOf(["WhatsApp", ...names]);
  const own = keytermsOf([...family, ...PHONE_WORDS]).slice(0, MAX_KEYTERMS);
  const known = new Set(own.map((term) => term.toLowerCase()));
  const others = keytermsOf(contacts).filter((name) => !known.has(name.toLowerCase())).slice(0, MAX_KEYTERMS - own.length);
  if (!others.length) return listen(wav, own, signal);
  try {
    return await listen(wav, [...own.slice(0, family.length), ...others, ...own.slice(family.length)], signal);
  } catch (error) {
    // One name that Sarvam does not like must not leave Madad deaf to everything.
    if (!(error instanceof ApiError) || error.status >= 500 || error.status === 429) throw error;
    console.warn(`  listening without the contacts, because of: ${error}`);
    return listen(wav, own, signal);
  }
}

/** Names can come from the phone's contacts. Sarvam rejects the whole request for a comma in one, or if one comes twice. */
function keytermsOf(words: string[]): string[] {
  const plain = words.map((word) => word.replace(/[^\p{L}\p{M}\p{N}.'-]+/gu, " ").trim()).filter((term) => term && term.length <= 64);
  return [...new Map(plain.map((term) => [term.toLowerCase(), term])).values()];
}

/** The REST endpoint takes up to 30 seconds of audio. Empty if nothing was said. */
async function listen(wav: Uint8Array<ArrayBuffer>, keyterms: string[], signal: AbortSignal): Promise<string> {
  const form = new FormData();
  form.set("file", new File([wav], "request.wav", { type: "audio/wav" }));
  form.set("model", config.sttModel);
  // codemix keeps English words such as "video call" in English, matching the labels on screen.
  form.set("mode", "codemix");
  form.set("language_code", "hi-IN");
  form.set("keyterms", JSON.stringify(keyterms));

  const res = await post<{ transcript: string }>(config.sarvam, "/speech-to-text", form, signal);
  const transcript = res.transcript.trim();
  if (isKeytermEcho(transcript, keyterms)) {
    console.log(`  only the words to listen for came back, so nothing was said: ${transcript.slice(0, 80)}`);
    return "";
  }
  return transcript;
}

/** More names than this are not worth the wait and the cost. */
const MAX_NAMES = 300;

/**
 * Listens to the same words again, now for the names of the contacts. One request takes only 50, so a longer list goes
 * in parts at the same time. Each part can bring out another name, and one that fails is left out.
 */
export async function transcribeForNames(wav: Uint8Array<ArrayBuffer>, names: string[], signal: AbortSignal): Promise<string[]> {
  const terms = keytermsOf(names).slice(0, MAX_NAMES);
  const parts: string[][] = [];
  for (let i = 0; i < terms.length; i += MAX_KEYTERMS) parts.push(terms.slice(i, i + MAX_KEYTERMS));
  const heard = await Promise.all(parts.map((part) => listen(wav, part, signal).catch((error) => {
    signal.throwIfAborted();
    console.warn(`  could not listen again: ${error}`);
    return "";
  })));
  return [...new Set(heard.filter(Boolean))];
}

const TTS_CACHE_MAX = 128;
const ttsCache = new Map<string, string>();

/** Text to speech. Returns a base64 audio payload (MP3 by default, or WAV for /api/tts). Cached in memory. */
export async function synthesize(text: string, signal: AbortSignal, codec = config.ttsCodec): Promise<string> {
  const input = text.slice(0, 2500);
  const cacheKey = `${config.sarvam.baseUrl}|${config.ttsModel}|${config.ttsSpeaker}|${config.ttsPace}|${codec}|${input}`;
  const cached = ttsCache.get(cacheKey);
  if (cached !== undefined) {
    // Refresh LRU order.
    ttsCache.delete(cacheKey);
    ttsCache.set(cacheKey, cached);
    console.log(`  /text-to-speech cache hit 0ms (${codec})`);
    return cached;
  }

  const res = await post<{ audios: string[] }>(
    config.sarvam,
    "/text-to-speech",
    {
      text: input,
      language_code: "hi-IN",
      model: config.ttsModel,
      speaker: config.ttsSpeaker,
      pace: config.ttsPace,
      output_audio_codec: codec,
    },
    signal,
  );
  const audio = res.audios[0];
  if (!audio) throw new Error("/text-to-speech returned no audio");
  if (ttsCache.size >= TTS_CACHE_MAX) {
    const oldest = ttsCache.keys().next().value;
    if (oldest !== undefined) ttsCache.delete(oldest);
  }
  ttsCache.set(cacheKey, audio);
  return audio;
}

/** Clears the in-memory TTS cache (used by tests). */
export function clearTtsCache(): void {
  ttsCache.clear();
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
  /** Optional per-call override (e.g. bump to "low" on stuck/error screens while keeping "none" on happy paths). */
  reasoningEffort?: string;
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
  const effort = o.reasoningEffort ?? config.reasoningEffort;
  if (o.model.startsWith("qwen")) {
    body.reasoning_effort = "none";
  } else if (!o.model.startsWith("gemma")) {
    body.reasoning_effort = effort === "null" ? null : effort;
  }
  if (o.schema) {
    body.response_format = { type: "json_schema", json_schema: { ...o.schema, strict: true } };
  }

  const res = await post<{
    choices: { finish_reason: string; message: { content: string | null } }[];
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  }>(config.tokenFactory, "/chat/completions", body, o.signal, 10_000);

  if (res.usage?.prompt_tokens !== undefined || res.usage?.completion_tokens !== undefined) {
    const reasoning = res.usage.completion_tokens_details?.reasoning_tokens;
    console.log(
      `  tokens (${o.model}): ${res.usage.prompt_tokens ?? "?"} in -> ${res.usage.completion_tokens ?? "?"} out${reasoning ? ` (reasoning: ${reasoning})` : ""}`,
    );
  }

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

const PARSE = "/doc-ai/v1/job";
const ASK_AGAIN_AFTER_MS = 300;

export interface Page {
  /** Tables are HTML in "printed", and Markdown in "mixed". */
  text: string;
  /** True if some text goes up to the edge of the photo, so more of it may be outside. Only "printed" can tell. */
  touchesEdge: boolean;
}

/**
 * Reads a photo of one page with Sarvam Document AI.
 * Never log its results: they hold a link that opens the photo without a key.
 */
export async function parsePage(photo: Uint8Array<ArrayBuffer>, contentType: "printed" | "mixed", language: string, signal: AbortSignal): Promise<Page> {
  const form = new FormData();
  form.set("file", new File([photo], "paper.jpg", { type: "image/jpeg" }));
  form.set("language", language); // "hi-IN" reads the English on a page too. Without a language, English comes out badly.
  form.set("content_type", contentType);
  // With the key, a second try after a dropped connection does not start, and cost, a second job.
  const headers = { "Idempotency-Key": crypto.randomUUID() };
  const { job_id } = await send<{ job_id: string }>(config.sarvam, `${PARSE}/parse`, { method: "POST", body: form, headers }, signal);

  const ask = <T>(what: string) => send<T>(config.sarvam, `${PARSE}/${job_id}/${what}`, { method: "GET" }, signal);
  let status = "pending";
  while (status === "pending" || status === "running") {
    await Bun.sleep(ASK_AGAIN_AFTER_MS);
    signal.throwIfAborted();
    ({ status } = await ask<{ status: string }>("status"));
  }
  if (status !== "completed") throw new Error(`Document AI could not read the page: ${status}`);

  interface Block {
    text?: string;
    layout_tag?: string;
    /** left, top, right, bottom, from 0 to 1. */
    bbox_norm?: number[];
  }
  const { documents } = await ask<{ documents: { pages?: { blocks?: Block[] }[] }[] }>("results");
  const blocks = documents
    .flatMap(({ pages = [] }) => pages.flatMap(({ blocks = [] }) => blocks))
    // For a picture, the text is what the model says about it, such as "this page is empty".
    .filter(({ layout_tag }) => layout_tag !== "image");
  return {
    text: blocks.map(({ text = "" }) => text).join("\n"),
    touchesEdge: blocks.some(({ bbox_norm = [] }) => bbox_norm.some((edge) => edge < 0.005 || edge > 0.995)),
  };
}
