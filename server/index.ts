import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { WebSocketServer, type WebSocket } from "ws";
import QRCode from "qrcode";
import { z } from "zod";
import { config, hasGemini } from "./config.js";
import { ctx } from "./ctx.js";
import { initStores } from "./store/index.js";
import { hub, type Role } from "./hub.js";
import { telemetry, timer } from "./telemetry.js";
import { DEMO_UNIT_ID, SAMPLES, seedUnit } from "./seed.js";
import * as engine from "./services/snagEngine.js";
import { steering } from "./services/steering.js";
import { LiveInspectorSession } from "./services/geminiLiveProxy.js";
import { askSite } from "./services/opsAssistant.js";
import { startHandoverPack } from "./services/managedAgentPack.js";
import type { DecisionType } from "./types.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), fileURLToPath(import.meta.url).includes(`${path.sep}dist${path.sep}`) ? "../.." : "..");
const WEB_DIST = path.join(ROOT, "dist/web");

const stores = await initStores();
ctx.setStores(stores);

async function ensureSeed(force = false) {
  const existing = await ctx.data.getUnit(DEMO_UNIT_ID);
  if (existing && !force) return;
  await ctx.data.resetUnit(seedUnit());
  telemetry.reset(DEMO_UNIT_ID);
  await engine.logEvent(DEMO_UNIT_ID, force ? "demo_reset" : "unit_seeded", "system", null, { storage: stores.label });
}
await ensureSeed();

const app = new Hono();

app.onError((err, c) => {
  console.error("[api]", c.req.method, c.req.path, err);
  return c.json({ ok: false, error: err.message }, 500);
});

/* ------------------------------- helpers ---------------------------------- */

async function byToken(token: string, need?: "inspector" | "owner") {
  const r = await ctx.data.findUnitByToken(token);
  if (!r || (need && r.role !== need)) return null;
  return r;
}

function sampleFile(name: string) {
  for (const p of [path.join(WEB_DIST, "samples", name), path.join(ROOT, "web/public/samples", name)]) if (fs.existsSync(p)) return p;
  throw new Error(`sample ${name} missing — run npm run build:samples`);
}

async function fileFrom(v: unknown) {
  if (v && typeof v === "object" && "arrayBuffer" in v) {
    const f = v as File;
    if (f.size === 0) return null;
    return { data: Buffer.from(await f.arrayBuffer()), contentType: f.type || "application/octet-stream" };
  }
  return null;
}

async function unitState(unitId: string, scope: "ops" | "owner" | "inspector") {
  const [unit, snags, checks, events, reports, progress] = await Promise.all([
    engine.mustUnit(unitId), ctx.data.listSnags(unitId), ctx.data.listChecks(unitId),
    ctx.data.listEvents(unitId, 80), ctx.data.listReports(unitId), engine.unitProgress(unitId),
  ]);
  const { tokens, ...publicUnit } = unit;
  return {
    unit: scope === "ops" ? unit : publicUnit, snags, checks, progress, reports,
    events: scope === "owner" ? [] : events,
    telemetry: telemetry.snapshot(unitId),
    platform: platform(),
  };
}

const platform = () => ({
  storage: stores.label, storageMode: stores.mode, storageReason: stores.reason,
  gemini: hasGemini(), liveModel: config.liveModel, opsModel: config.opsModel, managedAgent: config.managedAgent,
  region: config.region,
});

/* --------------------------------- API ------------------------------------ */

app.get("/api/health", (c) => c.json({ ok: true, ...platform(), liveInspector: steering.hasLive(DEMO_UNIT_ID) }));

app.get("/api/demo/info", async (c) => {
  const unit = await engine.mustUnit(DEMO_UNIT_ID);
  const u = new URL(c.req.url);
  const proto = c.req.header("x-forwarded-proto")?.split(",")[0] ?? u.protocol.replace(":", "");
  const base = config.publicBaseUrl || `${proto}://${c.req.header("x-forwarded-host") ?? c.req.header("host") ?? u.host}`;
  return c.json({
    unitId: unit.id, name: unit.name, tokens: unit.tokens, platform: platform(),
    urls: { walk: `${base}/walk/${unit.tokens.inspector}`, ops: `${base}/ops`, unit: `${base}/unit/${unit.tokens.owner}` },
  });
});

app.post("/api/demo/reset", async (c) => {
  await ensureSeed(true);
  hub.broadcast(DEMO_UNIT_ID, { type: "reset" });
  return c.json({ ok: true });
});

app.post("/api/demo/simulate/:scenario", async (c) => {
  const u = DEMO_UNIT_ID;
  const say = (role: "user" | "model", text: string) => hub.broadcast(u, { type: "sim_utterance", role, text });
  const t = timer();
  const scenario = c.req.param("scenario");
  const result: any[] = [];
  const asSample = async (key: keyof typeof SAMPLES) => {
    const s = SAMPLES[key];
    say("user", `Entering ${s.room}.`);
    result.push(await engine.setActiveRoom(u, s.room, "simulation"));
    say("user", s.transcript);
    const r = await engine.reportSnag(u, { description: s.transcript, room: s.room, spec_code: s.specCode, source: "simulation", requestCapture: false }, "simulation");
    result.push(r);
    say("model", `Hold on — I see it. ${r.say}`);
    if (!r.waived && r.snag_id) {
      await engine.attachEvidence(u, r.snag_id, { data: fs.readFileSync(sampleFile(s.file)), contentType: "image/jpeg" }, null, { bboxHint: s.bbox });
    }
  };
  switch (scenario) {
    case "pass_kitchen":
      say("user", "Entering Kitchen.");
      result.push(await engine.setActiveRoom(u, "Kitchen", "simulation"));
      say("user", "Soft-close cabinet hinges flush, power sockets tested okay.");
      result.push(await engine.logCheck(u, { item: "Soft-close cabinet hinges flush, door alignment within 2mm", spec_code: "K-01" }, "simulation"));
      result.push(await engine.logCheck(u, { item: "13A power sockets tested — polarity & earth loop OK", spec_code: "EL-01" }, "simulation"));
      say("model", "Logged.");
      break;
    case "waived_pendant": {
      say("user", "Entering Living and Dining.");
      result.push(await engine.setActiveRoom(u, "Living & Dining", "simulation"));
      say("user", "Dining pendant light wire is just capped, no fitting.");
      const r = await engine.reportSnag(u, { description: "Dining pendant light wire capped, no light fitting installed", source: "simulation" }, "simulation");
      result.push(r);
      say("model", r.say);
      break;
    }
    case "quartz_gap":
      await asSample("quartz_gap");
      break;
    case "hollow_tile":
      await asSample("hollow_tile");
      break;
    case "laminate_peel":
      await asSample("laminate_peel");
      break;
    default:
      return c.json({ ok: false, error: "unknown scenario" }, 404);
  }
  telemetry.record(u, "liveTool", t(), `simulation · ${scenario}`);
  return c.json({ ok: true, result });
});

app.get("/api/ops/state", async (c) => c.json(await unitState(DEMO_UNIT_ID, "ops")));

app.get("/api/t/:token/state", async (c) => {
  const r = await byToken(c.req.param("token"));
  if (!r) return c.json({ ok: false, error: "unknown token" }, 404);
  return c.json({ role: r.role, ...(await unitState(r.unit.id, r.role)) });
});

const DecisionBody = z.object({
  type: z.enum(["FIX_ON_SITE", "ACCEPT_DLP", "REQUEST_CLOSEUP"]),
  crew: z.string().max(140).optional(),
  note: z.string().max(400).optional(),
  override: z.boolean().optional(),
});

app.post("/api/ops/snags/:snagId/decision", async (c) => {
  const body = DecisionBody.parse(await c.req.json());
  const r = await engine.decide(DEMO_UNIT_ID, c.req.param("snagId"), body.type as DecisionType, body);
  return c.json({ ok: true, already_decided: r.already_decided, snag: r.snag, steer: r.steer });
});

app.post("/api/ops/ask", async (c) => {
  const { question } = z.object({ question: z.string().min(2).max(500) }).parse(await c.req.json());
  const t = timer();
  const r = await askSite(DEMO_UNIT_ID, question);
  telemetry.record(DEMO_UNIT_ID, "opsAssistant", t(), r.mode);
  await engine.logEvent(DEMO_UNIT_ID, "ops_query", "ops", null, { question, mode: r.mode, tools: r.calls.map((x) => x.name) }, "ok", Math.round(t()));
  return c.json({ ok: true, ...r });
});

app.post("/api/t/:token/snags/:snagId/evidence", async (c) => {
  const r = await byToken(c.req.param("token"), "inspector");
  if (!r) return c.json({ ok: false, error: "inspector token required" }, 403);
  const form = await c.req.formData();
  const photo = await fileFrom(form.get("photo"));
  const clip = await fileFrom(form.get("clip"));
  if (!photo && !clip) return c.json({ ok: false, error: "photo or clip required" }, 400);
  const snag = await engine.attachEvidence(r.unit.id, c.req.param("snagId"), photo, clip);
  return c.json({ ok: true, snag });
});

app.post("/api/t/:token/quick-snap", async (c) => {
  const r = await byToken(c.req.param("token"), "inspector");
  if (!r) return c.json({ ok: false, error: "inspector token required" }, 403);
  const form = await c.req.formData();
  const photo = await fileFrom(form.get("photo"));
  if (!photo) return c.json({ ok: false, error: "photo required" }, 400);
  const clip = await fileFrom(form.get("clip"));
  const description = String(form.get("transcript") || "Quick Snap — defect flagged by inspector");
  const rep = await engine.reportSnag(r.unit.id, { description, room: (form.get("room") as string) || null, source: "quick_snap", requestCapture: false });
  if (rep.waived || !rep.snag_id) return c.json({ ...rep });
  const snag = await engine.attachEvidence(r.unit.id, rep.snag_id, photo, clip);
  return c.json({ ...rep, snag });
});

app.post("/api/t/:token/handover", async (c) => {
  const r = await byToken(c.req.param("token"));
  if (!r) return c.json({ ok: false, error: "unknown token" }, 404);
  const report = await startHandoverPack(r.unit.id, "");
  return c.json({ ok: true, report });
});

app.get("/api/qr", async (c) => {
  const url = c.req.query("url") ?? "";
  if (!/^https?:\/\//.test(url) || url.length > 500) return c.json({ ok: false }, 400);
  const svg = await QRCode.toString(url, { type: "svg", margin: 1, color: { dark: "#0B0F17", light: "#FFFFFF" } });
  return c.body(svg, 200, { "content-type": "image/svg+xml" });
});

/* -------------------------------- media ----------------------------------- */

app.get("/media/*", async (c) => {
  const key = decodeURIComponent(c.req.path.slice("/media/".length));
  const obj = await ctx.media.get(key).catch(() => null);
  if (!obj) return c.json({ ok: false, error: "not found" }, 404);
  const size = obj.data.length;
  const range = c.req.header("range");
  const headers: Record<string, string> = { "content-type": obj.contentType, "accept-ranges": "bytes", "cache-control": "private, max-age=300" };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m?.[1] ? Number(m[1]) : 0;
    let end = m?.[2] ? Number(m[2]) : size - 1;
    if (!m?.[1] && m?.[2]) {
      start = size - Number(m[2]);
      end = size - 1;
    }
    if (start >= size || end >= size || start > end) return c.body(null, 416, { "content-range": `bytes */${size}` });
    return c.body(new Uint8Array(obj.data.subarray(start, end + 1)), 206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) });
  }
  return c.body(new Uint8Array(obj.data), 200, { ...headers, "content-length": String(size) });
});

/* ------------------------------ static SPA -------------------------------- */

const MIME: Record<string, string> = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".woff2": "font/woff2", ".webm": "video/webm" };

app.get("*", (c) => {
  if (!fs.existsSync(WEB_DIST)) return c.text("Frontend not built. In dev, open the Vite server on :5173 (npm run dev).", 404);
  const rel = path.normalize(decodeURIComponent(c.req.path)).replace(/^(\.\.[/\\])+/, "");
  let file = path.join(WEB_DIST, rel);
  if (!file.startsWith(WEB_DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB_DIST, "index.html");
  const ext = path.extname(file);
  const immutable = rel.startsWith("/assets/");
  return c.body(fs.readFileSync(file), 200, { "content-type": MIME[ext] ?? "application/octet-stream", "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache" });
});

/* ------------------------------ server + ws -------------------------------- */

const server = serve({ fetch: app.fetch, port: config.port, hostname: "0.0.0.0" }, (info) => {
  console.log(`SnagLoop on http://0.0.0.0:${info.port} · storage=${stores.label} · gemini=${hasGemini() ? config.liveModel + " / " + config.opsModel : "OFF (fallbacks)"}`);
});

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname !== "/ws/hub" && url.pathname !== "/ws/live") return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => void onSocket(ws, url));
});

async function onSocket(ws: WebSocket, url: URL) {
  const token = url.searchParams.get("token");
  let unitId = DEMO_UNIT_ID;
  let role = (url.searchParams.get("role") ?? "ops") as Role;
  if (token) {
    const r = await byToken(token);
    if (!r) return ws.close(4403, "bad token");
    unitId = r.unit.id;
    role = r.role === "inspector" ? "walk" : "unit";
  } else if (role === "walk" || role === "unit") {
    return ws.close(4403, "token required");
  }

  const alive = setInterval(() => ws.readyState === 1 && ws.ping(), 25_000);
  ws.on("close", () => clearInterval(alive));

  if (url.pathname === "/ws/live") {
    if (role !== "walk") return ws.close(4403, "inspector token required");
    const s = new LiveInspectorSession(ws, unitId);
    await s.start();
    return;
  }

  hub.add(ws, role, unitId);
  ws.send(JSON.stringify({ type: "hello", role, unitId, platform: platform(), liveInspector: steering.hasLive(unitId) }));
  ws.on("message", (raw) => {
    try {
      const m = JSON.parse(raw.toString());
      if (m.type === "steer_ack" && typeof m.id === "string") steering.ack(m.id, m.kind === "heard" ? "heard" : "received");
    } catch {}
  });
}

const shutdown = () => {
  console.log("shutting down");
  wss.clients.forEach((c) => c.close(1001, "server restart"));
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
