// The messages the phone and the server exchange over the WebSocket, as JSON text.
// The Kotlin copy is android/app/src/main/java/com/madad/app/Protocol.kt. Change both together.

export interface Label {
  /** Empty for an icon that can be tapped but that the app gave no name. */
  text: string;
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
  /** The grandparent pressed the button and spoke. `audio` is a base64 WAV, 16 kHz mono. */
  | { type: "speak"; audio: string; names: string[]; screen: Screen }
  /** The screen changed during a task. */
  | { type: "screen"; screen: Screen }
  | { type: "stop" };

export type ServerMessage =
  | { type: "heard"; text: string }
  /**
   * `audio` is a base64 WAV. It is empty if the voice failed; the phone then uses its own voice.
   * `target` is the number of the label to draw the ring around, or 0.
   */
  | { type: "say"; say: string; audio: string; target: number; done: boolean }
  /** Nothing new to say. Keep watching the screen. `target` is where the ring belongs now, or 0 to leave it. */
  | { type: "wait"; target: number }
  | { type: "error"; reason: "not_heard" | "failed" };
