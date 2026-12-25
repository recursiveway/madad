// The messages the phone and the server exchange over the WebSocket, as JSON text.
// The Kotlin copy is android/app/src/main/java/com/madad/app/Protocol.kt. Change both together.

export interface Label {
  /** Its name, such as the chat's name in a row. Empty for an icon that the app gave no name. */
  text: string;
  /** The other texts in the same row or button, such as the last message and the time. */
  more?: string;
  role: "button" | "input" | "switch" | "image" | "text";
  /** left, top, right, bottom, from 0 to 1000 across and down the screen. */
  box: [number, number, number, number];
  tappable: boolean;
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
      screen: Screen;
    })
  /**
   * The screen during a task, and why it is sent:
   * - changed: something on it changed.
   * - interrupted: they moved on while Madad was still speaking, so the last step was not heard in full.
   * - stuck: nothing happened for a while after the last step.
   */
  | (Question & { type: "screen"; why: "changed" | "interrupted" | "stuck"; screen: Screen })
  /** The photo they took of a paper, as a base64 JPEG. It answers the server's "photo". */
  | (Question & { type: "photo"; photo: string })
  | { type: "stop" };

export type ServerMessage = { id?: number } & (
  | { type: "heard"; text: string }
  /**
   * Says back what they asked for. The first step follows by itself, unless `open` has a name.
   * Then the phone opens that person's chat, and sends the new screen.
   */
  | { type: "understood"; say: string; audio: string; open: string }
  /**
   * `audio` is a base64 WAV. It is empty if the voice failed; the phone then uses its own voice.
   * `target` is the number of the label to draw the ring around, or 0.
   * `again` is true when it follows no progress, so it does not earn them new patience.
   * `listen` is true when it is a question. The phone then opens the microphone by itself.
   * `callHome` is true when only a person can help, so the phone offers to call the family.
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
    }
  /**
   * They asked about a paper. The phone says this and opens the camera, or goes back to it if the last photo was
   * not clear. Then it sends the photo that they take.
   */
  | { type: "photo"; say: string; audio: string }
  /** Nothing new to say. Keep watching the screen. `target` is where the ring belongs now, or 0 to leave it. */
  | { type: "wait"; target: number }
  /** `forgotten` means that the server does not know this task, for example because it was restarted. */
  | { type: "error"; reason: "not_heard" | "failed" | "forgotten" }
);
