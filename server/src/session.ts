import type { ClientMessage, Label, Screen, ServerMessage } from "./protocol.ts";
import { synthesize, transcribe } from "./sarvam.ts";
import { explainMessage } from "./sms.ts";
import { type Decision, decide, type Turn } from "./steps.ts";

/** Enough to remember the task without sending an ever longer prompt. */
const MAX_TURNS = 24;

/** A step that was spoken, and the screen it was spoken for. */
interface Step {
  decision: Decision;
  screen: Screen;
}

const itemOf = ({ decision, screen }: Step): Label | undefined => screen.labels[decision.target - 1];

/** Icons without a name are told apart by place. */
const nameOf = (label: Label) => label.text || `${label.role} at ${label.box.map((edge) => Math.round(edge / 50))}`;

/**
 * True when most of what was on the screen still is, for example when only a message arrived.
 * The title cannot tell, because many apps give all their pages the same one.
 */
function samePage(a: Screen, b: Screen): boolean {
  if (a.app !== b.app) return false;
  const before = new Set(a.labels.map(nameOf));
  const after = new Set(b.labels.map(nameOf));
  return before.intersection(after).size * 2 >= Math.max(before.size, after.size);
}

/** The same item, even if its number changed because other things on the screen did. */
function sameItem(a: Label | undefined, b: Label | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.text !== b.text || a.role !== b.role) return false;
  // A name is enough, because the item may have scrolled.
  return a.text !== "" || a.box.every((edge, i) => Math.abs(edge - b.box[i]!) < 40);
}

/** The model words one step differently each time, so a new sentence does not mean a new step. */
function isRepeat(last: Step, next: Step): boolean {
  if (!samePage(last.screen, next.screen)) return false;
  if (last.decision.say === next.decision.say) return true;
  // One swipe is often followed by another, so those are spoken again.
  if (last.decision.action !== next.decision.action || next.decision.action === "swipe") return false;
  return sameItem(itemOf(last), itemOf(next));
}

/** One phone, one task at a time. It lives as long as the phone's socket, and nothing is saved. */
export class Session {
  private turns: Turn[] = [];
  private names: string[] = [];
  private lastStep: Step | null = null;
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
    this.forget();
  }

  private async hear(audio: string, names: string[], screen: Screen, signal: AbortSignal) {
    const text = await transcribe(Uint8Array.fromBase64(audio), names, signal);
    signal.throwIfAborted();
    console.log(`heard: ${text || "(nothing)"}`);
    if (!text) return this.send({ type: "error", reason: "not_heard" });

    this.send({ type: "heard", text });
    this.names = names;
    this.lastStep = null; // They spoke, so they get an answer even if it is the same step again.
    this.remember({ who: "user", text });
    await this.advance(screen, signal);
  }

  private async advance(screen: Screen, signal: AbortSignal) {
    const decision = await decide(this.turns, screen, this.names, signal);
    signal.throwIfAborted();

    switch (decision.kind) {
      case "wait":
        // The ring stays where the last step put it.
        return this.send({ type: "wait", target: 0 });
      case "explain_message": {
        const message = screen.labels[decision.target - 1]!.text;
        return this.say(await explainMessage(message, signal), 0, true, signal);
      }
      case "step": {
        // The picture is large and no longer needed.
        const step: Step = { decision, screen: { ...screen, screenshot: undefined } };
        if (this.lastStep && isRepeat(this.lastStep, step)) {
          console.log("  same step as before, so staying quiet");
          // Quiet means the ring must not wander off to something else either.
          const target = sameItem(itemOf(this.lastStep), itemOf(step)) ? decision.target : 0;
          return this.send({ type: "wait", target });
        }
        await this.say(decision.say, decision.target, false, signal);
        this.lastStep = step;
        return;
      }
      case "done":
      case "cannot_help":
        return this.say(decision.say, 0, true, signal);
    }
  }

  private async say(text: string, target: number, done: boolean, signal: AbortSignal) {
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
    this.send({ type: "say", say: text, audio, target, done });
    if (done) this.forget();
  }

  private forget() {
    this.turns = [];
    this.lastStep = null;
  }

  private remember(turn: Turn) {
    this.turns.push(turn);
    if (this.turns.length > MAX_TURNS) this.turns.splice(0, this.turns.length - MAX_TURNS);
  }
}
