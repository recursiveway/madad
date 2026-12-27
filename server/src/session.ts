import { whatItGoesOnWith } from "./earlier.ts";
import { COPY_BUTTON, type Errand, errandFor, findWords, isMessaging, isWritable, mayNeedWords, opensMessagesDirectly, type Plan, planErrand, yesOrNo } from "./errand.ts";
import { type Named, withoutDots } from "./names.ts";
import { explainPaper, readPaper } from "./paper.ts";
import type { AutoAction, ClientMessage, DeviceContext, DeviceState, Earlier, Label, Offer, Screen, ServerMessage, SwipeDirection } from "./protocol.ts";
import { record } from "./recordings.ts";
import { type Request, understand } from "./request.ts";
import { synthesize, transcribe } from "./sarvam.ts";
import { asksWhatItMeans, explainMessage, wantsLinkOpened } from "./sms.ts";
import { type Decision, decide, isChatComposeLabel, isInCall, type Question, titlesOf, topOf, type Turn } from "./steps.ts";

/** Enough to remember the task without sending an ever longer prompt. */
const MAX_TURNS = 24;

/** Maximum autonomous actions in one task before pausing to ask the user. */
const MAX_AUTO_STEPS = 12;

/** Maximum consecutive swipes before stopping to avoid endless chat/list scrolling. */
const MAX_CONSECUTIVE_SWIPES = 2;

/** Words indicating the user explicitly asked to scroll or look at older items. */
const WANTS_SCROLL = /स्क्रॉल|scroll|पुराने|पुरानी|older|earlier|नीचे जाओ|ऊपर जाओ/iu;

/** Music apps that support direct MEDIA_PLAY_FROM_SEARCH intents. */
const isMusicApp = (pkg: string) => /spotify|youtube\.music/i.test(pkg);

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

const WHERE_IS_IT = "वह किसमें आया है, WhatsApp में या मैसेज में?";
const ALL_RIGHT = "ठीक है, रहने देते हैं।";

/** What Madad asked to do itself, until they answer. */
interface Asked {
  kind: "task" | "risky" | "errand";
  /** The box to write in, if it is on the screen. */
  box?: Label;
  /** True if the app that needs the words is opened after a yes. */
  opensApp: boolean;
}

/** First entry action waiting for task-level permission in autonomous mode. */
interface PendingTask {
  openChat: string;
  openSetting: string;
  openApp: string;
  openAppName: string;
  playMedia?: { app: string; query: string; appName: string };
}

/** Risky action bound to the exact app and UI item shown under the orange ring when asking permission. */
interface PendingRisky {
  decision: Decision;
  app: string;
  item?: Label;
}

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

/** Some sliders have their value in their name, such as "Brightness, 50%". See isSameName in ScreenReader.kt. */
const withoutValue = (text: string) => text.replace(/[\d.,%\s]+/g, "");

const distance = (a: Label, b: Label) => Math.max(...a.box.map((edge, i) => Math.abs(edge - b.box[i]!)));

/** The same slider on another screen, also when its name has changed with its value. */
function sameSlider(slider: Label, { labels }: Screen): Label | undefined {
  const same = labels.find((label) => sameItem(label, slider));
  if (same) return same;
  const name = withoutValue(slider.text);
  return labels
    .filter((label) => label.role === "slider" && slider.role === "slider" && withoutValue(label.text) === name)
    // "SIM 1, 50%" and "SIM 2, 50%" differ only in numbers too, so the place decides. With no name left, it must fit well.
    .sort((a, b) => distance(a, slider) - distance(b, slider))
    .find((label) => name !== "" || distance(label, slider) < 40);
}

/** How [slider] was set on another screen, if that was different: then they dragged it. */
function otherwise(slider: Label | undefined, screen: Screen): Label | undefined {
  const other = slider && sameSlider(slider, screen);
  const isMoved = other && (other.range?.[2] !== slider.range?.[2] || (other.state ?? "") !== (slider.state ?? "") || other.text !== slider.text);
  return isMoved ? other : undefined;
}

/** The model words one step differently each time, so a new sentence does not mean a new step. */
function isRepeat(last: Step, next: Step): boolean {
  if (!samePage(last.screen, next.screen)) return false;
  // "A little more" is news after they moved it a bit, even in the same words.
  if (next.decision.action === "slide" && otherwise(itemOf(next), last.screen)) return false;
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
  /** Which phone it is, how it was set when they asked, and how it is now. */
  private device: DeviceContext | undefined;
  private initialState: DeviceState | undefined;
  private latestState: DeviceState | undefined;
  /** Which setting this is about, or "", and the app that showed its page after the phone opened it. */
  private setting = "";
  private settingApp = "";
  /** The screen before the phone was told to open a page of the settings or an app. Until the new screen arrives. */
  private leaving: Screen | null = null;
  private didNotOpen = false;
  /** Words that an app needs from them, and what they were asked about it. */
  private errand: Errand | null = null;
  private asked: Asked | null = null;
  private wasAtMessages = false;
  /** The "Copy" that they were told to press. Once it is gone, they did. */
  private copyButton: Label | undefined;
  private lastStep: Step | null = null;
  private lastSaidAt = 0;
  /** True after the screen changed but the step did not, and Madad stayed quiet about it. */
  private stayedQuiet = false;
  /** Autonomous mode (ask once per task + risky gates). */
  private autonomous = false;
  private taskApproved = false;
  private awaitingClarification = false;
  private targetApp = "";
  private taskOpensMessages = false;
  private taskWantsScroll = false;
  private pendingTask: PendingTask | null = null;
  private pendingRisky: PendingRisky | null = null;
  private searchQuery = "";
  private messageText = "";
  private asksMessageMeaning = false;
  private history: string[] = [];
  private autoSteps = 0;
  private consecutiveSwipes = 0;
  private lastSwipeDir: SwipeDirection | "" = "";
  private lastAutoKey = "";
  private lastAutoScreen: Screen | null = null;
  private repeatedAuto = 0;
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
        this.device = message.device;
        this.latestState = message.device?.state;
        this.autonomous = message.autonomous === true;
        await this.hear(message.audio, message.openable, message.earlier ?? [], message.screen, work.signal);
      } else if (this.turns.length === 0) {
        this.send({ type: "error", reason: "forgotten" });
      } else if (message.type === "photo") {
        await this.readPhoto(message.photo, work.signal);
      } else if (message.type === "permission") {
        this.latestState = message.deviceState ?? this.latestState;
        this.remember({ who: "user", text: message.allowed ? "हाँ" : "नहीं" });
        await this.answered(message.allowed, message.screen, work.signal);
      } else {
        this.latestState = message.deviceState ?? this.latestState;
        if (message.written !== undefined) this.wrote(message.written);
        if (message.acted !== undefined) console.log(`  acted: ${message.acted ? "ok" : "failed"}`);
        if (message.acted === false && this.history.length) {
          this.history[this.history.length - 1] += " (failed on device — try another way)";
        }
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

  private async hear(audio: string, openable: string[], earlier: Earlier[], screen: Screen, signal: AbortSignal) {
    const words = this.people.flatMap(({ name, alsoCalled = [] }) => [name, ...alsoCalled]);
    const text = await transcribe(Uint8Array.fromBase64(audio), words, signal);
    signal.throwIfAborted();
    console.log(`heard: ${text || "(nothing)"}`);
    if (!text) return this.send({ type: "error", reason: "not_heard" });

    const answer = this.asked ? yesOrNo(text) : undefined;
    this.send({ type: "heard", text, ...(answer && { allows: true }) });
    const isFirst = this.turns.length === 0;
    this.remember({ who: "user", text });
    if (answer !== undefined) return this.answered(answer, screen, signal);
    this.asked = null;
    this.pendingTask = null;
    this.pendingRisky = null;
    this.opening = null;
    this.leaving = null;
    this.didNotOpen = false;
    this.lastStep = null; // They spoke, so they get an answer even if it is the same step again.

    // Prism takes about 0.1 seconds, and only if they asked for something in the last hour.
    const before = isFirst ? await whatItGoesOnWith(text, earlier.filter(({ asked }) => yesOrNo(asked) === undefined), signal) : [];
    // In a task, the conversation tells the rest. Only the words for the app must not stick to a new wish.
    const keepsErrand = this.errand !== null && !isFirst && (await whatItGoesOnWith(text, [this.soFar(this.errand)], signal)).length > 0;
    // Not left to the model that understands the request: while there is an errand, a message is not checked for fraud.
    if (!keepsErrand || asksWhatItMeans(text) || wantsLinkOpened(text)) this.errand = null;
    const request = await understand(this.turns, this.people.filter(({ name }) => openable.includes(name)), signal, this.device, before, screen);
    signal.throwIfAborted();
    const plan = await this.planFor(request, before.length > 0 || keepsErrand, before, text, screen, signal);
    signal.throwIfAborted();
    const { openSetting, openApp } = this.stillToOpen(request, screen);
    // If they want something else instead, such as a call, then this is no longer about the paper.
    const stillPaper = this.aboutPaper && (request.aboutPaper || !request.isNew);
    if (stillPaper && ENOUGH.test(withoutDots(text))) return this.say(PAPER_LEFT, { done: true }, signal);

    // If Madad just asked a clarifying question (e.g. "which Shubham?") during an already-approved autonomous task,
    // keep the task approval when the user's answer stays in the same app/task instead of asking permission twice.
    const answersClarification =
      this.autonomous &&
      this.taskApproved &&
      this.awaitingClarification &&
      !request.aboutPaper &&
      !request.setting &&
      !request.asksMessageMeaning &&
      (!request.openApp || request.openApp === this.targetApp || request.openApp === screen.app);
    this.awaitingClarification = false;

    if (request.isNew || !this.goal) {
      this.goal = request.goal;
      this.callOnly = request.callOnly;
      this.opened = undefined;
      this.aboutPaper = request.aboutPaper;
      this.badPhotos = 0;
      this.searchQuery = request.searchQuery || (answersClarification ? this.searchQuery : "");
      this.messageText = request.messageText || (answersClarification ? this.messageText : "");
      this.asksMessageMeaning = request.asksMessageMeaning;
      if (!answersClarification) {
        this.targetApp = request.targetApp;
        this.taskOpensMessages = opensMessagesDirectly(text);
        this.taskWantsScroll = WANTS_SCROLL.test(text);
        this.taskApproved = false;
        this.history = [];
        this.autoSteps = 0;
        this.consecutiveSwipes = 0;
        this.lastSwipeDir = "";
        this.lastAutoKey = "";
        this.lastAutoScreen = null;
        this.repeatedAuto = 0;
      } else {
        this.taskWantsScroll = this.taskWantsScroll || WANTS_SCROLL.test(text);
      }
      // In a call, "the sound is too low" is about the call. The way through the settings would lead out of it.
      const setting = isInCall(screen) ? "" : request.setting;
      if (setting !== this.setting) this.settingApp = ""; // That was the page of another setting.
      this.setting = setting;
      this.initialState = this.latestState;
      this.wasAtMessages = isMessaging(screen.app);
      this.copyButton = undefined;
      this.errand = plan && errandFor(plan, text, screen.app, this.device);
      if (this.errand && plan?.goal) this.goal = plan.goal; // It says for what the words are needed, and in which app.
    }
    // The camera closed when they pressed the button, so it opens again even if they only said "आगे".
    if (this.aboutPaper) return this.askForPhoto(TAKE_PHOTO, signal);
    if (request.askWhich.length > 3) return this.say("इस नाम के कई लोग हैं। पूरा नाम बोलिए।", { listen: true }, signal);
    if (request.askWhich.length) {
      return this.say(`${request.askWhich.join(" या ")}, इनमें से कौन?`, { listen: true }, signal);
    }
    if (!request.say || answersClarification) {
      const decision = await this.choose(screen, false, false, signal);
      return this.autonomous && this.taskApproved
        ? this.actAutonomous(decision, screen, signal)
        : this.act(decision, screen, "changed", signal);
    }

    // Autonomous mode: ask permission once before doing anything on the phone (except pure read-only message explanations).
    if (this.autonomous && request.isNew && !request.asksMessageMeaning) {
      const isErrandFind = Boolean(plan && (this.errand?.stage === "find" || this.errand?.stage === "copy") && !request.chatWith);
      if (isErrandFind && !plan!.source) return this.say(WHERE_IS_IT, { listen: true }, signal);
      const errandSource = isErrandFind ? plan!.source : "";
      const playMedia =
        request.playMedia && request.searchQuery && isMusicApp(request.targetApp)
          ? { app: request.targetApp, query: request.searchQuery, appName: request.targetAppName || "Music" }
          : undefined;
      this.pendingTask = {
        openChat: request.chatWith,
        openSetting,
        openApp: errandSource || openApp,
        openAppName: errandSource
          ? this.device?.installedApps.find(({ app }) => app === errandSource)?.name ?? "मैसेज"
          : request.targetAppName,
        playMedia,
      };
      this.asked = {
        kind: "task",
        opensApp: Boolean(this.pendingTask.openChat || this.pendingTask.openSetting || this.pendingTask.openApp || playMedia),
      };
      const question = request.confirmSay || `${request.say.replace(/[।.?]+$/u, "")} — कर दूँ?`;
      return this.say(question, { listen: true, offer: { yes: "हाँ, कर दो", write: "", kind: "task" } }, signal);
    }

    // The message with the words comes first, and the app that needs them later.
    if (request.isNew && plan && (this.errand?.stage === "find" || this.errand?.stage === "copy") && !request.chatWith) {
      if (!plan.source) return this.say(WHERE_IS_IT, { listen: true }, signal);
      if (plan.source === screen.app && (await this.goOnWithErrand(screen, false, signal))) return;
      if (plan.source === screen.app) return this.act(await this.choose(screen, false, false, signal), screen, "changed", signal);
      const source = this.device?.installedApps.find(({ app }) => app === plan.source)?.name ?? "मैसेज";
      this.leaving = screen;
      return this.sayBack(`पहले ${source} में वह मैसेज देखते हैं।`, { openApp: plan.source }, signal);
    }

    if (request.chatWith) {
      this.opening = { name: request.chatWith, before: topOf(screen) };
      // The phone opens the chat and then sends it, so there is nothing to choose on this screen.
      return this.sayBack(request.say, { open: request.chatWith }, signal);
    }
    if (openSetting || openApp) {
      this.leaving = screen;
      return this.sayBack(request.say, { openSetting, openApp }, signal);
    }
    // The first step is chosen while they hear what was understood, so there is no silence in between.
    const next = this.choose(screen, false, false, signal);
    next.catch(() => {}); // It is awaited below. This only stops a warning if the voice fails first.
    await this.sayBack(request.say, {}, signal);
    await this.act(await next, screen, "changed", signal);
  }

  /** What must be written somewhere for this, and what the wish is together with the earlier ones. Null if that is no question. */
  private async planFor(request: Request, goesOn: boolean, before: Earlier[], text: string, screen: Screen, signal: AbortSignal): Promise<Plan | null> {
    if (!request.isNew || !request.mayBeErrand || isInCall(screen)) return null;
    // In autonomous mode, only plan a cross-app errand when info actually comes from another app (or explicit address/copy/paste).
    if (this.autonomous && !request.needsOtherApp && !mayNeedWords(text)) return null;
    const isNeeded = goesOn || request.openApp !== "" || request.searchQuery !== "" || mayNeedWords(text);
    return isNeeded ? planErrand(this.turns, before, screen, this.device, signal) : null;
  }

  /** This task up to now, for Prism. */
  private soFar({ appName }: Errand): Earlier {
    const said = this.turns.slice(0, -1); // Without what they said right now.
    const asked = said.filter(({ who }) => who === "user").map(({ text }) => text).join(" ");
    return { secondsAgo: 0, asked, appName, answer: said.findLast(({ who }) => who === "madad")?.text ?? "" };
  }

  /** They said yes or no to what Madad asked to do itself. */
  private async answered(allowed: boolean, screen: Screen, signal: AbortSignal) {
    const { errand, asked } = this;
    this.asked = null;
    this.lastStep = null;

    if (asked?.kind === "task") {
      const pending = this.pendingTask;
      this.pendingTask = null;
      console.log(`  task permission: ${allowed ? "yes" : "no"}`);
      if (!allowed) return this.say(ALL_RIGHT, { done: true }, signal);
      this.taskApproved = true;
      if (pending?.playMedia && !isInCall(screen)) {
        const { app, query, appName } = pending.playMedia;
        this.leaving = screen;
        this.history.push(`Launched ${appName} to play "${query}"`);
        this.autoSteps++;
        return this.sendAct("play_media", `${appName} पर ${query} चला रहा हूँ।`, { app, text: query }, signal);
      }
      if (pending?.openChat && !isInCall(screen)) {
        this.opening = { name: pending.openChat, before: topOf(screen) };
        this.history.push(`Opened WhatsApp chat with ${pending.openChat}`);
        this.autoSteps++;
        return this.sendAct("open_chat", `${pending.openChat} की चैट खोल रहा हूँ।`, { app: pending.openChat }, signal);
      }
      if (pending?.openSetting && !isInCall(screen)) {
        this.leaving = screen;
        this.history.push(`Opened ${pending.openSetting} settings`);
        this.autoSteps++;
        return this.sendAct("open_setting", "सेटिंग्स खोल रहा हूँ।", { app: pending.openSetting }, signal);
      }
      if (pending?.openApp && pending.openApp !== screen.app && !isInCall(screen)) {
        this.leaving = screen;
        const name = pending.openAppName || "ऐप";
        this.history.push(`Opened ${name}`);
        this.autoSteps++;
        return this.sendAct("open_app", `${name} खोल रहा हूँ।`, { app: pending.openApp }, signal);
      }
      const decision = await this.choose(screen, false, false, signal);
      return this.actAutonomous(decision, screen, signal);
    }

    if (asked?.kind === "risky") {
      const pending = this.pendingRisky;
      this.pendingRisky = null;
      console.log(`  risky action permission: ${allowed ? "yes" : "no"}`);
      if (!allowed || !pending) return this.say(ALL_RIGHT, { done: true }, signal);
      if (screen.app !== pending.app) {
        console.log(`  screen switched from ${pending.app} to ${screen.app} before risky confirmation, refusing`);
        return this.say("स्क्रीन बदल गई है, इसलिए मैंने वह बटन नहीं दबाया।", { done: true }, signal);
      }
      let decision = pending.decision;
      if (pending.item) {
        const index = screen.labels.findIndex((label) => sameItem(label, pending.item));
        if (index < 0) {
          console.log(`  approved risky target "${pending.item.text || pending.item.role}" is no longer on screen, refusing`);
          return this.say("स्क्रीन बदल गई है, इसलिए मैंने वह बटन नहीं दबाया।", { done: true }, signal);
        }
        decision = { ...decision, target: index + 1 };
      }
      return this.executeDecision(decision, screen, true, signal);
    }

    if (errand && asked) {
      console.log(`  they said ${allowed ? "yes" : "no"}`);
      if (errand.stage === "copy") {
        if (!allowed) return this.say(ALL_RIGHT, { done: true }, signal);
        errand.stage = "paste";
      } else if (allowed) {
        errand.stage = "use";
        errand.mayWrite = "yes";
      } else {
        errand.mayWrite = "no";
        // They are at the message, so they can copy it themselves.
        if (errand.stage === "find") errand.stage = "copy";
      }
      if (allowed && asked.opensApp && screen.app !== errand.app && !isInCall(screen)) {
        this.leaving = screen;
        return this.sayBack(`${errand.appName} खोलते हैं।`, { openApp: errand.app }, signal);
      }
      const box = asked.box ? screen.labels.findIndex((label) => label.canWrite && sameItem(label, asked.box)) + 1 : 0;
      if (allowed && box) return this.fill(box, errand.words, signal);
    }
    return this.act(await this.choose(screen, false, false, signal), screen, "changed", signal);
  }

  /** The phone says whether the words really are in the box. */
  private wrote(isThere: boolean) {
    console.log(`  ${isThere ? "written" : "could not be written"}`);
    if (!this.errand) return;
    this.errand.isWritten = isThere;
    if (!isThere) this.errand.mayWrite = "no"; // Trying again would only fail again, so they say or paste it themselves.
  }

  private async fill(target: number, text: string, signal: AbortSignal) {
    const say = "मैं लिख देता हूँ।";
    const audio = await this.voice(say, signal);
    this.stayedQuiet = false;
    this.send({ type: "fill", say, audio, target, text });
  }

  /** What the phone should open for this, unless that is on the screen already or would take them out of a call. */
  private stillToOpen({ setting, openSetting, openApp }: Request, screen: Screen): Pick<Request, "openSetting" | "openApp"> {
    // "और बड़ा" on the page with the slider must not lead them away from it.
    const isThere = setting !== "" && setting === this.setting && screen.app === this.settingApp;
    if (isThere || isInCall(screen) || openApp === screen.app) return { openSetting: "", openApp: "" };
    return { openSetting, openApp };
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
    this.didNotOpen = this.leaving !== null && sameView(this.leaving, screen);
    if (this.leaving) {
      this.settingApp = this.didNotOpen ? "" : screen.app;
      this.leaving = null;
    }
    if (isMessaging(screen.app)) this.wasAtMessages = true;
    const goingNowhere = this.stayedQuiet && Date.now() - this.lastSaidAt > SAY_AGAIN_AFTER_MS;
    const stuck = why === "stuck" || (why === "changed" && goingNowhere);
    if (await this.goOnWithErrand(screen, stuck, signal)) return;
    const decision = await this.choose(screen, true, stuck, signal);
    if (this.autonomous && this.taskApproved) {
      await this.actAutonomous(decision, screen, signal);
    } else {
      await this.act(decision, screen, stuck ? "stuck" : "changed", signal);
    }
  }

  /** Goes from the message to the app that needs the words, once these are known or copied. True if that was the answer. */
  private async goOnWithErrand(screen: Screen, stuck: boolean, signal: AbortSignal): Promise<boolean> {
    const { errand } = this;
    // They were asked already, and only have to answer.
    const isWaiting = this.asked?.opensApp && !stuck;
    if (errand?.stage === "find") {
      if (isWaiting && screen.labels.some(({ text }) => text.replace(/\s+/g, " ").includes(errand.words))) {
        this.send({ type: "wait", target: 0 });
        return true;
      }
      const words = await findWords(this.goal, screen, signal);
      signal.throwIfAborted(); // If they press "yes" meanwhile, it is still about the words that they were shown.
      if (!words) {
        this.asked = null;
        return false;
      }
      errand.words = words;
      this.asked = { kind: "errand", opensApp: true };
      const offer = { yes: "हाँ, लिख दो", write: words };
      await this.say(`यह मिला: ${words}। ${errand.appName} खोलकर मैं यह लिख दूँ?`, { listen: true, again: stuck, offer }, signal);
      return true;
    }
    if (errand?.stage === "copy") {
      if (screen.app === errand.app && this.wasAtMessages) {
        errand.stage = "paste"; // They went there by themselves.
        this.asked = null;
        return false;
      }
      if (isWaiting) {
        this.send({ type: "wait", target: 0 });
        return true;
      }
      const button = this.copyButton;
      const isCopied = button !== undefined && !screen.labels.some((label) => sameItem(label, button));
      if (!isCopied && !this.asked) return false;
      this.asked = { kind: "errand", opensApp: true };
      await this.say(`कॉपी हो गया। अब ${errand.appName} खोलें?`, { listen: true, again: stuck, offer: { yes: "हाँ, खोलो", write: "" } }, signal);
      return true;
    }
    return false;
  }

  /** The words that Madad may write into the box of this step, if there are any. */
  private wordsFor(decision: Decision, screen: Screen): string {
    if (decision.action !== "type") return "";
    const { errand } = this;
    if (!screen.labels[decision.target - 1]?.canWrite) {
      if (errand) console.log(`  the phone allows no writing in item ${decision.target}, see mayWriteIn in AppGuard.kt`);
      return "";
    }
    if (errand && (errand.stage !== "use" || errand.isWritten || errand.mayWrite === "no")) return "";
    const words = errand?.words ?? decision.write ?? "";
    return isWritable(words) && !isMessaging(screen.app) ? words : "";
  }

  /** The slider of the last step, if they have moved it since. */
  private movedSlider(screen: Screen): Question["moved"] {
    const last = this.lastStep;
    const before = last?.decision.action === "slide" ? itemOf(last) : undefined;
    const slider = otherwise(before, screen);
    return before && slider && { slider, before };
  }

  private async choose(screen: Screen, mayWait: boolean, stuck: boolean, signal: AbortSignal) {
    const { turns, people, goal, callOnly, opened, device, initialState, latestState: deviceState, setting, didNotOpen, autonomous, taskApproved, searchQuery, messageText, asksMessageMeaning, history } = this;
    const isAutoActive = autonomous && taskApproved;
    const question: Question = {
      turns: [...turns], screen, people, goal, callOnly, opened, mayWait, stuck,
      device, deviceState, initialState, setting, didNotOpen, moved: this.movedSlider(screen),
      ...(this.errand && { errand: { ...this.errand } }),
      ...(isAutoActive && { autonomous: true }),
      explainMessageIntent: asksMessageMeaning,
      ...(searchQuery && { searchQuery }),
      ...(messageText && { messageText }),
      ...(history.length && { history: [...history] }),
    };
    const decision = await decide(question, signal);
    signal.throwIfAborted();
    record(question, decision);
    return decision;
  }

  /** Executes an approved autonomous decision, pausing for confirmation on risky actions or loops. */
  private async actAutonomous(decision: Decision, screen: Screen, signal: AbortSignal) {
    switch (decision.kind) {
      case "wait":
        this.stayedQuiet = true;
        return this.send({ type: "wait", target: 0 });
      case "explain_message": {
        const { text, more = "" } = screen.labels[decision.target - 1]!;
        const sender = titlesOf(screen).filter((title) => title !== screen.appName).join(", ");
        const { say, verdict } = await explainMessage(`${text} ${more}`.trim(), sender, signal);
        return this.say(say, { done: true, callHome: verdict === "fraud" }, signal);
      }
      case "ask":
        this.awaitingClarification = true;
        return this.say(decision.say, { target: decision.target, listen: true }, signal);
      case "done":
      case "cannot_help":
        return this.say(decision.say, { done: true, callHome: decision.kind === "cannot_help" }, signal);
      case "step": {
        const item = screen.labels[decision.target - 1];
        const needsTarget = decision.action === "tap" || decision.action === "hold" || decision.action === "type";
        const actionable = decision.action !== "other" && decision.action !== "slide" && (!needsTarget || decision.target > 0);
        if (!actionable) {
          // Never speak the model's "दबा रहा हूँ" status when we aren't actually executing a tap.
          const fallback =
            decision.action === "slide" || decision.action === "other"
              ? decision.say
              : "यह विकल्प अपने आप नहीं दब पा रहा। आप एक बार देखकर दबा दीजिए।";
          return this.say(fallback, { target: decision.target }, signal);
        }
        if (decision.action === "type") {
          const words = decision.write ?? "";
          if (!isWritable(words)) {
            console.log("  refusing to type unsafe or empty words autonomously");
            return this.say("मैं यह सुरक्षित रूप से नहीं लिख सकता। कृपया ख़ुद देख लीजिए।", { target: decision.target }, signal);
          }
        }
        if (decision.action === "swipe") {
          const dir = decision.direction ?? "up";
          const hasBottomCompose = screen.labels.some(
            (label) => label.role === "input" && label.box[1] > 650 && isChatComposeLabel(label),
          );
          // Plain-code stop: if the user asked to open messages and a chat is already open, don't endlessly scroll history.
          if (this.taskOpensMessages && !this.taskWantsScroll && hasBottomCompose) {
            console.log("  open chat is already visible, stopping instead of scrolling chat history");
            return this.say("मैसेज खुल गए हैं। आप ऊपर-नीचे स्क्रॉल करके देख सकते हैं। हो गया।", { done: true }, signal);
          }
          const isOpposite =
            (this.lastSwipeDir === "up" && dir === "down") ||
            (this.lastSwipeDir === "down" && dir === "up") ||
            (this.lastSwipeDir === "left" && dir === "right") ||
            (this.lastSwipeDir === "right" && dir === "left");
          if (isOpposite || this.consecutiveSwipes >= MAX_CONSECUTIVE_SWIPES) {
            console.log(`  stopping autonomous swipe loop (consecutive=${this.consecutiveSwipes}, dir=${dir}, last=${this.lastSwipeDir})`);
            const say = this.taskOpensMessages
              ? "मैसेज खुल गए हैं। आप ऊपर-नीचे स्क्रॉल करके देख सकते हैं। हो गया।"
              : "मैंने स्क्रॉल कर दिया है। आगे आप देखकर चुन लीजिए।";
            return this.say(say, { done: true }, signal);
          }
        }
        if (this.autoSteps >= MAX_AUTO_STEPS) {
          console.log("  reached autonomous step limit, handing back to user");
          return this.say("आगे अपने आप नहीं हो पा रहा। आप एक बार देखकर दबा दीजिए।", { target: decision.target }, signal);
        }
        const key = `${decision.action}:${item ? nameOf(item) : 0}:${decision.write ?? ""}:${decision.direction ?? ""}`;
        if (key === this.lastAutoKey && this.lastAutoScreen && sameView(this.lastAutoScreen, screen)) {
          if (++this.repeatedAuto >= 2) {
            console.log("  autonomous action repeated without screen change, asking user");
            return this.say("यह बटन अपने आप काम नहीं कर रहा। आप एक बार दबा दीजिए।", { target: decision.target }, signal);
          }
        } else {
          this.repeatedAuto = 0;
        }
        if (decision.risky) {
          this.pendingRisky = { decision, app: screen.app, item };
          this.asked = { kind: "risky", opensApp: false };
          const yes = decision.startsCall
            ? "हाँ, कॉल लगाओ"
            : item && /unsend|अनसेंड/i.test(item.text)
            ? "हाँ, अनसेंड करो"
            : item && /\bsend\b|भेज/i.test(item.text)
            ? "हाँ, भेज दो"
            : item && /book|बुक/i.test(item.text)
            ? "हाँ, बुक करो"
            : "हाँ, कर दो";
          const question = decision.confirmSay || (item?.text ? `क्या "${item.text}" पर दबा दूँ?` : "क्या यह बटन दबा दूँ?");
          return this.say(question, { target: decision.target, listen: true, offer: { yes, write: "", kind: "risky" } }, signal);
        }
        return this.executeDecision(decision, screen, false, signal);
      }
    }
  }

  private async executeDecision(decision: Decision, screen: Screen, risky: boolean, signal: AbortSignal) {
    const item = screen.labels[decision.target - 1];
    const labelName = item?.text || `item ${decision.target}`;
    const note =
      decision.action === "tap" ? `Tapped "${labelName}"`
      : decision.action === "hold" ? `Held "${labelName}"`
      : decision.action === "type" ? `Typed "${decision.write}" into "${labelName}"${decision.submit ? " and submitted" : ""}`
      : decision.action === "swipe" ? `Swiped ${decision.direction ?? "up"}`
      : decision.action === "back" ? "Went back"
      : "Went to home screen";
    this.history.push(note);
    this.autoSteps++;
    if (decision.action === "swipe") {
      this.consecutiveSwipes++;
      this.lastSwipeDir = decision.direction ?? "up";
    } else {
      this.consecutiveSwipes = 0;
      this.lastSwipeDir = "";
    }
    this.lastAutoKey = `${decision.action}:${item ? nameOf(item) : 0}:${decision.write ?? ""}:${decision.direction ?? ""}`;
    this.lastAutoScreen = { ...screen, screenshot: undefined };
    return this.sendAct(
      decision.action as AutoAction,
      decision.say,
      {
        ...(decision.target > 0 && { target: decision.target }),
        ...(decision.write && { text: decision.write }),
        ...(decision.submit && { submit: true }),
        ...(decision.action === "swipe" && { direction: decision.direction ?? "up" }),
        ...(risky && { risky: true }),
      },
      signal,
    );
  }

  private async sendAct(
    action: AutoAction,
    say: string,
    more: { target?: number; text?: string; submit?: boolean; app?: string; direction?: "up" | "down" | "left" | "right"; risky?: boolean },
    signal: AbortSignal,
  ) {
    const speak = action === "open_app" || action === "play_media" || action === "open_chat" || action === "open_setting" || more.risky === true;
    const audio = say && speak ? await this.voice(say, signal) : "";
    if (say && !speak) {
      this.remember({ who: "madad", text: say });
      this.lastSaidAt = Date.now();
    }
    console.log(
      `  act: ${action}${more.target ? ` #${more.target}` : ""}${more.app ? ` ${more.app}` : ""}${more.text ? ` "${more.text}"` : ""}${more.submit ? " [submit]" : ""}${more.direction ? ` ${more.direction}` : ""}${more.risky ? " [risky]" : ""}`,
    );
    this.stayedQuiet = false;
    this.send({ type: "act", say, audio, action, ...more });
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
        const item = itemOf(step);
        if (this.errand?.stage === "copy" && item && COPY_BUTTON.test(item.text)) this.copyButton = item;
        if (again && why !== "stuck") {
          console.log("  same step as before, so staying quiet");
          this.stayedQuiet = true;
          // Quiet means the ring must not wander off to something else either.
          const target = sameItem(itemOf(this.lastStep!), itemOf(step)) ? decision.target : 0;
          return this.send({ type: "wait", target });
        }
        const words = this.wordsFor(decision, screen);
        if (words && this.errand?.mayWrite === "yes") return this.fill(decision.target, words, signal);
        if (words) {
          this.errand ??= { stage: "use", words, app: screen.app, appName: screen.appName, mayWrite: "unasked", isWritten: false };
          this.asked = { kind: "errand", box: screen.labels[decision.target - 1]!, opensApp: false };
          const offer = { yes: "हाँ, लिख दो", write: words };
          await this.say(`यहाँ "${words}" लिखना है। मैं लिख दूँ?`, { target: decision.target, listen: true, again: again || why === "stuck", offer }, signal);
          this.lastStep = step;
          return;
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

  /** At most one of the three is set. See ServerMessage. */
  private async sayBack(text: string, { open = "", openSetting = "", openApp = "" }, signal: AbortSignal) {
    const audio = await this.voice(text, signal);
    this.send({ type: "understood", say: text, audio, open, ...(openSetting && { openSetting }), ...(openApp && { openApp }) });
  }

  private async say(
    text: string,
    how: { target?: number; again?: boolean; done?: boolean; listen?: boolean; callHome?: boolean; offer?: Offer },
    signal: AbortSignal,
  ) {
    const { target = 0, again = false, done = false, listen = false, callHome = false, offer } = how;
    const audio = await this.voice(text, signal);
    if (!offer) this.asked = null; // The two buttons are gone, so a later "हाँ" is about something else.
    this.stayedQuiet = false;
    this.send({ type: "say", say: text, audio, target, again, done, listen, callHome, ...(offer && { offer }) });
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
    this.device = this.initialState = this.latestState = undefined;
    this.setting = this.settingApp = "";
    this.leaving = null;
    this.didNotOpen = false;
    this.errand = null;
    this.asked = null;
    this.wasAtMessages = false;
    this.copyButton = undefined;
    this.lastStep = null;
    this.stayedQuiet = false;
    this.autonomous = false;
    this.taskApproved = false;
    this.awaitingClarification = false;
    this.targetApp = "";
    this.taskOpensMessages = false;
    this.taskWantsScroll = false;
    this.pendingTask = null;
    this.pendingRisky = null;
    this.searchQuery = "";
    this.messageText = "";
    this.asksMessageMeaning = false;
    this.history = [];
    this.autoSteps = 0;
    this.consecutiveSwipes = 0;
    this.lastSwipeDir = "";
    this.lastAutoKey = "";
    this.lastAutoScreen = null;
    this.repeatedAuto = 0;
  }

  private remember(turn: Turn) {
    this.turns.push(turn);
    if (this.turns.length > MAX_TURNS) this.turns.splice(0, this.turns.length - MAX_TURNS);
  }
}
