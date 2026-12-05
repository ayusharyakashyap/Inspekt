/**
 * Baseline comparison: is this finding new, pre-existing, or worse than at the baseline inspection
 * (move-out ← move-in, unpack ← pre-pack)?
 *
 * The baseline record for an item may be a photo, a passing check ("wardrobe in good condition") or a text note.
 * All three count as evidence and the verdict names which one it rests on. When the baseline has nothing about
 * the item, the verdict is "no_baseline" — never "new" — and any age clues from the photo are labelled indicative.
 * The AI never decides liability; Ops does.
 */
import { Type } from "@google/genai";
import { z } from "zod";
import { ctx, thinking, withTimeout } from "../ctx.js";
import { config, models } from "../config.js";
import type { BaselineComparison, Check, Finding, Inspection } from "../types.js";
import { sha256 } from "./findingEngine.js";
import { noDash, NO_DASH_RULE } from "../text.js";

const now = () => new Date().toISOString();

export interface Candidate {
  /** Finding ref (MI-001) or checklist code of a passing check (MR-01). */
  ref: string;
  kind: "finding" | "check";
  room: string;
  checklistCode: string | null;
  text: string;
  photoKey: string | null;
  photoSha256: string | null;
  at: string;
}

/** Baseline records about the same room (and, if known, the same checklist item), most specific first. */
export async function baselineCandidates(insp: Inspection, room: string, checklistCode: string | null) {
  if (!insp.baselineInspectionId) return null;
  const base = await ctx.data.getInspection(insp.baselineInspectionId);
  if (!base) return null;
  const [findings, checks] = await Promise.all([ctx.data.listFindings(base.id), ctx.data.listChecks(base.id)]);
  const fromFinding = (f: Finding): Candidate => {
    const photo = f.evidence.find((e) => e.kind === "photo" && e.key === f.photoKey) ?? f.evidence.find((e) => e.kind === "photo");
    return { ref: f.ref, kind: "finding", room: f.room, checklistCode: f.checklistCode, text: f.recordNote ?? f.title, photoKey: photo?.key ?? null, photoSha256: photo?.sha256 ?? null, at: f.createdAt };
  };
  const fromCheck = (c: Check): Candidate => ({ ref: c.checklistCode ?? `check-${c.id.slice(0, 6)}`, kind: "check", room: c.room, checklistCode: c.checklistCode, text: `Recorded as passing: ${c.item}`, photoKey: null, photoSha256: null, at: c.createdAt });
  const all = [...findings.map(fromFinding), ...checks.filter((c) => c.status === "pass").map(fromCheck)].filter((c) => c.room === room);
  const score = (c: Candidate) => (checklistCode && c.checklistCode === checklistCode ? 2 : 0) + (c.photoKey ? 1 : 0);
  return { base, candidates: all.sort((a, b) => score(b) - score(a)).slice(0, 6) };
}

const ResultZ = z.object({
  verdict: z.enum(["new", "pre_existing", "worsened", "no_baseline"]),
  basis: z.enum(["photo", "checklist_pass", "text_note", "none"]),
  baseline_ref: z.string().nullable().optional(),
  confidence: z.enum(["high", "medium", "low"]),
  explanation: z.string(),
  indicative_signs: z.string().nullable().optional(),
});

const responseSchema = {
  type: Type.OBJECT,
  properties: {
    verdict: { type: Type.STRING, enum: ["new", "pre_existing", "worsened", "no_baseline"] },
    basis: { type: Type.STRING, enum: ["photo", "checklist_pass", "text_note", "none"] },
    baseline_ref: { type: Type.STRING, nullable: true, description: "Ref of the baseline record relied on, exactly as given" },
    confidence: { type: Type.STRING, enum: ["high", "medium", "low"] },
    explanation: { type: Type.STRING, description: "One or two factual sentences citing the baseline record" },
    indicative_signs: { type: Type.STRING, nullable: true, description: "Only for no_baseline: age clues visible in the photo, or null" },
  },
  required: ["verdict", "basis", "confidence", "explanation"],
  propertyOrdering: ["verdict", "basis", "baseline_ref", "confidence", "explanation", "indicative_signs"],
};

function prompt(insp: Inspection, f: Finding, baseTitle: string, baseAt: string, cands: Candidate[], photoRefs: string[]) {
  const t = insp.template;
  const list = cands.length
    ? cands.map((c) => `- ${c.ref} [${c.kind}${c.checklistCode ? ` · ${c.checklistCode}` : ""}] ${c.text}${photoRefs.includes(c.ref) ? " (BASELINE PHOTO attached)" : " (no photo)"}`).join("\n")
    : "(nothing recorded in this room at the baseline)";
  return `You compare a ${t.vocabulary.finding.toLowerCase()} found during "${t.name}" with the baseline inspection "${baseTitle}" (${baseAt.slice(0, 10)}).
Room: ${f.room}. ${t.vocabulary.worker}'s note: "${f.transcript}". Checklist item: ${f.checklistCode ?? "unknown"}.
The FIRST image is the current photo.${photoRefs.length ? ` The following image(s) are baseline photos, in this order: ${photoRefs.join(", ")}.` : ""}

Baseline records for this room:
${list}

Decide:
- "pre_existing": the baseline shows this same issue at the same size.
- "worsened": the baseline shows this issue but it is now clearly larger or worse.
- "new": the baseline covers this item (a photo or a passing check / note says it was fine) and the issue was not there.
- "no_baseline": nothing in the baseline covers this item. You MUST use this when no listed record is about the same item.
basis = what you relied on: "photo" (a baseline photo), "checklist_pass" (a passing check), "text_note" (a finding's text only), or "none".
baseline_ref = the ref of that record, exactly as listed.
Confidence: "high" only with a baseline photo of the same item; text-only bases are at most "medium".
For no_baseline only, indicative_signs may describe clues to the issue's age visible in the photo (dust or paint inside a crack, fresh sharp edges, discoloration), or null.
Never assign blame or liability, never mention costs. Be factual and brief. ${NO_DASH_RULE}`;
}

async function callModel(insp: Inspection, f: Finding, photo: Buffer, baseTitle: string, baseAt: string, cands: Candidate[]) {
  const withPhotos = cands.filter((c) => c.photoKey).slice(0, 2);
  const images = (await Promise.all(withPhotos.map(async (c) => ({ c, obj: await ctx.media.get(c.photoKey!).catch(() => null) })))).filter((x) => x.obj);
  const res = await withTimeout(
    ctx.ai!.models.generateContent({
      model: models.compare,
      contents: [{
        role: "user",
        parts: [
          { inlineData: { mimeType: "image/jpeg", data: photo.toString("base64") } },
          ...images.map((x) => ({ inlineData: { mimeType: x.obj!.contentType || "image/jpeg", data: x.obj!.data.toString("base64") } })),
          { text: prompt(insp, f, baseTitle, baseAt, cands, images.map((x) => x.c.ref)) },
        ],
      }],
      config: { responseMimeType: "application/json", responseSchema, temperature: 0.1, ...thinking() },
    }),
    config.aiTimeoutMs,
    "baseline compare",
  );
  return ResultZ.parse(JSON.parse(res.text ?? "{}"));
}

/** Deterministic fallback (no Gemini): identical bytes, then a passing check for the same item, else no baseline. */
function heuristic(f: Finding, photo: Buffer, cands: Candidate[]): z.infer<typeof ResultZ> {
  const hash = sha256(photo);
  const same = cands.find((c) => c.photoSha256 === hash);
  if (same) return { verdict: "pre_existing", basis: "photo", baseline_ref: same.ref, confidence: "high", explanation: `Photo is byte-identical (SHA-256) to baseline photo ${same.ref}.`, indicative_signs: null };
  const byCode = f.checklistCode ? cands.filter((c) => c.checklistCode === f.checklistCode) : [];
  const pass = byCode.find((c) => c.kind === "check");
  if (pass) return { verdict: "new", basis: "checklist_pass", baseline_ref: pass.ref, confidence: "medium", explanation: `Baseline recorded ${pass.ref} as passing ("${pass.text.replace(/^Recorded as passing: /, "")}"); no photo to compare.`, indicative_signs: null };
  const note = byCode.find((c) => c.kind === "finding");
  if (note) return { verdict: "pre_existing", basis: note.photoKey ? "photo" : "text_note", baseline_ref: note.ref, confidence: "low", explanation: `Baseline ${note.ref} recorded an issue on the same item: "${note.text}". Ops to compare side by side.`, indicative_signs: null };
  return { verdict: "no_baseline", basis: "none", baseline_ref: null, confidence: "low", explanation: "The baseline inspection has no record of this item.", indicative_signs: null };
}

/** Guardrails on the model output: a verdict needs a basis, the basis must exist, and it must be about the same item. */
function sanitize(r: z.infer<typeof ResultZ>, cands: Candidate[], f: Finding) {
  const ref = cands.find((c) => c.ref === r.baseline_ref) ?? null;
  const otherItem = !!ref && !!f.checklistCode && !!ref.checklistCode && ref.checklistCode !== f.checklistCode;
  if (r.verdict === "no_baseline" || r.basis === "none" || !ref || otherItem) {
    const explanation = r.verdict === "no_baseline" ? r.explanation : "The baseline inspection has no record of this item (model's match was to a different item or record).";
    return { ...r, verdict: "no_baseline" as const, basis: "none" as const, baseline_ref: null, confidence: "low" as const, explanation };
  }
  let basis = r.basis;
  if (basis === "photo" && !ref.photoKey) basis = ref.kind === "check" ? "checklist_pass" : "text_note";
  const confidence = basis !== "photo" && r.confidence === "high" ? "medium" : r.confidence;
  return { ...r, basis, confidence, indicative_signs: null };
}

export async function compareWithBaseline(insp: Inspection, f: Finding, photo: Buffer): Promise<BaselineComparison | null> {
  const found = await baselineCandidates(insp, f.room, f.checklistCode);
  if (!found) return null;
  const { base, candidates } = found;
  let mode: BaselineComparison["mode"] = "heuristic";
  let raw: z.infer<typeof ResultZ>;
  if (ctx.ai) {
    try {
      raw = await callModel(insp, f, photo, base.title, base.scheduledFor, candidates);
      mode = "gemini";
    } catch (e: any) {
      console.warn("[baseline] gemini failed, heuristic:", e?.message ?? e);
      raw = heuristic(f, photo, candidates);
    }
  } else raw = heuristic(f, photo, candidates);
  const r = sanitize(noDash(raw), candidates, f);
  const ref = candidates.find((c) => c.ref === r.baseline_ref) ?? null;
  return {
    verdict: r.verdict,
    basis: r.basis,
    confidence: r.confidence,
    explanation: r.explanation,
    indicativeSigns: r.verdict === "no_baseline" ? r.indicative_signs ?? null : null,
    baselineInspectionId: base.id,
    baselineInspectionTitle: base.title,
    baselineAt: base.scheduledFor,
    baselineRef: ref?.ref ?? null,
    baselineText: ref?.text ?? null,
    baselinePhotoKey: ref?.photoKey ?? null,
    baselinePhotoSha256: ref?.photoSha256 ?? null,
    mode,
    model: mode === "gemini" ? models.compare : null,
    at: now(),
  };
}
