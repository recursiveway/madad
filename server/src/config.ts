const env = process.env;

const sarvamKey = env.SARVAM_API_KEY?.trim() || "";
const tokenFactoryKey = env.TOKEN_FACTORY_API_KEY?.trim() || sarvamKey;

export const config = {
  port: Number(env.PORT || 3000),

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
  ttsPace: Number(env.TTS_PACE || 0.85),

  stepModel: env.STEP_MODEL || "sarvam-105b",
  visionModel: env.VISION_MODEL || "gemma4",
  reasoningEffort: env.REASONING_EFFORT || "none",
};
