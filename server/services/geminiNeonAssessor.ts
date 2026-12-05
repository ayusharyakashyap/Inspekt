/**
 * gemini-4-neon multimodal assessment: HD photo + spoken transcript + quote line item + BCA CONQUAS tolerance + waivers
 * → strict JSON (severity, trade, clause, SGD, DLP sentence, [ymin,xmin,ymax,xmax] 0..1000 bbox).
 * Fallback chain: gemini-4-neon → GEMINI_FAST_FALLBACK_MODEL → deterministic heuristic (clearly labelled).
 */
import { Type } from "@google/genai";
import { z } from "zod";
import { ctx, withTimeout } from "../ctx.js";
import { config } from "../config.js";
import type { Unit, Snag, BBox, Severity, Trade, SpecItem } from "../types.js";
import { matchSpec } from "./snagEngine.js";

const SEVERITIES = ["CRITICAL", "MAJOR", "MINOR", "COSMETIC"] as const;
const TRADES = ["WET_WORKS_TILING", "CARPENTRY", "PLUMBING_SANITARY", "ELECTRICAL", "PAINTING_GLAZING"] as const;

const AssessmentZ = z.object({
  title: z.string().min(3),
  severity: z.enum(SEVERITIES),
  trade: z.enum(TRADES),
  spec_code: z.string().nullable().optional(),
  spec_clause_cited: z.string(),
  estimated_rectification_sgd: z.number().nonnegative(),
  dlp_claim_sentence: z.string(),
  bounding_box: z.array(z.number()).length(4).nullable().optional(),
  rationale: z.string().optional(),
});

export interface Assessment {
  title: string;
  severity: Severity;
  trade: Trade;
  spec_code: string | null;
  spec_clause_cited: string;
  estimated_rectification_sgd: number;
  dlp_claim_sentence: string;
  bounding_box: BBox | null;
  rationale: string | null;
}

const responseSchema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING, description: "Crisp defect headline, max 9 words" },
    severity: { type: Type.STRING, enum: [...SEVERITIES] },
    trade: { type: Type.STRING, enum: [...TRADES] },
    spec_code: { type: Type.STRING, nullable: true, description: "Quote line item code violated, e.g. K-02" },
    spec_clause_cited: { type: Type.STRING, description: "Exact BCA CONQUAS clause + Quote item + measured vs allowed tolerance" },
    estimated_rectification_sgd: { type: Type.NUMBER, description: "Singapore dollars rework cost exposure" },
    dlp_claim_sentence: { type: Type.STRING, description: "Formal Defect Liability Period claim sentence" },
    bounding_box: {
      type: Type.ARRAY, items: { type: Type.INTEGER }, nullable: true,
      description: "[ymin, xmin, ymax, xmax] of the defect, normalized 0..1000",
    },
    rationale: { type: Type.STRING, description: "One sentence on what in the image supports the call" },
  },
  required: ["title", "severity", "trade", "spec_clause_cited", "estimated_rectification_sgd", "dlp_claim_sentence", "bounding_box"],
  propertyOrdering: ["title", "severity", "trade", "spec_code", "spec_clause_cited", "estimated_rectification_sgd", "dlp_claim_sentence", "bounding_box", "rationale"],
};

function buildPrompt(unit: Unit, snag: Snag, spec: SpecItem | null) {
  const specs = unit.specs.map((s) => `- ${s.code} [${s.room}] ${s.title} — tolerance: ${s.tolerance} — ${s.conquasRef} — quoted S$${s.quoteSgd}`).join("\n");
  const waivers = unit.waivers.map((w) => `- ${w.id} [${w.room}] ${w.text}`).join("\n");
  return `You are a BCA CONQUAS-accredited defect assessor for a Singapore HDB BTO renovation handover.
Unit: ${unit.name} (${unit.address}). Main contractor: ${unit.parties.mainCon}.
Room: ${snag.room}.
Inspector's spoken note (transcript): "${snag.transcript}"
Most likely quote line item: ${spec ? `${spec.code} ${spec.title} — ${spec.tolerance} (${spec.conquasRef})` : "unknown — infer from the photo"}

Renovation quotation & BCA CONQUAS tolerance spec:
${specs}

Pre-existing waivers (do NOT treat these as new defects):
${waivers}

Look at the photo. Assess the defect against the spec. Rules:
- severity: CRITICAL = safety/water ingress/electrical; MAJOR = out of tolerance functional or wet-works; MINOR = visible workmanship; COSMETIC = finish only.
- spec_clause_cited must name the BCA CONQUAS clause AND quote item AND measured-vs-allowed, e.g. "BCA CONQUAS 9th Ed §4.1 / Quote #K-02: Countertop joint gap ~4.0mm exceeds 1.5mm max tolerance".
- estimated_rectification_sgd: realistic 2026 Singapore labour+material rework cost for this single defect.
- dlp_claim_sentence: one formal sentence the homeowner can send the contractor under the Defect Liability Period.
- bounding_box: tight box around the defect in [ymin, xmin, ymax, xmax], integers 0..1000. If unsure, box the most likely region.`;
}

function toBBox(arr?: number[] | null): BBox | null {
  if (!arr || arr.length !== 4) return null;
  const c = arr.map((v) => Math.max(0, Math.min(1000, Math.round(v))));
  const [ymin, xmin, ymax, xmax] = c;
  if (ymax <= ymin || xmax <= xmin) return null;
  return { ymin, xmin, ymax, xmax };
}

async function callModel(model: string, unit: Unit, snag: Snag, spec: SpecItem | null, photo: Buffer, timeoutMs: number) {
  const ai = ctx.ai!;
  const res = await withTimeout(
    ai.models.generateContent({
      model,
      contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: photo.toString("base64") } }, { text: buildPrompt(unit, snag, spec) }] }],
      config: { responseMimeType: "application/json", responseSchema, temperature: 0.2 },
    }),
    timeoutMs,
    model,
  );
  const parsed = AssessmentZ.parse(JSON.parse(res.text ?? "{}"));
  return {
    title: parsed.title,
    severity: parsed.severity,
    trade: parsed.trade,
    spec_code: parsed.spec_code ?? spec?.code ?? null,
    spec_clause_cited: parsed.spec_clause_cited,
    estimated_rectification_sgd: Math.round(parsed.estimated_rectification_sgd),
    dlp_claim_sentence: parsed.dlp_claim_sentence,
    bounding_box: toBBox(parsed.bounding_box),
    rationale: parsed.rationale ?? null,
  } satisfies Assessment;
}

/* Deterministic heuristic — only used when Gemini is unavailable. Labelled "heuristic" everywhere. */
const HEUR: Record<string, { sev: Severity; sgd: number; measure: string }> = {
  "K-01": { sev: "MINOR", sgd: 120, measure: "door misalignment exceeds ≤2.0mm tolerance" },
  "K-02": { sev: "MAJOR", sgd: 380, measure: "joint gap ~4.0mm exceeds 1.5mm max tolerance; silicone seal discontinuous" },
  "K-03": { sev: "MAJOR", sgd: 450, measure: "hollow sound on tapping rod (0 permitted); chipped arris" },
  "MB-01": { sev: "CRITICAL", sgd: 520, measure: "perimeter seal not watertight" },
  "MBR-01": { sev: "MINOR", sgd: 220, measure: "edge-banding delaminating, visible at 1.5m daylight check" },
  "EL-01": { sev: "CRITICAL", sgd: 180, measure: "socket outlet failed polarity / earth loop test" },
};

export function heuristicAssessment(unit: Unit, snag: Snag, spec: SpecItem | null, bboxHint: BBox | null): Assessment {
  const h = spec ? HEUR[spec.code] : null;
  const trade: Trade = spec?.trade ?? (/paint|stain|glass|glaz/i.test(snag.transcript) ? "PAINTING_GLAZING" : "CARPENTRY");
  const title = spec ? `${spec.title.split("(")[0].trim()} — ${h?.measure.split(";")[0] ?? "out of spec"}` : snag.transcript.slice(0, 60);
  return {
    title: title.length > 70 ? title.slice(0, 67) + "…" : title,
    severity: h?.sev ?? "MINOR",
    trade,
    spec_code: spec?.code ?? null,
    spec_clause_cited: spec ? `${spec.conquasRef} / Quote #${spec.code}: ${h?.measure ?? spec.tolerance}` : "No matching quote line item — Ops to classify",
    estimated_rectification_sgd: h?.sgd ?? 150,
    dlp_claim_sentence: `Pursuant to the Defect Liability Period under the renovation contract for ${unit.name}, ${unit.parties.mainCon} is hereby notified to rectify the defect in the ${snag.room} (${spec ? `Quote #${spec.code}` : "unclassified"}) at no cost to the owners within the agreed rectification window.`,
    bounding_box: bboxHint,
    rationale: "Heuristic classification from transcript + quote keywords (Gemini unavailable).",
  };
}

export async function assessSnag(unit: Unit, snag: Snag, photo: Buffer, bboxHint: BBox | null) {
  const spec = (snag.spec_code && unit.specs.find((s) => s.code === snag.spec_code)) || matchSpec(unit, snag.transcript, snag.room);
  if (!ctx.ai) {
    return { mode: "heuristic" as const, model: null, assessment: heuristicAssessment(unit, snag, spec, bboxHint), note: "GEMINI_API_KEY not configured" };
  }
  try {
    return { mode: "gemini-4-neon" as const, model: config.opsModel, assessment: await callModel(config.opsModel, unit, snag, spec, photo, 20_000), note: null };
  } catch (e: any) {
    console.warn(`[neon] ${config.opsModel} failed: ${e?.message ?? e}`);
    try {
      return { mode: "fast-fallback" as const, model: config.fastModel, assessment: await callModel(config.fastModel, unit, snag, spec, photo, 12_000), note: `${config.opsModel}: ${String(e?.message ?? e).slice(0, 160)}` };
    } catch (e2: any) {
      console.warn(`[neon] ${config.fastModel} failed: ${e2?.message ?? e2}`);
      return { mode: "heuristic" as const, model: null, assessment: heuristicAssessment(unit, snag, spec, bboxHint), note: `models failed: ${String(e2?.message ?? e2).slice(0, 160)}` };
    }
  }
}
