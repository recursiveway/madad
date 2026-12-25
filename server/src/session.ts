import type { ClientMessage, Screen, ServerMessage } from "./protocol.ts";
import { synthesize, transcribe } from "./sarvam.ts";
import { explainMessage } from "./sms.ts";
import { decide, type Turn } from "./steps.ts";

/** Enough to remember the task without sending an ever longer prompt. */
const MAX_TURNS = 24;

/** One phone, one task at a time. It lives as long as the phone's socket, and nothing is saved. */
export class Session {
  private turns: Turn[] = [];
  private names: string[] = [];
  private work: AbortController | null = null;

  constructor(private readonly send: (message: ServerMessage) => void) {}

  async handle(message: ClientMessage): Promise<void> {
    if (message.type === "stop") return this.stop();

    // Anything new from the phone replaces what we were still working on.
    this.work?.abort();
    const work = (this.work = new AbortController());

    try {
      if (message.type === "speak") {
        await this.hear(message.audio, message.names, message.screen, work.signal);
      } else if (this.turns.length > 0) {
        await this.advance(message.screen, work.signal);
      }
    } catch (error) {
      if (work.signal.aborted) return;
      console.error("  failed:", error);
      this.send({ type: "error", reason: "failed" });
    }
  }

  stop(): void {
    this.work?.abort();
    this.work = null;
    this.turns = [];
  }

  private async hear(audio: string, names: string[], screen: Screen, signal: AbortSignal) {
    const text = await transcribe(Uint8Array.fromBase64(audio), names, signal);
    signal.throwIfAborted();
    console.log(`heard: ${text || "(nothing)"}`);
    if (!text) return this.send({ type: "error", reason: "not_heard" });

    this.send({ type: "heard", text });
    this.names = names;
    this.remember({ who: "user", text });
    await this.advance(screen, signal);
  }

  private async advance(screen: Screen, signal: AbortSignal) {
    const decision = await decide(this.turns, screen, this.names, signal);
    signal.throwIfAborted();

    switch (decision.kind) {
      case "wait":
      case "need_screenshot":
        return this.send({ type: decision.kind });
      case "explain_message": {
        const message = screen.labels[decision.target - 1]!.text;
        return this.say(await explainMessage(message, signal), true, signal);
      }
      case "step":
        return this.say(decision.say, false, signal);
      case "done":
      case "cannot_help":
        return this.say(decision.say, true, signal);
    }
  }

  private async say(text: string, done: boolean, signal: AbortSignal) {
    let audio = "";
    try {
      audio = await synthesize(text, signal);
    } catch (error) {
      // The phone can still speak the text with its own voice.
      if (!signal.aborted) console.error("  voice failed:", error);
    }
    signal.throwIfAborted();
    console.log(`says: ${text}`);
    this.remember({ who: "madad", text });
    this.send({ type: "say", say: text, audio, done });
    if (done) this.turns = [];
  }

  private remember(turn: Turn) {
    this.turns.push(turn);
    if (this.turns.length > MAX_TURNS) this.turns.splice(0, this.turns.length - MAX_TURNS);
  }
}
