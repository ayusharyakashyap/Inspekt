/**
 * The domain core. Every surface (Gemini Live tools, local intent fallback, Quick Snap, simulation bar, Ops)
 * goes through these functions, so every path writes the same Firestore docs + immutable events.
 */
import { randomUUID } from "node:crypto";
import { ctx } from "../ctx.js";
import { hub } from "../hub.js";
import { telemetry, timer } from "../telemetry.js";
import type { Unit, Snag, Check, Decision, DecisionType, SpecItem, Waiver, BBox } from "../types.js";
import { assessSnag } from "./geminiNeonAssessor.js";
import { steering } from "./steering.js";

const now = () => new Date().toISOString();
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

export async function mustUnit(unitId: string): Promise<Unit> {
  const u = await ctx.data.getUnit(unitId);
  if (!u) throw new Error(`unit ${unitId} not found`);
  return u;
}

export async function logEvent(
  unitId: string,
  event_type: string,
  actor: string,
  room: string | null,
  payload: Record<string, unknown>,
  status: "ok" | "needs_review" = "ok",
  latency_ms: number | null = null,
) {
  try {
    const ev = await ctx.data.appendEvent(unitId, { event_type, actor, room, payload, status, latency_ms });
    hub.broadcast(unitId, { type: "event", event: ev });
    return ev;
  } catch (e) {
    console.error("[events] append failed", e);
    return null;
  }
}

/* ------------------------------- matching -------------------------------- */

export function matchRoom(unit: Unit, input?: string | null) {
  if (!input) return null;
  const q = norm(input);
  const aliases: Record<string, string[]> = {
    "living-dining": ["living", "dining", "hall", "living room"],
    kitchen: ["kitchen"],
    "service-yard": ["service yard", "yard", "utility"],
    "master-bedroom": ["master bedroom", "master room", "main bedroom"],
    "master-bathroom": ["master bath", "master bathroom", "ensuite", "en suite", "master toilet"],
    "bedroom-2": ["bedroom 2", "bedroom two", "second bedroom", "common bedroom", "study"],
    "common-bathroom": ["common bath", "common bathroom", "common toilet", "guest toilet"],
  };
  const exact = unit.rooms.find((r) => norm(r.name) === q);
  if (exact) return exact;
  // Longest alias match wins (so "master bathroom" beats "master").
  let best: { room: Unit["rooms"][number]; len: number } | null = null;
  for (const r of unit.rooms) {
    for (const a of aliases[r.id] ?? [norm(r.name)]) {
      if (q.includes(a) && (!best || a.length > best.len)) best = { room: r, len: a.length };
    }
  }
  return best?.room ?? null;
}

const SPEC_KEYWORDS: Record<string, string[]> = {
  "K-01": ["hinge", "cabinet", "door align", "soft close", "soft-close", "drawer"],
  "K-02": ["quartz", "backsplash", "countertop", "counter top", "silicone", "sintered", "joint gap"],
  "K-03": ["tile", "hollow", "lippage", "tapping", "floor"],
  "MB-01": ["shower", "screen", "glass", "seal", "leak", "tempered"],
  "MBR-01": ["wardrobe", "laminate", "edge banding", "edge-banding", "walnut", "peel"],
  "EL-01": ["socket", "power point", "outlet", "polarity", "earth", "switch", "13a"],
};

export function matchSpec(unit: Unit, text: string, room?: string | null): SpecItem | null {
  const t = norm(text);
  let best: { spec: SpecItem; score: number } | null = null;
  for (const spec of unit.specs) {
    let score = 0;
    for (const k of SPEC_KEYWORDS[spec.code] ?? []) if (t.includes(norm(k))) score += 2;
    if (room && (spec.room.includes(room) || (room.includes("Bath") && spec.code === "K-03"))) score += 1;
    if (score > 1 && (!best || score > best.score)) best = { spec, score };
  }
  return best?.spec ?? null;
}

export function matchWaiver(unit: Unit, text: string, room?: string | null): Waiver | null {
  const t = norm(text);
  let best: { w: Waiver; score: number } | null = null;
  for (const w of unit.waivers) {
    const hits = w.keywords.filter((k) => t.includes(norm(k))).length;
    const sameRoom = !!room && w.room === room;
    const ok = hits >= 2 || (hits >= 1 && sameRoom);
    if (ok && (!best || hits > best.score)) best = { w, score: hits };
  }
  return best?.w ?? null;
}

/* ------------------------------- tools ----------------------------------- */

export async function setActiveRoom(unitId: string, roomInput: string, actor = "inspector") {
  const unit = await mustUnit(unitId);
  const room = matchRoom(unit, roomInput);
  if (!room) {
    await logEvent(unitId, "room_not_found", actor, null, { input: roomInput }, "needs_review");
    return { ok: false, error: `No room matching "${roomInput}". Rooms: ${unit.rooms.map((r) => r.name).join(", ")}` };
  }
  await ctx.data.patchUnit(unitId, { activeRoom: room.name });
  const specs = unit.specs.filter((s) => room.specCodes.includes(s.code));
  const waivers = unit.waivers.filter((w) => w.room === room.name);
  await logEvent(unitId, "room_entered", actor, room.name, { specCodes: room.specCodes });
  hub.broadcast(unitId, { type: "unit", unit: { ...unit, activeRoom: room.name } });
  return {
    ok: true,
    room: room.name,
    specs: specs.map((s) => `${s.code} ${s.title}: ${s.tolerance}`),
    waivers: waivers.map((w) => `${w.id}: ${w.text}`),
  };
}

export async function logCheck(unitId: string, args: { item: string; room?: string | null; spec_code?: string | null }, actor = "inspector") {
  const unit = await mustUnit(unitId);
  const room = (args.room && matchRoom(unit, args.room)?.name) || unit.activeRoom;
  if (!room) return { ok: false, error: "No active room. Ask the inspector which room they are in." };
  const spec = (args.spec_code && unit.specs.find((s) => s.code === args.spec_code)) || matchSpec(unit, args.item, room);
  const check: Check = { id: randomUUID(), unitId, room, item: args.item, specCode: spec?.code ?? null, status: "pass", createdAt: now() };
  await ctx.data.addCheck(check);
  await logEvent(unitId, "check_passed", actor, room, { item: args.item, specCode: check.specCode });
  hub.broadcast(unitId, { type: "check", check });
  return { ok: true, logged: true, room, spec: check.specCode, say: "Logged." };
}

export interface ReportSnagArgs {
  description: string;
  room?: string | null;
  spec_code?: string | null;
  waiver_id?: string | null;
  source?: Snag["source"];
  /** When true the server asks /walk to capture HD still + 5s clip immediately. */
  requestCapture?: boolean;
}

export async function reportSnag(unitId: string, args: ReportSnagArgs, actor = "inspector") {
  const unit = await mustUnit(unitId);
  const room = (args.room && matchRoom(unit, args.room)?.name) || unit.activeRoom || null;

  // Waiver-aware filtering: pre-existing waivers never reach Ops.
  const waiver = (args.waiver_id && unit.waivers.find((w) => w.id === args.waiver_id)) || matchWaiver(unit, args.description, room);
  if (waiver) {
    const check: Check = {
      id: randomUUID(), unitId, room: room ?? waiver.room, item: args.description, specCode: null,
      status: "acknowledged_waiver", waiverId: waiver.id, createdAt: now(),
    };
    await ctx.data.addCheck(check);
    await logEvent(unitId, "acknowledged_waiver", actor, check.room, { waiverId: waiver.id, description: args.description });
    hub.broadcast(unitId, { type: "check", check });
    return { ok: true, waived: true, waiver_id: waiver.id, say: `Already noted on Waiver ${waiver.id}, skipping.` };
  }

  const spec = (args.spec_code && unit.specs.find((s) => s.code === args.spec_code)) || matchSpec(unit, args.description, room);
  const seq = await ctx.data.nextSnagSeq(unitId);
  const snag: Snag = {
    id: randomUUID(), unitId, seq, ref: `SN-${String(seq).padStart(3, "0")}`,
    room: room ?? "Unassigned", transcript: args.description, source: args.source ?? "live_voice",
    status: "awaiting_evidence", title: args.description.slice(0, 80),
    severity: null, trade: spec?.trade ?? null, spec_code: spec?.code ?? null, spec_clause_cited: null,
    estimated_rectification_sgd: null, dlp_claim_sentence: null, bounding_box: null,
    photoKey: null, clipKey: null, assessMode: null, assessLatencyMs: null,
    decision: null, decisionHistory: [], createdAt: now(), updatedAt: now(),
  };
  await ctx.data.putSnag(snag);
  await logEvent(unitId, "snag_opened", actor, snag.room, { snagId: snag.id, ref: snag.ref, description: args.description, specCode: snag.spec_code, source: snag.source });
  hub.broadcast(unitId, { type: "snag", snag });
  if (args.requestCapture !== false) requestCapture(unitId, snag.id, args.description);
  return { ok: true, waived: false, snag_id: snag.id, ref: snag.ref, spec_code: snag.spec_code, capture: "requested", say: `Opening ${snag.ref}, capturing photo and clip for Ops.` };
}

export function requestCapture(unitId: string, snagId: string, reason: string) {
  return hub.broadcast(unitId, { type: "capture_request", snagId, reason }, ["walk"]);
}

/** HD photo (+ optional 5s WebM clip) → media store → Firestore → Ops card → async Gemini 4 Neon hydrate. */
export async function attachEvidence(
  unitId: string,
  snagId: string,
  photo: { data: Buffer; contentType: string } | null,
  clip: { data: Buffer; contentType: string } | null,
  opts: { bboxHint?: BBox | null } = {},
) {
  const snag = await ctx.data.getSnag(unitId, snagId);
  if (!snag) throw new Error("snag not found");
  const base = `units/${unitId}/snags/${snag.ref}-${snag.id.slice(0, 8)}`;
  const patch: Partial<Snag> = {};
  if (photo) {
    patch.photoKey = `${base}/photo.jpg`;
    await ctx.media.put(patch.photoKey, photo.data, photo.contentType || "image/jpeg");
  }
  if (clip && clip.data.length > 0) {
    patch.clipKey = `${base}/clip.${/mp4/.test(clip.contentType) ? "mp4" : "webm"}`;
    await ctx.media.put(patch.clipKey, clip.data, clip.contentType || "video/webm");
  }
  patch.status = photo || snag.photoKey ? "assessing" : snag.status;
  const updated = await ctx.data.patchSnag(unitId, snagId, patch);
  await logEvent(unitId, "evidence_uploaded", "inspector", snag.room, {
    snagId, photo: patch.photoKey ? ctx.media.locate(patch.photoKey) : null, clip: patch.clipKey ? ctx.media.locate(patch.clipKey) : null,
  });
  hub.broadcast(unitId, { type: "snag", snag: updated });
  if (photo) void runAssessment(unitId, snagId, photo.data, opts.bboxHint ?? null);
  return updated;
}

export async function runAssessment(unitId: string, snagId: string, photo: Buffer, bboxHint: BBox | null) {
  const unit = await mustUnit(unitId);
  const snag = await ctx.data.getSnag(unitId, snagId);
  if (!snag) return;
  const elapsed = timer();
  try {
    const r = await assessSnag(unit, snag, photo, bboxHint);
    const ms = elapsed();
    const updated = await ctx.data.patchSnag(unitId, snagId, { ...r.assessment, status: "assessed", assessMode: r.mode, assessModel: r.model, assessLatencyMs: Math.round(ms) });
    telemetry.record(unitId, "neonVision", ms, r.mode);
    await logEvent(unitId, "snag_assessed", r.model ?? "heuristic", snag.room, { snagId, mode: r.mode, severity: r.assessment.severity, sgd: r.assessment.estimated_rectification_sgd, note: r.note }, r.mode === "heuristic" && r.note ? "needs_review" : "ok", Math.round(ms));
    hub.broadcast(unitId, { type: "snag", snag: updated });
  } catch (e: any) {
    const updated = await ctx.data.patchSnag(unitId, snagId, { status: "needs_review" });
    await logEvent(unitId, "assessment_failed", "gemini-4-neon", snag.room, { snagId, error: String(e?.message ?? e) }, "needs_review");
    hub.broadcast(unitId, { type: "snag", snag: updated });
  }
}

/* ------------------------------- decisions -------------------------------- */

export const DECISIONS: Record<DecisionType, { label: string; speak: (s: Snag, crew?: string) => string }> = {
  FIX_ON_SITE: {
    label: "Fix On-Site Now",
    speak: (s, crew) => `Ops says fix on-site now for ${s.ref}, ${shortTitle(s)}.${crew ? ` ${crew}.` : ""}`,
  },
  ACCEPT_DLP: {
    label: "Accept into 7-Day DLP",
    speak: (s) => `Ops accepted ${s.ref}, ${shortTitle(s)}, into the 7-day DLP list. Carry on.`,
  },
  REQUEST_CLOSEUP: {
    label: "Request Spirit-Level / Close-Up",
    speak: (s) => `Ops needs a spirit-level close-up on ${s.ref}, ${shortTitle(s)}. Point the camera closer and say snap.`,
  },
};

const shortTitle = (s: Snag) => (s.title || s.transcript).replace(/\.$/, "").slice(0, 70);

export async function decide(unitId: string, snagId: string, type: DecisionType, opts: { crew?: string; note?: string; override?: boolean; by?: string } = {}) {
  const t0 = performance.now();
  const decision: Decision = { type, label: DECISIONS[type].label, crew: opts.crew, note: opts.note, by: opts.by ?? "Apex Studio & Builders (Ops)", at: now() };
  const res = await ctx.data.decideSnag(unitId, snagId, decision, !!opts.override);
  const txMs = performance.now() - t0;
  telemetry.record(unitId, "decisionTx", txMs, ctx.data.kind);
  if (res.already_decided) {
    await logEvent(unitId, "decision_duplicate_ignored", "ops", res.snag.room, { snagId, attempted: type, standing: res.snag.decision?.type }, "ok", Math.round(txMs));
    return { ...res, steer: null };
  }
  const text = DECISIONS[type].speak(res.snag, opts.crew);
  const steer = steering.steerInspectorVoice(unitId, text, t0);
  const snag = await ctx.data.patchSnag(unitId, snagId, { decision: { ...decision, steeredVia: steer.via } });
  await logEvent(unitId, "ops_decision", "ops", snag.room, { snagId, ref: snag.ref, decision: type, crew: opts.crew ?? null, steeredVia: steer.via, override: !!opts.override }, "ok", Math.round(txMs));
  if (type === "REQUEST_CLOSEUP") requestCapture(unitId, snagId, "Ops requested spirit-level close-up");
  hub.broadcast(unitId, { type: "snag", snag });
  return { snag, already_decided: false, steer };
}

/* ------------------------------- progress --------------------------------- */

export async function unitProgress(unitId: string) {
  const [unit, snags, checks] = await Promise.all([mustUnit(unitId), ctx.data.listSnags(unitId), ctx.data.listChecks(unitId)]);
  const rooms = unit.rooms.map((r) => {
    const rc = checks.filter((c) => c.room === r.name);
    const rs = snags.filter((s) => s.room === r.name);
    const done = rc.length + rs.length;
    return {
      room: r.name,
      passed: rc.filter((c) => c.status === "pass").length,
      waived: rc.filter((c) => c.status === "acknowledged_waiver").length,
      snags: rs.length,
      openSnags: rs.filter((s) => !s.decision || s.decision.type !== "FIX_ON_SITE").length,
      pct: Math.min(100, Math.round((done / r.plannedChecks) * 100)),
    };
  });
  const exposure = snags.reduce((a, s) => a + (s.estimated_rectification_sgd ?? 0), 0);
  return {
    activeRoom: unit.activeRoom,
    rooms,
    totals: {
      checks: checks.filter((c) => c.status === "pass").length,
      waived: checks.filter((c) => c.status === "acknowledged_waiver").length,
      snags: snags.length,
      undecided: snags.filter((s) => !s.decision).length,
      exposureSgd: exposure,
    },
  };
}
