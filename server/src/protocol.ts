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

export type ClientMessage =
  /**
   * The grandparent pressed the button and spoke. `audio` is a base64 WAV, 16 kHz mono.
   * `openable` are the names whose WhatsApp chat the phone can open. Their numbers stay on the phone.
   */
  | { type: "speak"; audio: string; names: string[]; openable: string[]; screen: Screen }
  /**
   * The screen during a task, and why it is sent:
   * - changed: something on it changed.
   * - interrupted: they moved on while Madad was still speaking, so the last step was not heard in full.
   * - stuck: nothing happened for a while after the last step.
   */
  | { type: "screen"; why: "changed" | "interrupted" | "stuck"; screen: Screen }
  | { type: "stop" };

export type ServerMessage =
  | { type: "heard"; text: string }
  /**
   * Says back what they asked for. The first step follows by itself, unless `open` has a name.
   * Then the phone opens that person's chat, and sends the new screen.
   */
  | { type: "understood"; say: string; audio: string; open: string }
  /**
   * `audio` is a base64 WAV. It is empty if the voice failed; the phone then uses its own voice.
   * `target` is the number of the label to draw the ring around, or 0.
   * `again` is true when it is the last step in other words.
   */
  | { type: "say"; say: string; audio: string; target: number; again: boolean; done: boolean }
  /** Nothing new to say. Keep watching the screen. `target` is where the ring belongs now, or 0 to leave it. */
  | { type: "wait"; target: number }
  | { type: "error"; reason: "not_heard" | "failed" };
