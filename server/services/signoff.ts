/**
 * Sign-off: the worker and the client (and optionally Ops) sign the inspection record.
 * Each signature stores the exact statement agreed to and a snapshot of what was open at that moment,
 * so the record shows if anything changed after someone signed. The client signature is an acknowledgement
 * of the record, never a waiver of open items. When the worker and client have both signed, the inspection completes.
 */
import { ctx } from "../ctx.js";
import { hub } from "../hub.js";
import type { Inspection, SignOff, SignParty } from "../types.js";
import { logEvent, mustInspection } from "./findingEngine.js";
import { statements } from "./signoffText.js";

export { statements };

const now = () => new Date().toISOString();

/** Parties whose signatures complete the inspection. Ops may countersign. */
export const REQUIRED: SignParty[] = ["worker", "client"];

export async function snapshotOf(insp: Inspection): Promise<SignOff["snapshot"]> {
  const [findings, concerns] = await Promise.all([ctx.data.listFindings(insp.id), ctx.data.listConcerns(insp.id)]);
  const closing = new Set(insp.template.resolutions.filter((r) => r.closes).map((r) => r.id));
  const open = findings.filter((f) => !f.decision || !closing.has(f.decision.type));
  return {
    findings: findings.length,
    open: open.length,
    openRefs: open.map((f) => f.ref),
    openConcerns: concerns.filter((c) => c.status !== "resolved" && !c.linkedFindingId).length,
    evidenceItems: findings.reduce((a, f) => a + f.evidence.length, 0) + concerns.reduce((a, c) => a + c.evidence.length, 0),
    lastEventSeq: insp.eventSeq,
  };
}

export async function signOff(
  inspectionId: string,
  party: SignParty,
  by: { name: string; userId: string | null; via: SignOff["via"] },
  note?: string | null,
) {
  const insp = await mustInspection(inspectionId);
  const existing = (insp.signoffs ?? []).find((s) => s.party === party);
  if (existing) return { already_signed: true, signoff: existing, signoffs: insp.signoffs ?? [], status: insp.status };
  const signoff: SignOff = {
    party, name: by.name.trim().slice(0, 80) || insp.parties[party], userId: by.userId, via: by.via,
    statement: statements(insp)[party], note: note?.trim().slice(0, 500) || null,
    snapshot: await snapshotOf(insp), at: now(),
  };
  const signoffs = [...(insp.signoffs ?? []), signoff];
  const complete = REQUIRED.every((p) => signoffs.some((s) => s.party === p));
  const status = complete ? "completed" : insp.status === "scheduled" ? "in_progress" : insp.status;
  await ctx.data.patchInspection(inspectionId, { signoffs, status });
  await logEvent(inspectionId, "inspection_signed", signoff.name, null, {
    party, via: by.via, note: signoff.note, open: signoff.snapshot.open, openRefs: signoff.snapshot.openRefs, openConcerns: signoff.snapshot.openConcerns,
  });
  hub.broadcast(inspectionId, { type: "signoff", signoffs, status });
  if (complete && insp.status !== "completed") {
    await logEvent(inspectionId, "inspection_completed", "system", null, { signedBy: signoffs.map((s) => `${s.party}:${s.name}`) });
    hub.broadcast(inspectionId, { type: "inspection_status", status });
  }
  return { already_signed: false, signoff, signoffs, status };
}
