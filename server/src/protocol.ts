// The messages the phone and the server exchange over the WebSocket, as JSON text.
// The Kotlin copy is android/app/src/main/java/com/madad/app/Protocol.kt. Change both together.

export interface Label {
  /** Its name, such as the chat's name in a row. Empty for an icon that the app gave no name. */
  text: string;
  /** The other texts in the same row or button, such as the last message and the time. */
  more?: string;
  role: "button" | "input" | "switch" | "slider" | "image" | "text";
  /** left, top, right, bottom, from 0 to 1000 across and down the screen. */
  box: [number, number, number, number];
  /** True for a slider too, although they drag it. */
  tappable: boolean;
  /** How it is set, in the phone's own words, such as "On" or "50%". Missing if the app does not say, or before Android 11. */
  state?: string;
  /** min, max and current, for a slider and for the row that holds one. */
  range?: [number, number, number];
  /** True for a box in which Madad may write if they allow it: to search, or for a place. See AppGuard.kt. */
  canWrite?: boolean;
}

export interface Screen {
  /** Android package name. */
  app: string;
  appName: string;
  title: string;
  /** The server calls these by number, starting at 1. */
  labels: Label[];
  /**
   * Base64 JPEG of the same screen. The phone draws a box and a number on each tappable label.
   * Missing when the phone is older than Android 11 or the app forbids screenshots.
   */
  screenshot?: string;
  /** True if the screenshot has its full size and no numbers on it, so that small print can be read. See "need_picture". */
  isSharp?: boolean;
  /** Only with `isSharp`: its upper and its lower half, enlarged, for a page with letters that are too small in the whole. */
  screenshotHalves?: string[];
  /** Whether something on it can still be scrolled down, or up. Sideways does not count. */
  canScrollDown?: boolean;
  canScrollUp?: boolean;
}

/** Which phone it is. Every brand arranges its settings differently. */
export interface DeviceInfo {
  manufacturer: string;
  brand: string;
  model: string;
  sdkInt: number;
  androidVersion: string;
  /** Such as "hi-IN". */
  locale: string;
  /** A guess from the brand: "oneui", "hyperos_or_miui", "coloros", "funtouch", "nothingos" or "aosp" for all others. */
  osSkin: string;
  /** How they go back and home: by swiping from the edge, or with buttons at the bottom. Missing if the phone does not say. */
  navigation?: "gestures" | "buttons";
}

/** How the phone is set right now. What is missing is something that this phone does not say. */
export interface DeviceState {
  /** 1 is the normal size of the text. */
  fontScale: number;
  /** 1 is the normal size of everything on the screen. */
  densityScale: number;
  /**
   * Usually 0 to 255, but a brand may count further. It is not the percentage on the screen: 102 can be 83% there.
   * It moves by itself while `autoBrightness` is on.
   */
  brightness?: number;
  autoBrightness?: boolean;
  screenTimeoutMs?: number;
  ringerMode: "silent" | "vibrate" | "normal";
  ringVolume?: number;
  ringVolumeMax?: number;
  mediaVolume?: number;
  mediaVolumeMax?: number;
  /** True while `mediaVolume` is not their own choice, because Madad turned it up to be heard. */
  mediaRaisedByMadad?: boolean;
  alarmVolume?: number;
  alarmVolumeMax?: number;
  dndOn?: boolean;
  airplaneMode?: boolean;
  wifiEnabled?: boolean;
  bluetoothEnabled?: boolean;
  batterySaver?: boolean;
  darkMode: boolean;
  freeStorageMb?: number;
  ringtoneTitle?: string;
}

export interface DeviceContext {
  info: DeviceInfo;
  state?: DeviceState;
  /** What `openSetting` may be on this phone, such as "display". All of them are in SettingDestination in DeviceContext.kt. */
  availableSettings: string[];
  /** What `openApp` may be on this phone. `app` is the package name. Banking and UPI apps are left out. */
  installedApps: { app: string; name: string }[];
}

/** Something that they asked for before this task. The phone keeps the last 20 for an hour, and only in memory. */
export interface Earlier {
  secondsAgo: number;
  asked: string;
  /** The app that was open when they asked. */
  appName: string;
  /** The last thing that Madad told them. */
  answer: string;
}

/**
 * Every question from the phone has its own `id`, and every reply repeats it, so that a late reply to
 * an older question can be told apart. After a dropped connection the phone sends the same question
 * again, with the number of replies it has `seen`, and gets the rest.
 */
interface Question {
  id?: number;
  seen?: number;
}

export type ClientMessage =
  /**
   * The grandparent pressed the button and spoke. `audio` is a base64 WAV, 16 kHz mono.
   * `openable` are the names whose WhatsApp chat the phone can open. Their numbers stay on the phone.
   * `alsoCalled` has the other words they use for a person, such as { "Ashu": ["पोता", "छोटू"] }.
   */
  | (Question & {
      type: "speak";
      audio: string;
      names: string[];
      openable: string[];
      alsoCalled?: Record<string, string[]>;
      device?: DeviceContext;
      /** What they asked before, oldest first. */
      earlier?: Earlier[];
      /** True when the phone can execute approved actions autonomously (ask once per task + risky gates). */
      autonomous?: boolean;
      /** True when the phone may look through its own contacts, see "find_contact". An older app does not send it. */
      findsContacts?: boolean;
      /** Names from the phone's contacts to listen for: all if they are few, else only the ones they starred. */
      contactNames?: string[];
      screen: Screen;
    })
  /**
   * The screen during a task, and why it is sent:
   * - changed: something on it changed.
   * - interrupted: they moved on while Madad was still speaking, so the last step was not heard in full.
   * - stuck: nothing happened for a while after the last step.
   * `deviceState` tells whether a setting really changed.
   * `written` is there after a "fill": whether the words really are in the box.
   */
  | (Question & {
      type: "screen";
      why: "changed" | "interrupted" | "stuck";
      deviceState?: DeviceState;
      written?: boolean;
      /** After an autonomous `act`, whether the phone carried out the action. */
      acted?: boolean;
      /** Why the words could not be written, in a few words for the log. Never what is on the screen. */
      problem?: string;
      screen: Screen;
    })
  /**
   * Whom the phone found for "find_contact", at most 3, or the one of the `choices` that they pressed. Each name is there
   * only once. The numbers are not sent with them.
   * `sure` is false when the names only sound alike, and `more` is true when even more people fit.
   * `names` are the names of all contacts, if the server wanted them and nobody was surely found.
   */
  | (Question & { type: "contacts"; found: string[]; sure: boolean; more?: boolean; names?: string[]; screen: Screen })
  /** They pressed one of the two buttons under an `offer`. */
  | (Question & { type: "permission"; allowed: boolean; deviceState?: DeviceState; screen: Screen })
  /**
   * User tapped a specific text item (`target > 0`, `mode = "block"`), requested the whole visible page (`mode = "page"`),
   * or scrolled down to continue reading (`mode = "more"`).
   */
  | (Question & { type: "pick"; target: number; mode?: "block" | "page" | "more"; screen: Screen })
  /** The photo they took of a paper, as a base64 JPEG. It answers the server's "photo". */
  | (Question & { type: "photo"; photo: string })
  | { type: "stop" };

export interface Offer {
  yes: string;
  write: string;
  /** "task" lets a long task go on; "risky" approves one sensitive action. */
  kind?: "task" | "risky";
  /** False when approving does not need a screenshot of the current screen (e.g. opening another app or tapping a pre-verified risky control). */
  needsScreen?: boolean;
}

export type AutoAction =
  | "open_app"
  | "open_chat"
  /** Fills in the number of `app`, one of the saved people or of the contacts that the phone found. It calls nobody. */
  | "dial"
  | "open_setting"
  | "set_alarm"
  | "play_media"
  | "tap"
  | "hold"
  | "slide"
  | "type"
  | "swipe"
  | "back"
  | "home";

export type SwipeDirection = "up" | "down" | "left" | "right";

export type ServerMessage = { id?: number } & (
  /** `allows` is true if this was a clear yes to an `offer`, or a new wish in place of an answer to "shall I go on?". */
  | { type: "heard"; text: string; allows?: boolean }
  /**
   * Says back what they asked for. The first step follows by itself, unless `open` has a name.
   * Then the phone opens that person's chat, and sends the new screen. It does the same for `openSetting`, one of
   * `availableSettings`, and for `openApp`, one of `installedApps`. Set only one of the three. If the phone cannot
   * open it, it sends the screen that is there.
   */
  | { type: "understood"; say: string; audio: string; open: string; openSetting?: string; openApp?: string }
  /**
   * `audio` is a base64 WAV. It is empty if the voice failed; the phone then uses its own voice.
   * `target` is the number of the label to draw the ring around, or 0.
   * `again` is true when it follows no progress, so it does not earn them new patience.
   * `listen` is true when it is a question. The phone then opens the microphone by itself.
   * `callHome` is true when only a person can help, so the phone offers to call the family.
   * `offer` is there when Madad asks whether it may do something itself. The phone shows a button with `yes` on it,
   * and one for no. They can also say it. `write` has the exact words that Madad would write, or "".
   */
  | {
      type: "say";
      say: string;
      audio: string;
      target: number;
      again: boolean;
      done: boolean;
      listen: boolean;
      callHome: boolean;
      offer?: Offer;
      /** True when Madad read on-screen text (or couldn't tell which block), letting the user tap another text block. */
      pickText?: boolean;
      /** True when Madad could not tell which text block they meant and the phone should open TextPicker immediately. */
      openPicker?: boolean;
      /** True when more article/page text exists below so the phone offers an "आगे पढ़ें" scroll-and-read button. */
      readMore?: boolean;
      /** The contacts they are asked to choose from. The phone shows a button for each. */
      choices?: string[];
    }
  /**
   * Writes `text` into the box with the number `target`. The phone does it only after they allowed it in this task, and
   * checks the box and the words itself. Then it sends the new screen, with `written`.
   */
  | { type: "fill"; say: string; audio: string; target: number; text: string }
  /**
   * Executes one approved autonomous action on the phone, then sends the resulting screen with `acted`.
   * The phone itself verifies that the user approved the task (and for `risky` actions, that exact action).
   * A "tap" without a `target` touches the middle of the screen, which brings back the hidden buttons of a video call.
   */
  | {
      type: "act";
      say: string;
      audio: string;
      action: AutoAction;
      target?: number;
      /** What to write or play. For "set_alarm", the name of the alarm. */
      text?: string;
      submit?: boolean;
      app?: string;
      direction?: SwipeDirection;
      /** For "slide", desired percentage along the slider (0-100), or omitted to step in `direction`. */
      percent?: number;
      /** For "set_alarm", target 24-hour clock hour (0-23), minute (0-59), and optional repeating days (1=Sun..7=Sat). */
      hour?: number;
      minute?: number;
      days?: number[];
      risky?: boolean;
      /** True when opening the app fulfills the entire task, so the phone can send labels without capturing a screenshot. */
      openOnly?: boolean;
    }
  /**
   * Asks the phone to look for a person in its own contacts. `names` is one name as it may have been said, and `said` are
   * their own words, because "new number" in them can tell two contacts apart. Only for a phone with `findsContacts`.
   * With `wantsNames`, it sends the names of all contacts if nobody surely fits, to listen to the same words again.
   */
  | { type: "find_contact"; say: string; names: string[]; said: string; wantsNames?: boolean }
  /**
   * They asked about a paper. The phone says this and opens the camera, or goes back to it if the last photo was
   * not clear. Then it sends the photo that they take.
   */
  | { type: "photo"; say: string; audio: string }
  /** Nothing new to say. Keep watching the screen. `target` is where the ring belongs now, or 0 to leave it. */
  | { type: "wait"; target: number }
  /** Ask the phone to capture a screenshot of an image-only page (e.g. e-paper, or a photo in the gallery) in full size, and send it back via `pick(0, "page")`. */
  | { type: "need_picture" }
  /** Ask the phone to scroll down one viewport and send the new screen via `pick(0, "more")` to continue reading. */
  | { type: "read_scroll" }
  /** `forgotten` means that the server does not know this task, for example because it was restarted. */
  | { type: "error"; reason: "not_heard" | "failed" | "forgotten" }
);
