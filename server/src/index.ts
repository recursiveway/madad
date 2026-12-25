import { networkInterfaces } from "node:os";
import { config } from "./config.ts";
import type { ClientMessage, Screen } from "./protocol.ts";
import { understand } from "./request.ts";
import { ApiError, synthesize, transcribe } from "./sarvam.ts";
import { Session } from "./session.ts";
import { explainMessage } from "./sms.ts";
import { decide, type Turn } from "./steps.ts";

if (!config.sarvam.key) {
  console.error("SARVAM_API_KEY is missing. Copy .env.example to .env and add your key.");
  process.exit(1);
}

class BadRequest extends Error {}

function textFrom(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new BadRequest(`"${name}" must be some text`);
  return value.trim();
}

/** Turns thrown errors into JSON, so curl shows what went wrong. */
function route(handler: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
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

const server = Bun.serve({
  port: config.port,
  hostname: "0.0.0.0",
  // Bun closes quiet HTTP requests after 10 seconds by default. A model call can take longer.
  idleTimeout: 60,

  routes: {
    "/health": () =>
      Response.json({
        ok: true,
        models: {
          hear: config.sttModel,
          step: config.stepModel,
          screenshot: config.visionModel,
          speak: `${config.ttsModel} / ${config.ttsSpeaker}`,
          translate: config.translateModel,
        },
      }),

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
          history?: Turn[];
          callOnly?: string;
        };
        if (!Array.isArray(body.screen?.labels)) throw new BadRequest('"screen.labels" must be a list');
        const screen: Screen = { app: "", appName: "", title: "", ...body.screen, labels: body.screen.labels };
        const turns: Turn[] = [{ who: "user", text: textFrom(body.request, "request") }, ...(body.history ?? [])];
        const { names = [], callOnly, history } = body;
        return Response.json(await decide({ turns, screen, names, callOnly, mayWait: Boolean(history?.length) }, req.signal));
      }),
    },
    "/api/understand": {
      POST: route(async (req) => {
        const body = (await req.json()) as { request?: string; openable?: string[] };
        const turns: Turn[] = [{ who: "user", text: textFrom(body.request, "request") }];
        return Response.json(await understand(turns, body.openable ?? [], req.signal));
      }),
    },
    "/api/tts": {
      POST: route(async (req) => {
        const body = (await req.json()) as { text?: string };
        const audio = await synthesize(textFrom(body.text, "text"), req.signal);
        return new Response(Uint8Array.fromBase64(audio), { headers: { "Content-Type": "audio/wav" } });
      }),
    },
    "/api/explain-sms": {
      POST: route(async (req) => {
        const body = (await req.json()) as { text?: string };
        return Response.json({ say: await explainMessage(textFrom(body.text, "text"), req.signal) });
      }),
    },

    "/ws": (req, server) =>
      server.upgrade(req, { data: { session: null } })
        ? undefined
        : new Response("Expected a WebSocket", { status: 426 }),
  },

  fetch: () => new Response("Not found", { status: 404 }),

  websocket: {
    data: {} as { session: Session | null },
    // Phones on Wi-Fi drop off quietly. OkHttp pings every 20 seconds.
    idleTimeout: 60,
    open(ws) {
      console.log("phone connected");
      ws.data.session = new Session((message) => ws.send(JSON.stringify(message)));
    },
    message(ws, raw) {
      let message: ClientMessage;
      try {
        message = JSON.parse(String(raw)) as ClientMessage;
      } catch {
        ws.close(1003, "Expected JSON");
        return;
      }
      void ws.data.session?.handle(message);
    },
    close(ws) {
      console.log("phone disconnected");
      ws.data.session?.stop();
    },
  },
});

console.log(`Madad server on port ${server.port}. From the phone, use:`);
for (const list of Object.values(networkInterfaces())) {
  for (const address of list ?? []) {
    if (address.family === "IPv4" && !address.internal) console.log(`  http://${address.address}:${server.port}`);
  }
}
