/**
 * The domain core. Every surface (Gemini Live tools, local intent fallback, Quick Snap, simulation bar, Ops)
 * goes through these functions, so every path writes the same docs + append-only events.
 * All domain vocabulary (rooms, checklist, severities, resolutions) comes from the inspection's template snapshot.
 */
import { createHash, randomUUID } from "node:crypto";
import { ctx } from "../ctx.js";
import { hub } from "../hub.js";
import { telemetry, timer } from "../telemetry.js";
import type { Inspection, Finding, Check, Decision, ChecklistItem, KnownCondition, BBox, EvidenceItem, FindingSource, CostEntry } from "../types.js";
import { assessFinding } from "./geminiAssessor.js";
import { baselineCandidates, compareWithBaseline } from "./baseline.js";
import { steering } from "./steering.js";

const now = () => new Date().toISOString();
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
/** Words that mean "this known condition has changed", e.g. "the chip is bigger now". */
const WORSE = /\b(worse|worsened|spread|spreading|bigger|larger|grown|longer|deeper|now cracked|new crack|got worse)\b/i;
export const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

export async function mustInspection(id: string): Promise<Inspection> {
  const i = await ctx.data.getInspection(id);
  if (!i) throw new Error(`inspection ${id} not found`);
  hub.registerInspection(i.id, i.orgId);
  return i;
}

export async function logEvent(
  inspectionId: string,
  event_type: string,
  actor: string,
  room: string | null,
  payload: Record<string, unknown>,
  status: "ok" | "needs_review" = "ok",
  latency_ms: number | null = null,
) {
  try {
    const ev = await ctx.data.appendEvent(inspectionId, { event_type, actor, room, payload, status, latency_ms });
    hub.broadcast(inspectionId, { type: "event", event: ev });
    return ev;
  } catch (e) {
    console.error("[events] append failed", e);
    return null;
  }
}

/* ------------------------------- matching -------------------------------- */

export function matchRoom(insp: Inspection, input?: string | null) {
  if (!input) return null;
  const q = norm(input);
  const rooms = insp.template.rooms;
  const exact = rooms.find((r) => norm(r.name) === q);
  if (exact) return exact;
  // Longest alias match wins (so "master bathroom" beats "master").
  let best: { room: (typeof rooms)[number]; len: number } | null = null;
  for (const r of rooms) {
    for (const a of [norm(r.name), ...(r.aliases ?? []).map(norm)]) {
      if (q.includes(a) && (!best || a.length > best.len)) best = { room: r, len: a.length };
    }
  }
  return best?.room ?? null;
}

export function matchChecklist(insp: Inspection, text: string, room?: string | null): ChecklistItem | null {
  const t = norm(text);
  const roomDef = room ? insp.template.rooms.find((r) => r.name === room) : null;
  let best: { item: ChecklistItem; score: number } | null = null;
  for (const item of insp.template.checklist) {
    let score = 0;
    for (const k of item.keywords ?? []) if (t.includes(norm(k))) score += 2;
    if (roomDef?.checklistCodes.includes(item.code)) score += 1;
    if (score > 1 && (!best || score > best.score)) best = { item, score };
  }
  return best?.item ?? null;
}

export function matchKnown(insp: Inspection, text: string, room?: string | null): KnownCondition | null {
  const t = norm(text);
  let best: { k: KnownCondition; score: number } | null = null;
  for (const k of insp.knownConditions) {
    const hits = k.keywords.filter((w) => t.includes(norm(w))).length;
    const sameRoom = !!room && k.room === room;
    const ok = hits >= 2 || (hits >= 1 && sameRoom);
    if (ok && (!best || hits > best.score)) best = { k, score: hits };
  }
  return best?.k ?? null;
}

export const checklistByCode = (insp: Inspection, code?: string | null) => (code ? insp.template.checklist.find((c) => c.code === code) ?? null : null);
const resolutionById = (insp: Inspection, id: string) => insp.template.resolutions.find((r) => r.id === id) ?? null;

/* ------------------------------- tools ----------------------------------- */

async function markStarted(insp: Inspection) {
  if (insp.status !== "scheduled") return;
  await ctx.data.patchInspection(insp.id, { status: "in_progress" });
  await logEvent(insp.id, "inspection_started", "system", null, { template: insp.template.id, templateVersion: insp.template.version });
}

export async function setActiveRoom(inspectionId: string, roomInput: string, actor = "worker") {
  const insp = await mustInspection(inspectionId);
  const room = matchRoom(insp, roomInput);
  if (!room) {
    await logEvent(inspectionId, "room_not_found", actor, null, { input: roomInput }, "needs_review");
    return { ok: false, error: `No room matching "${roomInput}". Rooms: ${insp.template.rooms.map((r) => r.name).join(", ")}` };
  }
  await markStarted(insp);
  await ctx.data.patchInspection(inspectionId, { activeRoom: room.name });
  const items = insp.template.checklist.filter((c) => room.checklistCodes.includes(c.code));
  const known = insp.knownConditions.filter((k) => k.room === room.name);
  await logEvent(inspectionId, "room_entered", actor, room.name, { checklistCodes: room.checklistCodes });
  hub.broadcast(inspectionId, { type: "active_room", activeRoom: room.name });
  return {
    ok: true,
    room: room.name,
    checklist: items.map((c) => `${c.code} ${c.title}: ${c.standard}`),
    known_conditions: known.map((k) => `${k.id}: ${k.text}`),
  };
}

export async function logCheck(inspectionId: string, args: { item: string; room?: string | null; checklist_code?: string | null }, actor = "worker") {
  const insp = await mustInspection(inspectionId);
  const room = (args.room && matchRoom(insp, args.room)?.name) || insp.activeRoom;
  if (!room) return { ok: false, error: "No active room. Ask which room they are in." };
  const item = checklistByCode(insp, args.checklist_code) || matchChecklist(insp, args.item, room);
  const check: Check = { id: randomUUID(), inspectionId, room, item: args.item, checklistCode: item?.code ?? null, status: "pass", createdAt: now() };
  await ctx.data.addCheck(check);
  await logEvent(inspectionId, "check_passed", actor, room, { item: args.item, checklistCode: check.checklistCode });
  hub.broadcast(inspectionId, { type: "check", check });
  return { ok: true, logged: true, room, checklist_code: check.checklistCode, say: "Logged." };
}

export interface ReportFindingArgs {
  description: string;
  room?: string | null;
  checklist_code?: string | null;
  known_condition_id?: string | null;
  source?: FindingSource;
  /** When true the server asks the worker's device to capture HD still + 5s clip immediately. */
  requestCapture?: boolean;
  /** Skip the known-condition short-circuit (Ops explicitly converting a client concern). */
  force?: boolean;
}

export async function reportFinding(inspectionId: string, args: ReportFindingArgs, actor = "worker") {
  const insp = await mustInspection(inspectionId);
  const v = insp.template.vocabulary;
  const room = (args.room && matchRoom(insp, args.room)?.name) || insp.activeRoom || null;

  // Known conditions (signed waivers, or findings carried over from the baseline inspection) never reach Ops —
  // unless the worker says a baseline condition has got worse, in which case it opens as a finding linked to it.
  const known = args.force ? null : ((args.known_condition_id && insp.knownConditions.find((k) => k.id === args.known_condition_id)) || matchKnown(insp, args.description, room));
  const worse = !!known && known.source === "baseline" && !args.known_condition_id && WORSE.test(args.description);
  if (known && !worse) {
    const check: Check = {
      id: randomUUID(), inspectionId, room: room ?? known.room, item: args.description, checklistCode: null,
      status: "known_condition", knownConditionId: known.id, createdAt: now(),
    };
    await ctx.data.addCheck(check);
    await logEvent(inspectionId, "known_condition_acknowledged", actor, check.room, { knownConditionId: known.id, source: known.source, description: args.description });
    hub.broadcast(inspectionId, { type: "check", check });
    const say = known.source === "baseline" ? `Already on the ${v.knownCondition.toLowerCase()} as ${known.id}, not new. Skipping.` : `Already noted on ${v.knownCondition} ${known.id}, skipping.`;
    return { ok: true, known: true, known_condition_id: known.id, source: known.source, say };
  }

  await markStarted(insp);
  const item = checklistByCode(insp, args.checklist_code) || matchChecklist(insp, args.description, room);
  const seq = await ctx.data.nextFindingSeq(inspectionId);
  const finding: Finding = {
    id: randomUUID(), inspectionId, seq, ref: `${v.findingPrefix}-${String(seq).padStart(3, "0")}`,
    room: room ?? "Unassigned", transcript: args.description, source: args.source ?? "live_voice",
    status: "awaiting_evidence", title: args.description.slice(0, 80),
    severity: null, category: item?.category ?? null, checklistCode: item?.code ?? null, standardCited: null,
    recordNote: null, boundingBox: null, rationale: null,
    photoKey: null, clipKey: null, evidence: [], assessMode: null, assessModel: null, assessLatencyMs: null,
    cost: null, baseline: null, relatedKnownConditionId: worse ? known!.id : null, decision: null, decisionHistory: [], createdAt: now(), updatedAt: now(),
  };
  await ctx.data.putFinding(finding);
  await logEvent(inspectionId, "finding_opened", actor, finding.room, { findingId: finding.id, ref: finding.ref, description: args.description, checklistCode: finding.checklistCode, source: finding.source, relatedKnownConditionId: finding.relatedKnownConditionId });
  hub.broadcast(inspectionId, { type: "finding", finding });
  if (args.requestCapture !== false) requestCapture(inspectionId, finding.id, args.description);
  let say = worse ? `Opening ${finding.ref} as a possible change to ${known!.id}, capturing photo and clip.` : `Opening ${finding.ref}, capturing photo and clip.`;
  // No baseline record for this room/item → ask for stronger evidence now, while the worker is still there.
  const baseline = await baselineCandidates(insp, finding.room, finding.checklistCode).catch(() => null);
  const noBaseline = !!baseline && !baseline.candidates.some((c) => !finding.checklistCode || c.checklistCode === finding.checklistCode);
  if (noBaseline) say += ` No ${v.knownCondition.toLowerCase()} covers this — take a wide shot and a close-up.`;
  return { ok: true, known: false, finding_id: finding.id, ref: finding.ref, checklist_code: finding.checklistCode, capture: "requested", baseline: baseline ? (noBaseline ? "none" : "available") : null, say };
}

export function requestCapture(inspectionId: string, findingId: string, reason: string) {
  return hub.broadcast(inspectionId, { type: "capture_request", findingId, reason }, ["worker"]);
}

/**
 * HD photo (+ optional 5s clip) → SHA-256 → media store → finding → event → async Gemini assessment.
 * Each upload gets its own object key, so re-captures (e.g. after a close-up request) never overwrite earlier evidence.
 */
export async function attachEvidence(
  inspectionId: string,
  findingId: string,
  photo: { data: Buffer; contentType: string } | null,
  clip: { data: Buffer; contentType: string } | null,
  opts: { bboxHint?: BBox | null; by?: string } = {},
) {
  const finding = await ctx.data.getFinding(inspectionId, findingId);
  if (!finding) throw new Error("finding not found");
  const by = opts.by ?? "worker";
  const n = finding.evidence.length + 1;
  const base = `inspections/${inspectionId}/findings/${finding.ref}-${finding.id.slice(0, 8)}`;
  const added: EvidenceItem[] = [];
  const store = async (kind: "photo" | "clip", f: { data: Buffer; contentType: string }, key: string) => {
    const item: EvidenceItem = { kind, key, sha256: sha256(f.data), bytes: f.data.length, contentType: f.contentType, uploadedBy: by, uploadedAt: now() };
    await ctx.media.put(key, f.data, f.contentType);
    added.push(item);
    return item;
  };
  const patch: Partial<Finding> = {};
  if (photo) patch.photoKey = (await store("photo", { ...photo, contentType: photo.contentType || "image/jpeg" }, `${base}/photo-${n}.jpg`)).key;
  if (clip && clip.data.length > 0) {
    const mp4 = /mp4/.test(clip.contentType);
    patch.clipKey = (await store("clip", { ...clip, contentType: clip.contentType || "video/webm" }, `${base}/clip-${n}.${mp4 ? "mp4" : "webm"}`)).key;
  }
  patch.evidence = [...finding.evidence, ...added];
  patch.status = photo || finding.photoKey ? "assessing" : finding.status;
  const updated = await ctx.data.patchFinding(inspectionId, findingId, patch);
  await logEvent(inspectionId, "evidence_uploaded", by, finding.room, {
    findingId, ref: finding.ref,
    evidence: added.map((e) => ({ kind: e.kind, sha256: e.sha256, bytes: e.bytes, location: ctx.media.locate(e.key) })),
  });
  hub.broadcast(inspectionId, { type: "finding", finding: updated });
  if (photo) void runAssessment(inspectionId, findingId, photo.data, opts.bboxHint ?? null);
  return updated;
}

export async function runAssessment(inspectionId: string, findingId: string, photo: Buffer, bboxHint: BBox | null) {
  const insp = await mustInspection(inspectionId);
  const finding = await ctx.data.getFinding(inspectionId, findingId);
  if (!finding) return;
  const elapsed = timer();
  try {
    const r = await assessFinding(insp, finding, photo, bboxHint);
    const ms = elapsed();
    const updated = await ctx.data.patchFinding(inspectionId, findingId, { ...r.assessment, status: "assessed", assessMode: r.mode, assessModel: r.model, assessLatencyMs: Math.round(ms) });
    telemetry.record(inspectionId, "vision", ms, r.mode);
    await logEvent(
      inspectionId, "finding_assessed", r.model ?? "heuristic", finding.room,
      { findingId, ref: finding.ref, mode: r.mode, model: r.model, severity: r.assessment.severity, category: r.assessment.category, note: r.note },
      r.mode === "heuristic" && r.note ? "needs_review" : "ok", Math.round(ms),
    );
    hub.broadcast(inspectionId, { type: "finding", finding: updated });
    if (insp.baselineInspectionId) await runBaselineComparison(insp, updated, photo);
  } catch (e: any) {
    const updated = await ctx.data.patchFinding(inspectionId, findingId, { status: "needs_review" });
    await logEvent(inspectionId, "assessment_failed", "gemini", finding.room, { findingId, error: String(e?.message ?? e) }, "needs_review");
    hub.broadcast(inspectionId, { type: "finding", finding: updated });
  }
}

/** Compares against the baseline inspection after assessment (so the refined checklist code is used). */
export async function runBaselineComparison(insp: Inspection, finding: Finding, photo: Buffer) {
  const elapsed = timer();
  try {
    const baseline = await compareWithBaseline(insp, finding, photo);
    if (!baseline) return;
    const updated = await ctx.data.patchFinding(insp.id, finding.id, { baseline });
    await logEvent(
      insp.id, "baseline_compared", baseline.model ?? "heuristic", finding.room,
      { findingId: finding.id, ref: finding.ref, verdict: baseline.verdict, basis: baseline.basis, confidence: baseline.confidence, baselineInspectionId: baseline.baselineInspectionId, baselineRef: baseline.baselineRef, baselinePhotoSha256: baseline.baselinePhotoSha256, mode: baseline.mode },
      baseline.verdict === "no_baseline" ? "needs_review" : "ok", Math.round(elapsed()),
    );
    hub.broadcast(insp.id, { type: "finding", finding: updated });
  } catch (e: any) {
    await logEvent(insp.id, "baseline_compare_failed", "system", finding.room, { findingId: finding.id, error: String(e?.message ?? e) }, "needs_review");
  }
}

/* ------------------------------- decisions -------------------------------- */

const shortTitle = (f: Finding) => (f.title || f.transcript).replace(/\.$/, "").slice(0, 70);

export function speakResolution(insp: Inspection, resolutionId: string, f: Finding, crew?: string) {
  const r = resolutionById(insp, resolutionId);
  const text = (r?.speak ?? "Ops decided {ref}: " + resolutionId)
    .replace("{ref}", f.ref)
    .replace("{title}", shortTitle(f))
    .replace("{finding}", insp.template.vocabulary.finding.toLowerCase())
    .replace("{crew}", crew ? `${crew}.` : "");
  return text.replace(/\s+/g, " ").trim();
}

export async function decide(inspectionId: string, findingId: string, type: string, opts: { crew?: string; note?: string; override?: boolean; by?: string } = {}) {
  const insp = await mustInspection(inspectionId);
  const res0 = resolutionById(insp, type);
  if (!res0) throw new Error(`unknown resolution ${type} for template ${insp.template.id}`);
  const t0 = performance.now();
  const decision: Decision = { type, label: res0.label, crew: opts.crew, note: opts.note, by: opts.by ?? `${insp.parties.ops} (${insp.template.vocabulary.ops})`, at: now() };
  const res = await ctx.data.decideFinding(inspectionId, findingId, decision, !!opts.override);
  const txMs = performance.now() - t0;
  telemetry.record(inspectionId, "decisionTx", txMs, ctx.data.kind);
  if (res.already_decided) {
    await logEvent(inspectionId, "decision_duplicate_ignored", opts.by ?? "ops", res.finding.room, { findingId, attempted: type, standing: res.finding.decision?.type }, "ok", Math.round(txMs));
    return { ...res, steer: null };
  }
  const steer = steering.steerInspectorVoice(inspectionId, speakResolution(insp, type, res.finding, opts.crew), t0);
  const finding = await ctx.data.patchFinding(inspectionId, findingId, { decision: { ...decision, steeredVia: steer.via } });
  await logEvent(inspectionId, "ops_decision", opts.by ?? "ops", finding.room, { findingId, ref: finding.ref, decision: type, crew: opts.crew ?? null, note: opts.note ?? null, steeredVia: steer.via, override: !!opts.override }, "ok", Math.round(txMs));
  if (res0.requestsCapture) requestCapture(inspectionId, findingId, `${insp.template.vocabulary.ops} requested a close-up`);
  hub.broadcast(inspectionId, { type: "finding", finding });
  return { finding, already_decided: false, steer };
}

/** Costs are entered by Ops only — the AI never estimates them. */
export async function setCost(inspectionId: string, findingId: string, args: { amount: number | null; note?: string; by?: string }) {
  const insp = await mustInspection(inspectionId);
  const cost: CostEntry | null = args.amount == null ? null : { amount: args.amount, currency: insp.currency, note: args.note, by: args.by ?? insp.template.vocabulary.ops, at: now() };
  const finding = await ctx.data.patchFinding(inspectionId, findingId, { cost });
  await logEvent(inspectionId, "cost_set", args.by ?? "ops", finding.room, { findingId, ref: finding.ref, amount: cost?.amount ?? null, currency: insp.currency, note: args.note ?? null });
  hub.broadcast(inspectionId, { type: "finding", finding });
  return finding;
}

/* ------------------------------- progress --------------------------------- */

export async function inspectionProgress(inspectionId: string) {
  const [insp, findings, checks] = await Promise.all([mustInspection(inspectionId), ctx.data.listFindings(inspectionId), ctx.data.listChecks(inspectionId)]);
  const closing = new Set(insp.template.resolutions.filter((r) => r.closes).map((r) => r.id));
  const isOpen = (f: Finding) => !f.decision || !closing.has(f.decision.type);
  const rooms = insp.template.rooms.map((r) => {
    const rc = checks.filter((c) => c.room === r.name);
    const rf = findings.filter((f) => f.room === r.name);
    return {
      room: r.name,
      passed: rc.filter((c) => c.status === "pass").length,
      known: rc.filter((c) => c.status === "known_condition").length,
      findings: rf.length,
      openFindings: rf.filter(isOpen).length,
      pct: Math.min(100, Math.round(((rc.length + rf.length) / r.plannedChecks) * 100)),
    };
  });
  return {
    activeRoom: insp.activeRoom,
    rooms,
    totals: {
      checks: checks.filter((c) => c.status === "pass").length,
      known: checks.filter((c) => c.status === "known_condition").length,
      findings: findings.length,
      open: findings.filter(isOpen).length,
      undecided: findings.filter((f) => !f.decision).length,
      costTotal: findings.reduce((a, f) => a + (f.cost?.amount ?? 0), 0),
      uncosted: findings.filter((f) => !f.cost).length,
      currency: insp.currency,
    },
  };
}
