import { type Named, withoutDots } from "./names.ts";
import { explainPaper, readPaper } from "./paper.ts";
import type { ClientMessage, Label, Screen, ServerMessage } from "./protocol.ts";
import { record } from "./recordings.ts";
import { understand } from "./request.ts";
import { synthesize, transcribe } from "./sarvam.ts";
import { explainMessage } from "./sms.ts";
import { type Decision, decide, type Question, titlesOf, topOf, type Turn } from "./steps.ts";

/** Enough to remember the task without sending an ever longer prompt. */
const MAX_TURNS = 24;

/** The same step is given again, more simply, if the screen keeps changing for this long without progress. */
const SAY_AGAIN_AFTER_MS = 8_000;

/** After this many photos that cannot be used, somebody else should read the paper to them. */
const MAX_PHOTOS = 3;

const TAKE_PHOTO = "कागज़ की फ़ोटो लेते हैं। कागज़ मेज़ पर रखिए। जब पूरा कागज़ दिखे, तब नीचे का बड़ा सफ़ेद बटन दबाइए।";
const TAKE_ANOTHER = {
  blurred: "फ़ोटो साफ़ नहीं आई। कागज़ रोशनी में रखिए, और फ़ोन को बिना हिलाए फिर से वही बटन दबाइए।",
  "cut off": "पूरा कागज़ नहीं दिखा। फ़ोन थोड़ा ऊपर उठाइए, और फिर से वही बटन दबाइए।",
};
const NO_CLEAR_PHOTO = "फ़ोटो साफ़ नहीं आ रही, इसलिए मैं यह कागज़ नहीं पढ़ सकता। घर में किसी से पढ़वा लीजिए।";

const PAPER_LEFT = "ठीक है, यह कागज़ रहने देते हैं।";

/**
 * "कैमरा बंद करो" or "रहने दो". The model takes this for the same task, and then the camera would open again.
 * Written without the dots under letters.
 */
const ENOUGH = new RegExp(
  "बंद\\s+(?:कर\\s+)?(?:करो|करिए|कीजिए|करना|दो|दीजिए)|रहने\\s+(?:दो|दीजिए)|छोडो|छोडिए|छोड\\s+(?:दो|दीजिए)|" +
    "(?:नहीं|मत)\\s+(?:पढना|पढाना|पढो|पढिए|लेनी|लेना|खींचनी|खींचना|खींचो|चाहिए)|(?:पढना|पढाना|लेनी|खींचनी)\\s+नहीं|" +
    "\\b(?:stop|cancel|close)\\b",
  "iu",
);

/** A step that was spoken, and the screen it was spoken for. */
interface Step {
  decision: Decision;
  screen: Screen;
}

const itemOf = ({ decision, screen }: Step): Label | undefined => screen.labels[decision.target - 1];

/** Icons without a name are told apart by place. */
const nameOf = (label: Label) => label.text || `${label.role} at ${label.box.map((edge) => Math.round(edge / 50))}`;

/** How much of what was on the screen still is, from 0 to 1. */
function kept(a: Screen, b: Screen): number {
  if (a.app !== b.app) return 0;
  const before = new Set(a.labels.map(nameOf));
  const after = new Set(b.labels.map(nameOf));
  return before.intersection(after).size / Math.max(before.size, after.size, 1);
}

/**
 * True when most of what was on the screen still is, for example when only a message arrived.
 * The title cannot tell, because many apps give all their pages the same one.
 */
const samePage = (a: Screen, b: Screen) => kept(a, b) >= 0.5;

/** True when the screen has not even scrolled. */
const sameView = (a: Screen, b: Screen) => kept(a, b) >= 0.9;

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
  if (last.decision.kind !== next.decision.kind || last.decision.action !== next.decision.action) return false;
  // One swipe is often followed by another, so after a real one the next is spoken again.
  if (next.decision.action === "swipe") return sameView(last.screen, next.screen);
  return sameItem(itemOf(last), itemOf(next));
}

/**
 * One phone, one task at a time. It lives as long as the phone's connection, and a little longer if that
 * drops (see index.ts). Nothing is saved.
 */
export class Session {
  private turns: Turn[] = [];
  private people: Named[] = [];
  private goal = "";
  private callOnly = "";
  /** True while they ask about a paper, and how many photos of it could not be used. */
  private aboutPaper = false;
  private badPhotos = 0;
  /** Whose chat the phone was told to open, and the top of the screen before that. Until the new screen arrives. */
  private opening: { name: string; before: string[] } | null = null;
  private opened: Question["opened"];
  private lastStep: Step | null = null;
  private lastSaidAt = 0;
  /** True after the screen changed but the step did not, and Madad stayed quiet about it. */
  private stayedQuiet = false;
  private work: AbortController | null = null;
  /** The question being answered, and the replies to it so far. */
  private question: number | undefined;
  private replies: ServerMessage[] = [];

  /** [deliver] sends to the phone. It is replaced when the phone comes back on a new connection. */
  constructor(public deliver: (message: ServerMessage) => void) {}

  async handle(message: ClientMessage): Promise<void> {
    if (message.type === "stop") return this.stop();

    if (message.id !== undefined && message.id === this.question) {
      // The connection dropped before the answer was complete. The work went on meanwhile.
      for (const reply of this.replies.slice(message.seen ?? 0)) this.deliver(reply);
      return;
    }
    this.question = message.id;
    this.replies = [];

    // Anything new from the phone replaces what we were still working on.
    this.work?.abort();
    const work = (this.work = new AbortController());

    try {
      if (message.type === "speak") {
        this.people = message.names.map((name) => ({ name, alsoCalled: message.alsoCalled?.[name] ?? [] }));
        await this.hear(message.audio, message.openable, message.screen, work.signal);
      } else if (this.turns.length === 0) {
        this.send({ type: "error", reason: "forgotten" });
      } else if (message.type === "photo") {
        await this.readPhoto(message.photo, work.signal);
      } else {
        await this.look(message.screen, message.why, work.signal);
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

  private send(message: ServerMessage) {
    const reply = { ...message, id: this.question };
    this.replies.push(reply);
    this.deliver(reply);
  }

  private async hear(audio: string, openable: string[], screen: Screen, signal: AbortSignal) {
    const words = this.people.flatMap(({ name, alsoCalled = [] }) => [name, ...alsoCalled]);
    const text = await transcribe(Uint8Array.fromBase64(audio), words, signal);
    signal.throwIfAborted();
    console.log(`heard: ${text || "(nothing)"}`);
    if (!text) return this.send({ type: "error", reason: "not_heard" });

    this.send({ type: "heard", text });
    this.remember({ who: "user", text });
    this.opening = null;
    this.lastStep = null; // They spoke, so they get an answer even if it is the same step again.

    const request = await understand(this.turns, this.people.filter(({ name }) => openable.includes(name)), signal);
    signal.throwIfAborted();
    // If they want something else instead, such as a call, then this is no longer about the paper.
    const stillPaper = this.aboutPaper && (request.aboutPaper || !request.isNew);
    if (stillPaper && ENOUGH.test(withoutDots(text))) return this.say(PAPER_LEFT, { done: true }, signal);
    if (request.isNew || !this.goal) {
      this.goal = request.goal;
      this.callOnly = request.callOnly;
      this.opened = undefined;
      this.aboutPaper = request.aboutPaper;
      this.badPhotos = 0;
    }
    // The camera closed when they pressed the button, so it opens again even if they only said "आगे".
    if (this.aboutPaper) return this.askForPhoto(TAKE_PHOTO, signal);
    if (request.askWhich.length > 3) return this.say("इस नाम के कई लोग हैं। पूरा नाम बोलिए।", { listen: true }, signal);
    if (request.askWhich.length) {
      return this.say(`${request.askWhich.join(" या ")}, इनमें से कौन?`, { listen: true }, signal);
    }
    if (!request.say) return this.act(await this.choose(screen, false, false, signal), screen, "changed", signal);

    if (request.chatWith) {
      this.opening = { name: request.chatWith, before: topOf(screen) };
      // The phone opens the chat and then sends it, so there is nothing to choose on this screen.
      return this.sayBack(request.say, request.chatWith, signal);
    }
    // The first step is chosen while they hear what was understood, so there is no silence in between.
    const next = this.choose(screen, false, false, signal);
    next.catch(() => {}); // It is awaited below. This only stops a warning if the voice fails first.
    await this.sayBack(request.say, "", signal);
    await this.act(await next, screen, "changed", signal);
  }

  private async askForPhoto(say: string, signal: AbortSignal) {
    const audio = await this.voice(say, signal);
    this.send({ type: "photo", say, audio });
  }

  private async readPhoto(photo: string, signal: AbortSignal) {
    console.log("photo of a paper");
    const paper = await readPaper(Uint8Array.fromBase64(photo), signal);
    signal.throwIfAborted();
    if (paper.problem) {
      if (++this.badPhotos < MAX_PHOTOS) return this.askForPhoto(TAKE_ANOTHER[paper.problem], signal);
      return this.say(NO_CLEAR_PHOTO, { done: true, callHome: true }, signal);
    }
    const { say, verdict } = await explainPaper(paper.text, signal);
    return this.say(say, { done: true, callHome: verdict !== "clear" && verdict !== "unsure" }, signal);
  }

  private async look(screen: Screen, why: "changed" | "interrupted" | "stuck", signal: AbortSignal) {
    if (why === "interrupted") this.lastStep = null; // They did not hear all of it, so it may be said again.
    console.log(`screen ${why}`);
    if (this.opening) {
      // WhatsApp may be slow, and then somebody else's chat is still open. Its title was there before.
      const { name, before } = this.opening;
      this.opened = { name, appeared: topOf(screen).filter((text) => !before.includes(text)) };
      this.opening = null;
    }
    const goingNowhere = this.stayedQuiet && Date.now() - this.lastSaidAt > SAY_AGAIN_AFTER_MS;
    const stuck = why === "stuck" || (why === "changed" && goingNowhere);
    const decision = await this.choose(screen, true, stuck, signal);
    await this.act(decision, screen, stuck ? "stuck" : "changed", signal);
  }

  private async choose(screen: Screen, mayWait: boolean, stuck: boolean, signal: AbortSignal) {
    const { turns, people, goal, callOnly, opened } = this;
    const question: Question = { turns: [...turns], screen, people, goal, callOnly, opened, mayWait, stuck };
    const decision = await decide(question, signal);
    signal.throwIfAborted();
    record(question, decision);
    return decision;
  }

  private async act(decision: Decision, screen: Screen, why: "changed" | "stuck", signal: AbortSignal) {
    switch (decision.kind) {
      case "wait":
        // The ring stays where the last step put it.
        this.stayedQuiet = true;
        return this.send({ type: "wait", target: 0 });
      case "explain_message": {
        const { text, more = "" } = screen.labels[decision.target - 1]!;
        const sender = titlesOf(screen).filter((title) => title !== screen.appName).join(", ");
        const { say, verdict } = await explainMessage(`${text} ${more}`.trim(), sender, signal);
        return this.say(say, { done: true, callHome: verdict === "fraud" }, signal);
      }
      case "ask":
      case "step": {
        // The picture is large and no longer needed.
        const step: Step = { decision, screen: { ...screen, screenshot: undefined } };
        const again = this.lastStep !== null && isRepeat(this.lastStep, step);
        if (again && why !== "stuck") {
          console.log("  same step as before, so staying quiet");
          this.stayedQuiet = true;
          // Quiet means the ring must not wander off to something else either.
          const target = sameItem(itemOf(this.lastStep!), itemOf(step)) ? decision.target : 0;
          return this.send({ type: "wait", target });
        }
        // An answer to a screen where nothing happens never earns new patience. Otherwise a model that
        // words or picks the step differently each time would keep Madad talking to an empty room.
        const said = { target: decision.target, again: again || why === "stuck", listen: decision.kind === "ask" };
        await this.say(decision.say, said, signal);
        this.lastStep = step;
        return;
      }
      case "done":
      case "cannot_help":
        return this.say(decision.say, { done: true, callHome: decision.kind === "cannot_help" }, signal);
    }
  }

  private async sayBack(text: string, open: string, signal: AbortSignal) {
    const audio = await this.voice(text, signal);
    this.send({ type: "understood", say: text, audio, open });
  }

  private async say(
    text: string,
    how: { target?: number; again?: boolean; done?: boolean; listen?: boolean; callHome?: boolean },
    signal: AbortSignal,
  ) {
    const { target = 0, again = false, done = false, listen = false, callHome = false } = how;
    const audio = await this.voice(text, signal);
    this.stayedQuiet = false;
    this.send({ type: "say", say: text, audio, target, again, done, listen, callHome });
    if (done) this.forget();
  }

  /** Makes the audio, and remembers that it was said. Empty if the voice failed: the phone has its own. */
  private async voice(text: string, signal: AbortSignal): Promise<string> {
    let audio = "";
    try {
      audio = await synthesize(text, signal);
    } catch (error) {
      if (!signal.aborted) console.error("  voice failed:", error);
    }
    signal.throwIfAborted();
    console.log(`says: ${text}`);
    this.remember({ who: "madad", text });
    this.lastSaidAt = Date.now();
    return audio;
  }

  private forget() {
    this.turns = [];
    this.goal = "";
    this.callOnly = "";
    this.aboutPaper = false;
    this.badPhotos = 0;
    this.opening = null;
    this.opened = undefined;
    this.lastStep = null;
    this.stayedQuiet = false;
  }

  private remember(turn: Turn) {
    this.turns.push(turn);
    if (this.turns.length > MAX_TURNS) this.turns.splice(0, this.turns.length - MAX_TURNS);
  }
}
