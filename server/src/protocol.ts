// The messages the phone and the server exchange over the WebSocket, as JSON text.
// The Kotlin copy is android/app/src/main/java/com/madad/app/Protocol.kt. Change both together.

export interface Label {
  text: string;
  role: "button" | "input" | "switch" | "image" | "text";
  /** Rough place on the screen, such as "bottom right". */
  where: string;
  tappable: boolean;
}

export interface Screen {
  /** Android package name. */
  app: string;
  appName: string;
  title: string;
  labels: Label[];
  /** Base64 JPEG. Sent only after the server asks with need_screenshot. */
  screenshot?: string;
  /** True when the server asked for a screenshot and the phone could not take one. */
  screenshotFailed?: boolean;
}

export type ClientMessage =
  /** The grandparent pressed the button and spoke. `audio` is a base64 WAV, 16 kHz mono. */
  | { type: "speak"; audio: string; names: string[]; screen: Screen }
  /** The screen changed during a task, or this is the screenshot that was asked for. */
  | { type: "screen"; screen: Screen }
  | { type: "stop" };

export type ServerMessage =
  | { type: "heard"; text: string }
  /** `audio` is a base64 WAV. It is empty if the voice failed; the phone then uses its own voice. */
  | { type: "say"; say: string; audio: string; done: boolean }
  /** Nothing new to say. Keep watching the screen. */
  | { type: "wait" }
  | { type: "need_screenshot" }
  | { type: "error"; reason: "not_heard" | "failed" };
