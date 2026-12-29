import { createHash, timingSafeEqual } from "node:crypto";
import { networkInterfaces } from "node:os";
import type { ServerWebSocket } from "bun";
import { config } from "./config.ts";
import { explainPaper, readPaper } from "./paper.ts";
import { isSettingTopic, SETTING_TOPICS } from "./playbooks.ts";
import type { ClientMessage, DeviceContext, DeviceState, Screen, ServerMessage } from "./protocol.ts";
import { understand } from "./request.ts";
import { ApiError, synthesize, transcribe } from "./sarvam.ts";
import { Session } from "./session.ts";
import { explainMessage } from "./sms.ts";
import { decide, type Turn } from "./steps.ts";

// Prefix every server log line with wall-clock HH:MM:SS.mmm so end-to-end phone + API gaps are directly measurable.
const stamp = () => {
  const now = new Date();
  return `${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, "0")}`;
};
const rawLog = console.log.bind(console);
const rawErr = console.error.bind(console);
console.log = (...args: unknown[]) => rawLog(`[${stamp()}]`, ...args);
console.error = (...args: unknown[]) => rawErr(`[${stamp()}]`, ...args);

if (!config.sarvam.key) {
  console.error("SARVAM_API_KEY is missing. Copy .env.example to .env and add your key.");
  process.exit(1);
}
if (!config.password) {
  if (process.env.NODE_ENV === "production") {
    console.error("MADAD_PASSWORD is missing. On the internet, anyone could use your Sarvam credit without it.");
    process.exit(1);
  }
  console.warn("No MADAD_PASSWORD, so anyone who has the address can use this server.");
}

const hashOf = (text: string) => createHash("sha256").update(text).digest();

function isAllowed(req: Request): boolean {
  if (!config.password) return true;
  return timingSafeEqual(hashOf(req.headers.get("authorization") ?? ""), hashOf(`Bearer ${config.password}`));
}

const refused = () => Response.json({ error: "Wrong password" }, { status: 401 });

class BadRequest extends Error {}

function textFrom(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new BadRequest(`"${name}" must be some text`);
  return value.trim();
}

/** For trying with curl, any part of a phone can be left out. */
function deviceFrom(device: Partial<DeviceContext> | undefined): DeviceContext | undefined {
  if (!device) return undefined;
  const info = { manufacturer: "", brand: "", model: "", sdkInt: 0, androidVersion: "", locale: "", osSkin: "aosp", ...device.info };
  return { ...device, info, availableSettings: device.availableSettings ?? [], installedApps: device.installedApps ?? [] };
}

/** Turns thrown errors into JSON, so curl shows what went wrong. */
function route(handler: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    if (!isAllowed(req)) return refused();
    try {
      return await handler(req);
    } catch (error) {
      if (error instanceof BadRequest || error instanceof SyntaxError) {
        return Response.json({ error: error.message }, { status: 400 });
      }
      console.error(error);
      const status = error instanceof ApiError ? 502 : 500;
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status });
    }
  };
}

/** How long a task waits for the phone to come back after its connection dropped. */
const KEEP_TASK_MS = 2 * 60_000;

interface Task {
  session: Session;
  socket: ServerWebSocket<Connection>;
  end?: Timer;
}
interface Connection {
  /** Made up by the phone for each task, so that it can come back to it. */
  task: string;
}
const tasks = new Map<string, Task>();

const server = Bun.serve({
  port: config.port,
  hostname: "0.0.0.0",
  // Bun closes quiet HTTP requests after 10 seconds by default. A model call can take longer.
  idleTimeout: 60,

  routes: {
    // A hosting service calls this without a password. A wrong password is refused, so that setup can check it.
    "/health": (req) => {
      if (req.headers.has("authorization") && !isAllowed(req)) return refused();
      return Response.json({
        ok: true,
        models: {
          hear: config.sttModel,
          step: config.stepModel,
          screenshot: config.visionModel,
          speak: `${config.ttsModel} / ${config.ttsSpeaker}`,
          translate: config.translateModel,
          fraudCheck: config.decisionModel,
          paper: "document ai",
        },
      });
    },

    // The same functions the phone uses, one at a time, for trying with curl. See README.md.
    "/api/stt": {
      POST: route(async (req) => {
        const wav = new Uint8Array(await req.arrayBuffer());
        if (wav.length === 0) throw new BadRequest("Send a WAV file as the body");
        const names = new URL(req.url).searchParams.get("names")?.split(",") ?? [];
        return Response.json({ text: await transcribe(wav, names, req.signal) });
      }),
    },
    "/api/step": {
      POST: route(async (req) => {
        const body = (await req.json()) as {
          request?: string;
          screen?: Partial<Screen>;
          names?: string[];
          alsoCalled?: Record<string, string[]>;
          history?: Turn[];
          callOnly?: string;
          device?: Partial<DeviceContext>;
          deviceState?: DeviceState;
          initialState?: DeviceState;
          setting?: string;
        };
        if (!Array.isArray(body.screen?.labels)) throw new BadRequest('"screen.labels" must be a list');
        const screen: Screen = { app: "", appName: "", title: "", ...body.screen, labels: body.screen.labels };
        const turns: Turn[] = [{ who: "user", text: textFrom(body.request, "request") }, ...(body.history ?? [])];
        const people = (body.names ?? []).map((name) => ({ name, alsoCalled: body.alsoCalled?.[name] }));
        const { callOnly, history, deviceState, initialState, setting } = body;
        if (setting && !isSettingTopic(setting)) throw new BadRequest(`"setting" must be one of: ${SETTING_TOPICS.join(", ")}`);
        const about = { device: deviceFrom(body.device), deviceState, initialState, setting };
        return Response.json(await decide({ turns, screen, people, callOnly, mayWait: Boolean(history?.length), ...about }, req.signal));
      }),
    },
    "/api/understand": {
      POST: route(async (req) => {
        const body = (await req.json()) as {
          request?: string;
          openable?: string[];
          alsoCalled?: Record<string, string[]>;
          device?: Partial<DeviceContext>;
        };
        const turns: Turn[] = [{ who: "user", text: textFrom(body.request, "request") }];
        const people = (body.openable ?? []).map((name) => ({ name, alsoCalled: body.alsoCalled?.[name] }));
        return Response.json(await understand(turns, people, req.signal, deviceFrom(body.device)));
      }),
    },
    "/api/tts": {
      POST: route(async (req) => {
        const body = (await req.json()) as { text?: string; codec?: string };
        const codec = body.codec === "mp3" ? "mp3" : "wav";
        const audio = await synthesize(textFrom(body.text, "text"), req.signal, codec);
        return new Response(Uint8Array.fromBase64(audio), {
          headers: { "Content-Type": codec === "mp3" ? "audio/mpeg" : "audio/wav" },
        });
      }),
    },
    "/api/explain-sms": {
      POST: route(async (req) => {
        const body = (await req.json()) as { text?: string; sender?: string };
        return Response.json(await explainMessage(textFrom(body.text, "text"), body.sender ?? "", req.signal));
      }),
    },
    "/api/read-paper": {
      POST: route(async (req) => {
        const photo = new Uint8Array(await req.arrayBuffer());
        if (photo.length === 0) throw new BadRequest("Send a JPEG photo as the body");
        const paper = await readPaper(photo, "hi-IN", req.signal);
        if (paper.problem) return Response.json({ verdict: paper.problem });
        return Response.json({ ...(await explainPaper(paper.text, req.signal)), text: paper.text });
      }),
    },

    "/ws": (req, server) => {
      if (!isAllowed(req)) return refused();
      const task = new URL(req.url).searchParams.get("task") ?? "";
      return server.upgrade(req, { data: { task: task || crypto.randomUUID() } })
        ? undefined
        : new Response("Expected a WebSocket", { status: 426 });
    },
  },

  fetch: () => new Response("Not found", { status: 404 }),

  websocket: {
    data: {} as Connection,
    // Phones on Wi-Fi drop off quietly. OkHttp pings every 20 seconds.
    idleTimeout: 60,
    open(ws) {
      const task = tasks.get(ws.data.task);
      console.log(task ? "phone came back" : "phone connected");
      if (task) {
        clearTimeout(task.end);
        task.socket = ws;
        // It asks for the rest of the answer itself. Sent before that, it would arrive twice.
        task.session.deliver = () => {};
      } else {
        tasks.set(ws.data.task, { session: new Session(() => {}), socket: ws });
      }
    },
    message(ws, raw) {
      let message: ClientMessage;
      try {
        message = JSON.parse(String(raw)) as ClientMessage;
      } catch {
        ws.close(1003, "Expected JSON");
        return;
      }
      const task = tasks.get(ws.data.task);
      if (task?.socket !== ws) return; // Left over from an old connection.
      task.session.deliver = (reply: ServerMessage) => void ws.send(JSON.stringify(reply));
      void task.session.handle(message);
      if (message.type === "stop") tasks.delete(ws.data.task);
    },
    close(ws) {
      const task = tasks.get(ws.data.task);
      // The task is over, or the phone is back already and this is only the old connection.
      if (task?.socket !== ws) return;
      console.log("phone disconnected in the middle of a task");
      task.end = setTimeout(() => {
        task.session.stop();
        tasks.delete(ws.data.task);
      }, KEEP_TASK_MS);
    },
  },
});

console.log(`Madad server on port ${server.port}. From the phone, use:`);
for (const list of Object.values(networkInterfaces())) {
  for (const address of list ?? []) {
    if (address.family === "IPv4" && !address.internal) console.log(`  http://${address.address}:${server.port}`);
  }
}
