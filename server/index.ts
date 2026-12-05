import fs from "node:fs";
import { randomUUID } from "node:crypto";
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
import { hub, type HubRole } from "./hub.js";
import { telemetry, timer } from "./telemetry.js";
import { DEFAULT_INSPECTION_ID, DEMO_SCENARIOS, ORGS, PROPERTIES, TEMPLATES, SEED_FINDINGS, SEED_CHECKS, SEED_INSPECTION_IDS, buildInspection, seedFindingDoc } from "./seed.js";
import * as engine from "./services/findingEngine.js";
import { steering } from "./services/steering.js";
import { LiveInspectorSession } from "./services/geminiLiveProxy.js";
import { askInspection } from "./services/opsAssistant.js";
import { startRecord } from "./services/managedAgentReport.js";
import type { Inspection } from "./types.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), fileURLToPath(import.meta.url).includes(`${path.sep}dist${path.sep}`) ? "../.." : "..");
const WEB_DIST = path.join(ROOT, "dist/web");

const stores = await initStores();
ctx.setStores(stores);

function sampleFile(name: string) {
  for (const p of [path.join(WEB_DIST, "samples", name), path.join(ROOT, "web/public/samples", name)]) if (fs.existsSync(p)) return p;
  throw new Error(`sample ${name} missing — run npm run build:samples`);
}

/* --------------------------------- seeding --------------------------------- */

/** (Re)builds one demo inspection from seed data, including any findings/checks already recorded in a completed baseline. */
async function seedInspection(id: string) {
  const insp = buildInspection(id);
  await ctx.data.resetInspection(insp);
  hub.registerInspection(insp.id, insp.orgId);
  telemetry.reset(id);
  await engine.logEvent(id, "inspection_created", "system", null, { template: insp.template.id, templateVersion: insp.template.version, baseline: insp.baselineInspectionId, storage: stores.label });
  const seeds = SEED_FINDINGS.filter((f) => f.inspectionId === id);
  let seq = 0;
  for (const sf of seeds) {
    seq++;
    const at = insp.scheduledFor;
    const f = seedFindingDoc(sf, seq, insp.template.vocabulary.findingPrefix, `${insp.parties.ops} (${insp.template.vocabulary.ops})`, at);
    f.decision!.label = insp.template.resolutions.find((r) => r.id === sf.decision)?.label ?? sf.decision;
    f.decisionHistory = [f.decision!];
    await ctx.data.putFinding(f);
    await ctx.data.patchInspection(id, { findingSeq: seq });
    await engine.logEvent(id, "finding_opened", "worker", f.room, { findingId: f.id, ref: f.ref, description: f.transcript, checklistCode: f.checklistCode, source: "seed" });
    if (sf.samplePhoto) {
      const data = fs.readFileSync(sampleFile(sf.samplePhoto.file));
      const key = `inspections/${id}/findings/${f.ref}-seed/photo-1.jpg`;
      await ctx.media.put(key, data, "image/jpeg");
      const ev = { kind: "photo" as const, key, sha256: engine.sha256(data), bytes: data.length, contentType: "image/jpeg", uploadedBy: insp.parties.worker, uploadedAt: at };
      await ctx.data.patchFinding(id, f.id, { photoKey: key, evidence: [ev] });
      await engine.logEvent(id, "evidence_uploaded", "worker", f.room, { findingId: f.id, ref: f.ref, evidence: [{ kind: "photo", sha256: ev.sha256, bytes: ev.bytes, location: ctx.media.locate(key) }] });
    }
    await engine.logEvent(id, "ops_decision", "ops", f.room, { findingId: f.id, ref: f.ref, decision: sf.decision });
  }
  for (const c of SEED_CHECKS.filter((c) => c.inspectionId === id)) {
    await ctx.data.addCheck({ ...c, id: randomUUID(), createdAt: insp.scheduledFor });
    await engine.logEvent(id, "check_passed", "worker", c.room, { item: c.item, checklistCode: c.checklistCode });
  }
  if (insp.status === "completed") await engine.logEvent(id, "inspection_completed", "system", null, {});
}

async function ensureSeed() {
  await ctx.data.putCatalog({ orgs: ORGS, properties: PROPERTIES, templates: TEMPLATES });
  for (const id of SEED_INSPECTION_IDS) {
    const existing = await ctx.data.getInspection(id);
    if (existing) hub.registerInspection(existing.id, existing.orgId);
    else await seedInspection(id);
  }
}
await ensureSeed();

const app = new Hono();

app.onError((err, c) => {
  console.error("[api]", c.req.method, c.req.path, err);
  const status = err instanceof z.ZodError || /^unknown /.test(err.message) ? 400 : /not found/.test(err.message) ? 404 : 500;
  return c.json({ ok: false, error: err.message }, status);
});

/* ------------------------------- helpers ---------------------------------- */

async function byToken(token: string, need?: "worker" | "client") {
  const r = await ctx.data.findInspectionByToken(token);
  if (!r || (need && r.role !== need)) return null;
  hub.registerInspection(r.inspection.id, r.inspection.orgId);
  return r;
}

async function fileFrom(v: unknown) {
  if (v && typeof v === "object" && "arrayBuffer" in v) {
    const f = v as File;
    if (f.size === 0) return null;
    return { data: Buffer.from(await f.arrayBuffer()), contentType: f.type || "application/octet-stream" };
  }
  return null;
}

const publicInspection = (i: Inspection) => {
  const { tokens, ...rest } = i;
  return rest;
};

async function inspectionState(id: string, scope: "ops" | "client" | "worker") {
  const [insp, findings, checks, events, reports, progress] = await Promise.all([
    engine.mustInspection(id), ctx.data.listFindings(id), ctx.data.listChecks(id),
    ctx.data.listEvents(id, 80), ctx.data.listReports(id), engine.inspectionProgress(id),
  ]);
  const baseline = insp.baselineInspectionId ? await ctx.data.getInspection(insp.baselineInspectionId) : null;
  return {
    inspection: scope === "ops" ? insp : publicInspection(insp),
    baseline: baseline ? { id: baseline.id, title: baseline.title, scheduledFor: baseline.scheduledFor, status: baseline.status } : null,
    findings, checks, progress, reports,
    events: scope === "client" ? [] : events,
    telemetry: telemetry.snapshot(id),
    platform: platform(),
  };
}

const platform = () => ({
  storage: stores.label, storageMode: stores.mode, storageReason: stores.reason,
  gemini: hasGemini(), liveModel: config.liveModel, opsModel: config.opsModel, managedAgent: config.managedAgent,
  region: config.region,
});

function baseUrl(c: { req: { url: string; header: (k: string) => string | undefined } }) {
  const u = new URL(c.req.url);
  const proto = c.req.header("x-forwarded-proto")?.split(",")[0] ?? u.protocol.replace(":", "");
  return config.publicBaseUrl || `${proto}://${c.req.header("x-forwarded-host") ?? c.req.header("host") ?? u.host}`;
}

async function inspectionSummary(i: Inspection) {
  const p = await engine.inspectionProgress(i.id);
  return {
    id: i.id, orgId: i.orgId, type: i.type, title: i.title, status: i.status, scheduledFor: i.scheduledFor,
    property: i.property, parties: i.parties, templateName: i.template.name, vocabulary: i.template.vocabulary,
    baselineInspectionId: i.baselineInspectionId, activeRoom: i.activeRoom, totals: p.totals,
    liveWorker: steering.hasLive(i.id),
  };
}

/* --------------------------------- API ------------------------------------ */

app.get("/api/health", (c) => c.json({ ok: true, ...platform() }));

/** Orgs with their templates and inspection summaries (portfolio / persona picker). */
app.get("/api/orgs", async (c) => {
  const [orgs, templates, inspections] = await Promise.all([ctx.data.listOrgs(), ctx.data.listTemplates(), ctx.data.listInspections()]);
  return c.json({
    orgs: await Promise.all(orgs.map(async (o) => ({
      ...o,
      templates: templates.filter((t) => t.orgId === o.id).map((t) => ({ id: t.id, type: t.type, name: t.name, description: t.description, version: t.version })),
      inspections: await Promise.all(inspections.filter((i) => i.orgId === o.id).map(inspectionSummary)),
    }))),
    platform: platform(),
  });
});

app.get("/api/orgs/:orgId/inspections", async (c) => {
  const list = await ctx.data.listInspections(c.req.param("orgId"));
  return c.json({ inspections: await Promise.all(list.map(inspectionSummary)) });
});

app.get("/api/templates/:templateId", async (c) => {
  const t = (await ctx.data.listTemplates()).find((x) => x.id === c.req.param("templateId"));
  return t ? c.json(t) : c.json({ ok: false, error: "template not found" }, 404);
});

/* ---- ops (open in the demo; scoped by auth in the next step) ---- */

app.get("/api/inspections/:id/state", async (c) => c.json({ role: "ops", ...(await inspectionState(c.req.param("id"), "ops")) }));

const DecisionBody = z.object({
  type: z.string().min(2).max(60),
  crew: z.string().max(140).optional(),
  note: z.string().max(400).optional(),
  override: z.boolean().optional(),
});

app.post("/api/inspections/:id/findings/:findingId/decision", async (c) => {
  const body = DecisionBody.parse(await c.req.json());
  const r = await engine.decide(c.req.param("id"), c.req.param("findingId"), body.type, body);
  return c.json({ ok: true, already_decided: r.already_decided, finding: r.finding, steer: r.steer });
});

const CostBody = z.object({ amount: z.number().nonnegative().max(10_000_000).nullable(), note: z.string().max(400).optional() });

app.post("/api/inspections/:id/findings/:findingId/cost", async (c) => {
  const body = CostBody.parse(await c.req.json());
  const finding = await engine.setCost(c.req.param("id"), c.req.param("findingId"), body);
  return c.json({ ok: true, finding });
});

app.post("/api/inspections/:id/ask", async (c) => {
  const id = c.req.param("id");
  const { question } = z.object({ question: z.string().min(2).max(500) }).parse(await c.req.json());
  const t = timer();
  const r = await askInspection(id, question);
  telemetry.record(id, "opsAssistant", t(), r.mode);
  await engine.logEvent(id, "ops_query", "ops", null, { question, mode: r.mode, tools: r.calls.map((x) => x.name) }, "ok", Math.round(t()));
  return c.json({ ok: true, ...r });
});

app.post("/api/inspections/:id/record", async (c) => c.json({ ok: true, report: await startRecord(c.req.param("id"), "") }));

app.post("/api/inspections/:id/status", async (c) => {
  const { status } = z.object({ status: z.enum(["scheduled", "in_progress", "completed"]) }).parse(await c.req.json());
  const id = c.req.param("id");
  const insp = await ctx.data.patchInspection(id, { status });
  await engine.logEvent(id, `inspection_${status}`, "ops", null, {});
  hub.broadcast(id, { type: "inspection_status", status });
  return c.json({ ok: true, status: insp.status });
});

/* ---- token links: worker (/walk/:token) and client (/client/:token) ---- */

app.get("/api/t/:token/state", async (c) => {
  const r = await byToken(c.req.param("token"));
  if (!r) return c.json({ ok: false, error: "unknown token" }, 404);
  return c.json({ role: r.role, ...(await inspectionState(r.inspection.id, r.role)) });
});

app.post("/api/t/:token/findings/:findingId/evidence", async (c) => {
  const r = await byToken(c.req.param("token"), "worker");
  if (!r) return c.json({ ok: false, error: "worker token required" }, 403);
  const form = await c.req.formData();
  const photo = await fileFrom(form.get("photo"));
  const clip = await fileFrom(form.get("clip"));
  if (!photo && !clip) return c.json({ ok: false, error: "photo or clip required" }, 400);
  const finding = await engine.attachEvidence(r.inspection.id, c.req.param("findingId"), photo, clip, { by: r.inspection.parties.worker });
  return c.json({ ok: true, finding });
});

app.post("/api/t/:token/quick-snap", async (c) => {
  const r = await byToken(c.req.param("token"), "worker");
  if (!r) return c.json({ ok: false, error: "worker token required" }, 403);
  const form = await c.req.formData();
  const photo = await fileFrom(form.get("photo"));
  if (!photo) return c.json({ ok: false, error: "photo required" }, 400);
  const clip = await fileFrom(form.get("clip"));
  const description = String(form.get("transcript") || "Quick Snap — flagged by worker");
  const rep = await engine.reportFinding(r.inspection.id, { description, room: (form.get("room") as string) || null, source: "quick_snap", requestCapture: false });
  if (rep.known || !rep.finding_id) return c.json({ ...rep });
  const finding = await engine.attachEvidence(r.inspection.id, rep.finding_id, photo, clip, { by: r.inspection.parties.worker });
  return c.json({ ...rep, finding });
});

app.post("/api/t/:token/record", async (c) => {
  const r = await byToken(c.req.param("token"));
  if (!r) return c.json({ ok: false, error: "unknown token" }, 404);
  return c.json({ ok: true, report: await startRecord(r.inspection.id, "") });
});

/* ---- demo helpers (judge studio) ---- */

app.get("/api/demo/info", async (c) => {
  const id = c.req.query("inspection") || DEFAULT_INSPECTION_ID;
  const insp = await engine.mustInspection(id);
  const base = baseUrl(c);
  return c.json({
    inspectionId: insp.id, title: insp.title, orgId: insp.orgId, tokens: insp.tokens, platform: platform(),
    scenarios: (DEMO_SCENARIOS[id] ?? []).map(({ id, label, tone }) => ({ id, label, tone })),
    urls: { walk: `${base}/walk/${insp.tokens.worker}`, ops: `${base}/ops/${insp.id}`, client: `${base}/client/${insp.tokens.client}` },
  });
});

app.post("/api/demo/reset", async (c) => {
  const id = c.req.query("inspection");
  const ids = id ? [id] : SEED_INSPECTION_IDS;
  for (const x of ids) {
    if (!SEED_INSPECTION_IDS.includes(x)) return c.json({ ok: false, error: "not a demo inspection" }, 404);
    await seedInspection(x);
    hub.broadcast(x, { type: "reset" });
  }
  return c.json({ ok: true, reset: ids });
});

app.post("/api/demo/:inspectionId/simulate/:scenario", async (c) => {
  const id = c.req.param("inspectionId");
  const s = (DEMO_SCENARIOS[id] ?? []).find((x) => x.id === c.req.param("scenario"));
  if (!s) return c.json({ ok: false, error: "unknown scenario" }, 404);
  const say = (role: "user" | "model", text: string) => hub.broadcast(id, { type: "sim_utterance", role, text });
  const t = timer();
  const result: any[] = [];
  say("user", `Entering ${s.room}.`);
  result.push(await engine.setActiveRoom(id, s.room, "simulation"));
  say("user", s.say);
  if (s.checks) {
    for (const ch of s.checks) result.push(await engine.logCheck(id, { item: ch.item, checklist_code: ch.code }, "simulation"));
    say("model", "Logged.");
  } else {
    const r = await engine.reportFinding(id, { description: s.say, room: s.room, checklist_code: s.checklistCode ?? null, source: "simulation", requestCapture: false }, "simulation");
    result.push(r);
    say("model", s.sample && !r.known ? `Hold on — I see it. ${r.say}` : r.say);
    if (!r.known && r.finding_id && s.sample) {
      await engine.attachEvidence(id, r.finding_id, { data: fs.readFileSync(sampleFile(s.sample.file)), contentType: "image/jpeg" }, null, { bboxHint: s.sample.bbox, by: "simulation" });
    }
  }
  telemetry.record(id, "liveTool", t(), `simulation · ${s.id}`);
  return c.json({ ok: true, result });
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
  console.log(`Inspekt on http://0.0.0.0:${info.port} · storage=${stores.label} · gemini=${hasGemini() ? config.liveModel + " / " + config.opsModel : "OFF (fallbacks)"}`);
});

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname !== "/ws/hub" && url.pathname !== "/ws/live") return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => void onSocket(ws, url));
});

async function onSocket(ws: WebSocket, url: URL) {
  const token = url.searchParams.get("token");
  let inspectionId: string | null = url.searchParams.get("inspection");
  const orgId: string | null = url.searchParams.get("org");
  let role = (url.searchParams.get("role") ?? "ops") as HubRole;
  if (token) {
    const r = await byToken(token);
    if (!r) return ws.close(4403, "bad token");
    inspectionId = r.inspection.id;
    role = r.role;
  } else if (role === "worker" || role === "client") {
    return ws.close(4403, "token required");
  } else if (!inspectionId && !orgId) {
    inspectionId = DEFAULT_INSPECTION_ID;
  }
  if (inspectionId) await engine.mustInspection(inspectionId).catch(() => null);

  const alive = setInterval(() => ws.readyState === 1 && ws.ping(), 25_000);
  ws.on("close", () => clearInterval(alive));

  if (url.pathname === "/ws/live") {
    if (role !== "worker" || !inspectionId) return ws.close(4403, "worker token required");
    const s = new LiveInspectorSession(ws, inspectionId);
    await s.start();
    return;
  }

  hub.add(ws, role, { inspectionId: inspectionId ?? null, orgId: inspectionId ? null : orgId });
  ws.send(JSON.stringify({ type: "hello", role, inspectionId, orgId, platform: platform(), liveWorker: inspectionId ? steering.hasLive(inspectionId) : false }));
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
