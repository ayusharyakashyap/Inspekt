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
import { can, currentUser, homeFor, HttpError, makeSession, requireInspection, requireUser, scopeFor, sessionCookie, userFromCookieHeader } from "./auth.js";
import { DEFAULT_INSPECTION_ID, DEMO_SCENARIOS, ORGS, PROPERTIES, TEMPLATES, USERS, SEED_FINDINGS, SEED_CHECKS, SEED_INSPECTION_IDS, buildInspection, seedFindingDoc } from "./seed.js";
import * as engine from "./services/findingEngine.js";
import { steering } from "./services/steering.js";
import { LiveInspectorSession } from "./services/geminiLiveProxy.js";
import { askInspection } from "./services/opsAssistant.js";
import { startRecord } from "./services/managedAgentReport.js";
import * as concerns from "./services/concerns.js";
import { REQUIRED as SIGN_REQUIRED, signOff, snapshotOf, statements } from "./services/signoff.js";
import type { Inspection, User } from "./types.js";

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
  await ctx.data.putCatalog({ orgs: ORGS, properties: PROPERTIES, templates: TEMPLATES, users: USERS });
  for (const id of SEED_INSPECTION_IDS) {
    const existing = await ctx.data.getInspection(id);
    // Re-seed demo inspections written by an older schema (pre-assignments).
    if (existing?.assigned) hub.registerInspection(existing.id, existing.orgId);
    else await seedInspection(id);
  }
}
await ensureSeed();

const app = new Hono();

app.onError((err, c) => {
  console.error("[api]", c.req.method, c.req.path, err);
  const status = err instanceof HttpError ? err.status : err instanceof z.ZodError || /^unknown /.test(err.message) ? 400 : /not found/.test(err.message) ? 404 : 500;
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
  const [insp, findings, checks, events, reports, progress, concernList, comments] = await Promise.all([
    engine.mustInspection(id), ctx.data.listFindings(id), ctx.data.listChecks(id),
    ctx.data.listEvents(id, 80), ctx.data.listReports(id), engine.inspectionProgress(id),
    ctx.data.listConcerns(id), ctx.data.listComments(id),
  ]);
  const baseline = insp.baselineInspectionId ? await ctx.data.getInspection(insp.baselineInspectionId) : null;
  return {
    inspection: scope === "ops" ? insp : publicInspection(insp),
    baseline: baseline ? { id: baseline.id, title: baseline.title, scheduledFor: baseline.scheduledFor, status: baseline.status } : null,
    findings, checks, progress, reports,
    // The AI triage draft is for Ops only.
    concerns: scope === "ops" ? concernList : concernList.map(concerns.forClient),
    comments,
    // What each party would agree to, and what is open right now (shown before signing).
    signoff: { statements: statements(insp), required: SIGN_REQUIRED, current: await snapshotOf(insp) },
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

app.get("/api/health", (c) => c.json({ ok: true, ...platform(), demoMode: config.demoMode }));

/* ---- auth ---- */

const publicUser = (u: User) => ({ id: u.id, name: u.name, title: u.title, role: u.role, orgId: u.orgId });

/** Demo accounts for the persona picker, grouped by org. */
app.get("/api/auth/personas", async (c) => {
  if (!config.demoMode) return c.json({ ok: false, error: "demo mode off" }, 404);
  const [users, orgs] = await Promise.all([ctx.data.listUsers(), ctx.data.listOrgs()]);
  return c.json({
    admin: users.filter((u) => u.role === "admin").map(publicUser),
    orgs: orgs.map((o) => ({ id: o.id, name: o.name, kind: o.kind, users: users.filter((u) => u.orgId === o.id).map(publicUser) })),
  });
});

app.post("/api/auth/demo-login", async (c) => {
  if (!config.demoMode) return c.json({ ok: false, error: "demo mode off" }, 404);
  const { userId } = z.object({ userId: z.string().min(1).max(80) }).parse(await c.req.json());
  const user = await ctx.data.getUser(userId);
  if (!user) return c.json({ ok: false, error: "unknown user" }, 404);
  sessionCookie(c, makeSession(user.id));
  return c.json({ ok: true, user: publicUser(user), home: homeFor(user) });
});

app.post("/api/auth/logout", (c) => {
  sessionCookie(c, null);
  return c.json({ ok: true });
});

app.get("/api/auth/me", async (c) => {
  const user = await currentUser(c);
  if (!user) return c.json({ user: null, demoMode: config.demoMode });
  const org = user.orgId ? (await ctx.data.listOrgs()).find((o) => o.id === user.orgId) ?? null : null;
  return c.json({ user: publicUser(user), org, home: homeFor(user), demoMode: config.demoMode });
});

/** The signed-in user's inspections, each with the link they should open. */
app.get("/api/me/inspections", async (c) => {
  const user = await requireUser(c);
  const all = await ctx.data.listInspections(user.role === "admin" ? undefined : user.orgId ?? undefined);
  const mine = all.filter((i) => can(user, i, "read"));
  return c.json({
    inspections: await Promise.all(mine.map(async (i) => ({
      ...(await inspectionSummary(i)),
      link: user.role === "worker" ? `/walk/${i.tokens.worker}` : user.role === "client" ? `/client/${i.tokens.client}` : `/ops/${i.id}`,
    }))),
  });
});

/* ---- portfolio ---- */

/** Orgs with their templates and inspection summaries — admin sees every org, everyone else only their own. */
app.get("/api/orgs", async (c) => {
  const user = await requireUser(c);
  const [orgs, templates, inspections] = await Promise.all([ctx.data.listOrgs(), ctx.data.listTemplates(), ctx.data.listInspections()]);
  return c.json({
    orgs: await Promise.all(orgs.filter((o) => user.role === "admin" || o.id === user.orgId).map(async (o) => ({
      ...o,
      templates: templates.filter((t) => t.orgId === o.id).map((t) => ({ id: t.id, type: t.type, name: t.name, description: t.description, version: t.version })),
      inspections: await Promise.all(inspections.filter((i) => i.orgId === o.id && can(user, i, "read")).map(inspectionSummary)),
    }))),
    platform: platform(),
  });
});

app.get("/api/orgs/:orgId/inspections", async (c) => {
  const user = await requireUser(c, ["ops", "admin"]);
  const orgId = c.req.param("orgId");
  if (user.role !== "admin" && user.orgId !== orgId) throw new HttpError(403, "not your org");
  const list = await ctx.data.listInspections(orgId);
  return c.json({ inspections: await Promise.all(list.map(inspectionSummary)) });
});

app.get("/api/templates/:templateId", async (c) => {
  const user = await requireUser(c);
  const t = (await ctx.data.listTemplates()).find((x) => x.id === c.req.param("templateId"));
  if (!t || (user.role !== "admin" && t.orgId !== user.orgId)) return c.json({ ok: false, error: "template not found" }, 404);
  return c.json(t);
});

/* ---- inspections (session-scoped) ---- */

app.get("/api/inspections/:id/state", async (c) => {
  const { user, insp } = await requireInspection(c, c.req.param("id"), "read");
  const scope = scopeFor(user);
  return c.json({ role: scope, user: publicUser(user), ...(await inspectionState(insp.id, scope)) });
});

const DecisionBody = z.object({
  type: z.string().min(2).max(60),
  crew: z.string().max(140).optional(),
  note: z.string().max(400).optional(),
  override: z.boolean().optional(),
});

app.post("/api/inspections/:id/findings/:findingId/decision", async (c) => {
  const { user, insp } = await requireInspection(c, c.req.param("id"), "decide");
  const body = DecisionBody.parse(await c.req.json());
  const r = await engine.decide(insp.id, c.req.param("findingId"), body.type, { ...body, by: `${user.name} (${insp.template.vocabulary.ops})` });
  return c.json({ ok: true, already_decided: r.already_decided, finding: r.finding, steer: r.steer });
});

const CostBody = z.object({ amount: z.number().nonnegative().max(10_000_000).nullable(), note: z.string().max(400).optional() });

app.post("/api/inspections/:id/findings/:findingId/cost", async (c) => {
  const { user, insp } = await requireInspection(c, c.req.param("id"), "decide");
  const body = CostBody.parse(await c.req.json());
  const finding = await engine.setCost(insp.id, c.req.param("findingId"), { ...body, by: user.name });
  return c.json({ ok: true, finding });
});

app.post("/api/inspections/:id/ask", async (c) => {
  const { user, insp } = await requireInspection(c, c.req.param("id"), "decide");
  const id = insp.id;
  const { question } = z.object({ question: z.string().min(2).max(500) }).parse(await c.req.json());
  const t = timer();
  const r = await askInspection(id, question);
  telemetry.record(id, "opsAssistant", t(), r.mode);
  await engine.logEvent(id, "ops_query", user.name, null, { question, mode: r.mode, tools: r.calls.map((x) => x.name) }, "ok", Math.round(t()));
  return c.json({ ok: true, ...r });
});

app.post("/api/inspections/:id/record", async (c) => {
  const { insp } = await requireInspection(c, c.req.param("id"), "record");
  return c.json({ ok: true, report: await startRecord(insp.id, "") });
});

app.post("/api/inspections/:id/status", async (c) => {
  const { user, insp } = await requireInspection(c, c.req.param("id"), "manage");
  const { status } = z.object({ status: z.enum(["scheduled", "in_progress", "completed"]) }).parse(await c.req.json());
  await ctx.data.patchInspection(insp.id, { status });
  await engine.logEvent(insp.id, `inspection_${status}`, user.name, null, {});
  hub.broadcast(insp.id, { type: "inspection_status", status });
  return c.json({ ok: true, status });
});

/* ---- client concerns + comment threads ---- */

const author = (user: User, via: "session" | "magic_link" = "session"): concerns.Author => ({ userId: user.id, name: user.name, role: user.role, via });

async function concernForm(c: { req: { header: (k: string) => string | undefined; formData: () => Promise<FormData>; json: () => Promise<any> } }) {
  if ((c.req.header("content-type") ?? "").includes("multipart/form-data")) {
    const form = await c.req.formData();
    return { text: String(form.get("text") ?? ""), room: (form.get("room") as string) || null, photo: await fileFrom(form.get("photo")) };
  }
  const b = z.object({ text: z.string().min(2).max(2000), room: z.string().max(80).nullable().optional() }).parse(await c.req.json());
  return { text: b.text, room: b.room ?? null, photo: null };
}

app.post("/api/inspections/:id/concerns", async (c) => {
  const { user, insp } = await requireInspection(c, c.req.param("id"), "concern");
  const concern = await concerns.raiseConcern(insp.id, await concernForm(c), author(user));
  return c.json({ ok: true, concern: scopeFor(user) === "ops" ? concern : concerns.forClient(concern) });
});

const RespondBody = z.object({ text: z.string().min(1).max(2000), aiDrafted: z.boolean().optional(), resolve: z.boolean().optional() });

app.post("/api/inspections/:id/concerns/:concernId/respond", async (c) => {
  const { user, insp } = await requireInspection(c, c.req.param("id"), "decide");
  const body = RespondBody.parse(await c.req.json());
  return c.json({ ok: true, ...(await concerns.respondToConcern(insp.id, c.req.param("concernId"), body, author(user))) });
});

app.post("/api/inspections/:id/concerns/:concernId/convert", async (c) => {
  const { user, insp } = await requireInspection(c, c.req.param("id"), "decide");
  return c.json({ ok: true, ...(await concerns.convertConcern(insp.id, c.req.param("concernId"), author(user))) });
});

const CommentBody = z.object({ text: z.string().min(1).max(2000) });

app.post("/api/inspections/:id/threads/:threadId/comments", async (c) => {
  const { user, insp } = await requireInspection(c, c.req.param("id"), "comment");
  const { text } = CommentBody.parse(await c.req.json());
  return c.json({ ok: true, comment: await concerns.addComment(insp.id, c.req.param("threadId"), text, author(user)) });
});

/* ---- sign-off ---- */

const SignBody = z.object({ name: z.string().max(80).optional(), note: z.string().max(500).optional() });

/** Signs as the caller's own party: worker → worker, client → client, ops/admin → ops (countersign). */
app.post("/api/inspections/:id/signoff", async (c) => {
  const { user, insp } = await requireInspection(c, c.req.param("id"), "sign");
  const { note } = SignBody.parse(await c.req.json().catch(() => ({})));
  const party = scopeFor(user);
  return c.json({ ok: true, ...(await signOff(insp.id, party, { name: user.name, userId: user.id, via: "session" }, note)) });
});

app.post("/api/t/:token/signoff", async (c) => {
  const r = await byToken(c.req.param("token"));
  if (!r) return c.json({ ok: false, error: "unknown token" }, 404);
  const { name, note } = SignBody.parse(await c.req.json().catch(() => ({})));
  return c.json({ ok: true, ...(await signOff(r.inspection.id, r.role, { name: name || r.inspection.parties[r.role], userId: null, via: "magic_link" }, note)) });
});

/* ---- token links: worker (/walk/:token) and client (/client/:token) ---- */

app.post("/api/t/:token/concerns", async (c) => {
  const r = await byToken(c.req.param("token"), "client");
  if (!r) return c.json({ ok: false, error: "client token required" }, 403);
  const by: concerns.Author = { userId: null, name: r.inspection.parties.client, role: "client", via: "magic_link" };
  const concern = await concerns.raiseConcern(r.inspection.id, await concernForm(c), by);
  return c.json({ ok: true, concern: concerns.forClient(concern) });
});

app.post("/api/t/:token/threads/:threadId/comments", async (c) => {
  const r = await byToken(c.req.param("token"));
  if (!r) return c.json({ ok: false, error: "unknown token" }, 404);
  const { text } = CommentBody.parse(await c.req.json());
  const name = r.role === "worker" ? r.inspection.parties.worker : r.inspection.parties.client;
  return c.json({ ok: true, comment: await concerns.addComment(r.inspection.id, c.req.param("threadId"), text, { userId: null, name, role: r.role, via: "magic_link" }) });
});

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

/* ---- demo helpers (judge studio) — admin, or ops of the inspection's org ---- */

async function requireDemo(c: Parameters<typeof requireUser>[0], inspectionId?: string) {
  if (!config.demoMode) throw new HttpError(404, "demo mode off");
  const user = await requireUser(c, ["admin", "ops"]);
  if (inspectionId && user.role === "ops") {
    const insp = await ctx.data.getInspection(inspectionId);
    if (!insp || insp.orgId !== user.orgId) throw new HttpError(403, "not your org");
  }
  return user;
}

app.get("/api/demo/info", async (c) => {
  const id = c.req.query("inspection") || DEFAULT_INSPECTION_ID;
  await requireDemo(c, id);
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
  const user = await requireDemo(c, id);
  if (!id && user.role !== "admin") throw new HttpError(403, "only admin can reset everything");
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
  await requireDemo(c, id);
  const s = (DEMO_SCENARIOS[id] ?? []).find((x) => x.id === c.req.param("scenario"));
  if (!s) return c.json({ ok: false, error: "unknown scenario" }, 404);
  const say = (role: "user" | "model", text: string) => hub.broadcast(id, { type: "sim_utterance", role, text });
  const t = timer();
  const result: any[] = [];
  if (s.tone === "concern") {
    const insp = await engine.mustInspection(id);
    const concern = await concerns.raiseConcern(id, { text: s.say, room: s.room }, { userId: null, name: insp.parties.client, role: "client", via: "simulation" });
    telemetry.record(id, "liveTool", t(), `simulation · ${s.id}`);
    return c.json({ ok: true, result: [{ concern }] });
  }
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
  wss.handleUpgrade(req, socket, head, (ws) => void onSocket(ws, url, req.headers.cookie));
});

async function onSocket(ws: WebSocket, url: URL, cookieHeader: string | undefined) {
  const token = url.searchParams.get("token");
  let inspectionId: string | null = url.searchParams.get("inspection");
  const orgId: string | null = url.searchParams.get("org");
  let role = (url.searchParams.get("role") ?? "ops") as HubRole;
  if (token) {
    const r = await byToken(token);
    if (!r) return ws.close(4403, "bad token");
    inspectionId = r.inspection.id;
    role = r.role;
  } else {
    // Session-based subscription (ops console, studio, or a signed-in worker/client).
    const user = await userFromCookieHeader(cookieHeader);
    if (!user) return ws.close(4401, "login required");
    if (inspectionId) {
      const insp = await ctx.data.getInspection(inspectionId);
      if (!insp || !can(user, insp, "read")) return ws.close(4403, "forbidden");
      role = scopeFor(user) === "ops" ? (role === "studio" ? "studio" : "ops") : (scopeFor(user) as HubRole);
    } else if (orgId) {
      if (user.role !== "admin" && (user.role !== "ops" || user.orgId !== orgId)) return ws.close(4403, "forbidden");
      role = "ops";
    } else return ws.close(4400, "inspection or org required");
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
