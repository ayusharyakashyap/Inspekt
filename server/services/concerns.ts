/**
 * Client concerns + comment threads. Every step writes an append-only event, like findings do.
 *   raise (client, with optional photo → SHA-256) → AI triage draft (Ops-only) → Ops replies / resolves
 *   or converts it into a finding (same evidence bytes, same hashes) which then runs the normal assessment.
 * Comment threads hang off a finding or a concern; clients can dispute a finding there.
 */
import { randomUUID } from "node:crypto";
import { ctx } from "../ctx.js";
import { hub } from "../hub.js";
import type { Comment, Concern, EvidenceItem, Inspection, Role } from "../types.js";
import { logEvent, matchRoom, mustInspection, reportFinding, runAssessment, sha256 } from "./findingEngine.js";
import { triageConcern } from "./concernTriage.js";

const now = () => new Date().toISOString();

/** Clients and field workers never see the AI triage draft. */
export const forClient = (c: Concern): Concern => ({ ...c, triage: null });

export function broadcastConcern(c: Concern) {
  hub.broadcast(c.inspectionId, { type: "concern", concern: c }, ["ops", "studio"]);
  hub.broadcast(c.inspectionId, { type: "concern", concern: forClient(c) }, ["client", "worker"]);
}

export interface Author {
  userId: string | null;
  name: string;
  role: Role | "system";
  via?: "session" | "magic_link" | "simulation";
}

export async function raiseConcern(
  inspectionId: string,
  args: { text: string; room?: string | null; photo?: { data: Buffer; contentType: string } | null },
  by: Author,
) {
  const insp = await mustInspection(inspectionId);
  const text = args.text.trim();
  if (!text) throw new Error("unknown concern: text is required");
  const seq = await ctx.data.nextConcernSeq(inspectionId);
  const id = randomUUID();
  const ref = `CC-${String(seq).padStart(3, "0")}`;
  const evidence: EvidenceItem[] = [];
  let photoKey: string | null = null;
  if (args.photo && args.photo.data.length) {
    photoKey = `inspections/${inspectionId}/concerns/${ref}-${id.slice(0, 8)}/photo-1.jpg`;
    const contentType = args.photo.contentType || "image/jpeg";
    await ctx.media.put(photoKey, args.photo.data, contentType);
    evidence.push({ kind: "photo", key: photoKey, sha256: sha256(args.photo.data), bytes: args.photo.data.length, contentType, uploadedBy: by.name, uploadedAt: now() });
  }
  const concern: Concern = {
    id, inspectionId, seq, ref,
    raisedBy: { userId: by.userId, name: by.name, via: by.via ?? "session" },
    room: (args.room && matchRoom(insp, args.room)?.name) || args.room || null,
    text, photoKey, evidence, status: "triaging", triage: null, linkedFindingId: null, linkedFindingRef: null,
    createdAt: now(), updatedAt: now(),
  };
  await ctx.data.putConcern(concern);
  await logEvent(inspectionId, "concern_raised", by.name, concern.room, {
    concernId: id, ref, text, via: concern.raisedBy.via,
    evidence: evidence.map((e) => ({ kind: e.kind, sha256: e.sha256, bytes: e.bytes, location: ctx.media.locate(e.key) })),
  });
  broadcastConcern(concern);
  void runTriage(insp, concern);
  return concern;
}

async function runTriage(insp: Inspection, concern: Concern) {
  try {
    const triage = await triageConcern(insp, concern);
    const updated = await ctx.data.patchConcern(insp.id, concern.id, { triage, status: "open" });
    await logEvent(insp.id, "concern_triaged", triage.model ?? "heuristic", concern.room, {
      concernId: concern.id, ref: concern.ref, kind: triage.kind, relatedRef: triage.relatedFindingRef ?? triage.relatedKnownConditionId, confidence: triage.confidence, mode: triage.mode,
    });
    broadcastConcern(updated);
    return updated;
  } catch (e: any) {
    const updated = await ctx.data.patchConcern(insp.id, concern.id, { status: "open" });
    await logEvent(insp.id, "concern_triage_failed", "system", concern.room, { concernId: concern.id, error: String(e?.message ?? e) }, "needs_review");
    broadcastConcern(updated);
    return updated;
  }
}

/** Resolves a thread id to a finding or concern of this inspection. */
async function threadOf(inspectionId: string, threadId: string) {
  const f = await ctx.data.getFinding(inspectionId, threadId);
  if (f) return { threadType: "finding" as const, ref: f.ref };
  const c = await ctx.data.getConcern(inspectionId, threadId);
  if (c) return { threadType: "concern" as const, ref: c.ref };
  throw new Error("thread not found");
}

export async function addComment(inspectionId: string, threadId: string, text: string, by: Author, aiDrafted = false) {
  const body = text.trim();
  if (!body) throw new Error("unknown comment: text is required");
  const t = await threadOf(inspectionId, threadId);
  const comment: Comment = {
    id: randomUUID(), inspectionId, threadType: t.threadType, threadId,
    author: { userId: by.userId, name: by.name, role: by.role }, text: body.slice(0, 2000), aiDrafted, createdAt: now(),
  };
  await ctx.data.addComment(comment);
  await logEvent(inspectionId, "comment_added", by.name, null, { threadType: t.threadType, threadId, ref: t.ref, role: by.role, aiDrafted, text: comment.text.slice(0, 200) });
  hub.broadcast(inspectionId, { type: "comment", comment });
  return comment;
}

async function mustConcern(inspectionId: string, concernId: string) {
  const c = await ctx.data.getConcern(inspectionId, concernId);
  if (!c) throw new Error("concern not found");
  return c;
}

/** Ops reply (possibly the edited AI draft) → comment on the concern thread; optionally resolves it. */
export async function respondToConcern(inspectionId: string, concernId: string, args: { text: string; aiDrafted?: boolean; resolve?: boolean }, by: Author) {
  const c = await mustConcern(inspectionId, concernId);
  const comment = await addComment(inspectionId, concernId, args.text, by, !!args.aiDrafted);
  const status = args.resolve ? "resolved" : "responded";
  const updated = await ctx.data.patchConcern(inspectionId, concernId, { status });
  await logEvent(inspectionId, args.resolve ? "concern_resolved" : "concern_responded", by.name, c.room, { concernId, ref: c.ref, commentId: comment.id, aiDrafted: !!args.aiDrafted });
  broadcastConcern(updated);
  return { concern: updated, comment };
}

/** Ops turns a concern into a finding. Evidence is linked by key (same bytes → same SHA-256), then assessed as usual. */
export async function convertConcern(inspectionId: string, concernId: string, by: Author) {
  const c = await mustConcern(inspectionId, concernId);
  if (c.linkedFindingId) throw new Error(`unknown conversion: ${c.ref} is already ${c.linkedFindingRef}`);
  const r = await reportFinding(
    inspectionId,
    { description: c.text, room: c.room, checklist_code: c.triage?.checklistCode ?? null, source: "client_concern", requestCapture: false, force: true },
    by.name,
  );
  const findingId = r.finding_id!;
  let finding = await ctx.data.getFinding(inspectionId, findingId);
  if (c.evidence.length && finding) {
    const photo = c.evidence.find((e) => e.kind === "photo");
    finding = await ctx.data.patchFinding(inspectionId, findingId, { evidence: c.evidence.map((e) => ({ ...e })), photoKey: photo?.key ?? null, status: photo ? "assessing" : finding.status });
    await logEvent(inspectionId, "evidence_linked", by.name, finding.room, {
      findingId, ref: finding.ref, fromConcern: c.ref,
      evidence: c.evidence.map((e) => ({ kind: e.kind, sha256: e.sha256, bytes: e.bytes, location: ctx.media.locate(e.key) })),
    });
    hub.broadcast(inspectionId, { type: "finding", finding });
    if (photo) {
      const obj = await ctx.media.get(photo.key).catch(() => null);
      if (obj) void runAssessment(inspectionId, findingId, obj.data, null);
    }
  }
  const updated = await ctx.data.patchConcern(inspectionId, concernId, { linkedFindingId: findingId, linkedFindingRef: r.ref!, status: "responded" });
  await logEvent(inspectionId, "concern_converted", by.name, c.room, { concernId, ref: c.ref, findingId, findingRef: r.ref });
  broadcastConcern(updated);
  await addComment(inspectionId, concernId, `Logged as ${r.ref}. Updates will appear on that ${(await mustInspection(inspectionId)).template.vocabulary.finding.toLowerCase()}.`, { userId: null, name: "Inspekt", role: "system" });
  return { concern: updated, finding: await ctx.data.getFinding(inspectionId, findingId) };
}
