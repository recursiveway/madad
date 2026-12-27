const env = process.env;

const sarvamKey = env.SARVAM_API_KEY?.trim() || "";
const tokenFactoryKey = env.TOKEN_FACTORY_API_KEY?.trim() || sarvamKey;

export const config = {
  port: Number(env.PORT || 3000),

  /** The app must send the same one. Without it, anyone who has the link can use the Sarvam credit. */
  password: env.MADAD_PASSWORD?.trim() || "",

  /** Where screens are kept for tests, or "" to keep none. See recordings.ts. */
  recordTo: env.RECORD === "1" ? `${import.meta.dir}/../recordings` : "",

  /** Speech to text, text to speech, translation. */
  sarvam: {
    baseUrl: env.SARVAM_BASE_URL || "https://api.sarvam.ai",
    key: sarvamKey,
  },

  /** Chat models, OpenAI-compatible. */
  tokenFactory: {
    baseUrl: env.TOKEN_FACTORY_BASE_URL || "https://api.sarvam.ai/v2",
    key: tokenFactoryKey,
  },

  sttModel: "saaras:v4",
  translateModel: "mayura:v1",
  ttsModel: "bulbul:v4-flash",
  ttsSpeaker: env.TTS_SPEAKER || "shubh_enhi_companion",
  ttsCodec: env.TTS_CODEC || "mp3",
  ttsPace: Number(env.TTS_PACE || 0.95),

  stepModel: env.STEP_MODEL || "sarvam-105b",
  visionModel: env.VISION_MODEL || "deepseekv4.1-flash-1214",
  /** Checks what the step model says about a paper. Sarvam 105B itself is no use for that: it objected to right answers. */
  checkModel: env.CHECK_MODEL || "deepseekv4.1-flash-1214",
  /** Decides whether a message looks like a fraud. */
  decisionModel: "sarvam-prism",
  /** For the whole fraud check. It usually takes 0.1 seconds, and about 1 for a message in Hindi. */
  checkTimeoutMs: 4_000,
  /** For reading a photo of a paper. It usually takes about 2.5 seconds. The phone waits 40 for the whole answer. */
  readTimeoutMs: 12_000,
  reasoningEffort: env.REASONING_EFFORT || "none",
};
