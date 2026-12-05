/**
 * Multimodal finding assessment: HD photo + spoken transcript + the inspection template's checklist, severity scale,
 * categories and known conditions → strict JSON (title, severity, category, standard cited, record note, bbox).
 * The prompt and response schema are built from the template, so the same code serves renovation, tenancy and moving.
 * The model never estimates costs, that is an Ops decision.
 * Fallback chain: GEMINI_OPS_MODEL → GEMINI_FAST_FALLBACK_MODEL → deterministic heuristic (clearly labelled).
 */
import { Type } from "@google/genai";
import { z } from "zod";
import { ctx, thinking, withTimeout } from "../ctx.js";
import { config, models } from "../config.js";
import type { Inspection, Finding, BBox, ChecklistItem } from "../types.js";
import { checklistByCode, matchChecklist } from "./findingEngine.js";
import { noDash, NO_DASH_RULE } from "../text.js";

export interface Assessment {
  title: string;
  severity: string;
  category: string;
  checklistCode: string | null;
  standardCited: string;
  recordNote: string;
  boundingBox: BBox | null;
  rationale: string | null;
}

function schemaFor(insp: Inspection) {
  const sev = insp.template.severities.map((s) => s.id);
  const cat = insp.template.categories.map((c) => c.id);
  const zod = z.object({
    title: z.string().min(3),
    severity: z.enum(sev as [string, ...string[]]),
    category: z.enum(cat as [string, ...string[]]),
    checklist_code: z.string().nullable().optional(),
    standard_cited: z.string(),
    record_note: z.string(),
    bounding_box: z.array(z.number()).length(4).nullable().optional(),
    rationale: z.string().optional(),
  });
  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING, description: "Crisp headline, max 9 words" },
      severity: { type: Type.STRING, enum: sev },
      category: { type: Type.STRING, enum: cat },
      checklist_code: { type: Type.STRING, nullable: true, description: "Checklist item code this relates to, if any" },
      standard_cited: { type: Type.STRING, description: "Checklist code + standard + observed vs expected" },
      record_note: { type: Type.STRING, description: "One formal, factual sentence for the written record" },
      bounding_box: { type: Type.ARRAY, items: { type: Type.INTEGER }, nullable: true, description: "[ymin, xmin, ymax, xmax] normalized 0..1000" },
      rationale: { type: Type.STRING, description: "One sentence on what in the image supports the call" },
    },
    required: ["title", "severity", "category", "standard_cited", "record_note", "bounding_box"],
    propertyOrdering: ["title", "severity", "category", "checklist_code", "standard_cited", "record_note", "bounding_box", "rationale"],
  };
  return { zod, responseSchema };
}

function buildPrompt(insp: Inspection, f: Finding, item: ChecklistItem | null) {
  const t = insp.template;
  const checklist = t.checklist.map((c) => `- ${c.code} [${c.room}] ${c.title}, standard: ${c.standard}${c.reference ? ` (${c.reference})` : ""}, category ${c.category}`).join("\n");
  const severities = t.severities.map((s) => `- ${s.id}: ${s.description}`).join("\n");
  const categories = t.categories.map((c) => `${c.id} (${c.label})`).join(", ");
  const known = insp.knownConditions.map((k) => `- ${k.id} [${k.room}] ${k.text}`).join("\n") || "(none)";
  return `${t.assessorBrief}
Inspection: ${t.name}, ${insp.property.name} (${insp.property.address}).
Parties: ${t.vocabulary.worker} ${insp.parties.worker}; ${t.vocabulary.client} ${insp.parties.client}; ${insp.parties.ops}.
Room: ${f.room}.
${t.vocabulary.worker}'s spoken note (transcript): "${f.transcript}"
Most likely checklist item: ${item ? `${item.code} ${item.title}, ${item.standard}${item.reference ? ` (${item.reference})` : ""}` : "unknown, infer from the photo"}

Checklist:
${checklist}

Severity scale:
${severities}

Categories: ${categories}

Known pre-existing conditions (${t.vocabulary.knownCondition}), do NOT treat these as new:
${known}

Look at the photo and assess this ${t.vocabulary.finding.toLowerCase()}. Rules:
- standard_cited names the checklist code and standard${item?.reference ? " and reference" : ""} AND what you observe vs what is expected, e.g. "${item ? `${item.code}: ` : ""}observed … vs expected …".
- record_note: one formal, neutral sentence describing the issue, its location and size, suitable for a signed record.
- Do NOT estimate cost or price, that is decided by the operations team.
- ${NO_DASH_RULE}
- bounding_box: tight box around the issue in [ymin, xmin, ymax, xmax], integers 0..1000. If unsure, box the most likely region.`;
}

function toBBox(arr?: number[] | null): BBox | null {
  if (!arr || arr.length !== 4) return null;
  const [ymin, xmin, ymax, xmax] = arr.map((v) => Math.max(0, Math.min(1000, Math.round(v))));
  if (ymax <= ymin || xmax <= xmin) return null;
  return { ymin, xmin, ymax, xmax };
}

async function callModel(model: string, insp: Inspection, f: Finding, item: ChecklistItem | null, photo: Buffer, timeoutMs: number): Promise<Assessment> {
  const { zod, responseSchema } = schemaFor(insp);
  const res = await withTimeout(
    ctx.ai!.models.generateContent({
      model,
      contents: [{ role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: photo.toString("base64") } }, { text: buildPrompt(insp, f, item) }] }],
      config: { responseMimeType: "application/json", responseSchema, temperature: 0.2, ...thinking() },
    }),
    timeoutMs,
    model,
  );
  const p = zod.parse(JSON.parse(res.text ?? "{}"));
  return {
    title: noDash(p.title),
    severity: p.severity,
    category: p.category,
    checklistCode: p.checklist_code ?? item?.code ?? null,
    standardCited: noDash(p.standard_cited),
    recordNote: noDash(p.record_note),
    boundingBox: toBBox(p.bounding_box),
    rationale: p.rationale ? noDash(p.rationale) : null,
  };
}

/* Deterministic heuristic, only used when Gemini is unavailable. Labelled "heuristic" everywhere. */
export function heuristicAssessment(insp: Inspection, f: Finding, item: ChecklistItem | null, bboxHint: BBox | null): Assessment {
  const t = insp.template;
  const fb = item?.fallback;
  const severity = fb && t.severities.some((s) => s.id === fb.severity) ? fb.severity : t.severities[Math.min(2, t.severities.length - 1)].id;
  const title = item ? `${item.title.split("(")[0].trim()}: ${fb?.finding.split(";")[0] ?? "not to standard"}` : f.transcript.slice(0, 60);
  return {
    title: title.length > 70 ? title.slice(0, 67) + "…" : title,
    severity,
    category: item?.category ?? t.categories[0].id,
    checklistCode: item?.code ?? null,
    standardCited: item ? `${item.reference ? item.reference + " / " : ""}${item.code} ${item.title}: ${fb?.finding ?? "not to standard"} (expected: ${item.standard})` : `No matching checklist item, ${t.vocabulary.ops} to classify`,
    recordNote: `${t.vocabulary.finding} recorded in the ${f.room} of ${insp.property.name}: ${f.transcript.replace(/\.$/, "")}.`,
    boundingBox: bboxHint,
    rationale: "Heuristic classification from transcript + checklist keywords (Gemini unavailable).",
  };
}

export async function assessFinding(insp: Inspection, f: Finding, photo: Buffer, bboxHint: BBox | null) {
  const item = checklistByCode(insp, f.checklistCode) || matchChecklist(insp, f.transcript, f.room);
  if (!ctx.ai) return { mode: "heuristic" as const, model: null, assessment: heuristicAssessment(insp, f, item, bboxHint), note: "GEMINI_API_KEY not configured" };
  const primary = models.assess;
  try {
    return { mode: "gemini" as const, model: primary, assessment: await callModel(primary, insp, f, item, photo, config.aiTimeoutMs), note: null };
  } catch (e: any) {
    console.warn(`[assess] ${primary} failed: ${e?.message ?? e}`);
    // Second chance on the other model (fast model, or the ops model if the fast one was primary).
    const second = primary === config.fastModel ? config.opsModel : config.fastModel;
    try {
      return { mode: "fast-fallback" as const, model: second, assessment: await callModel(second, insp, f, item, photo, config.aiTimeoutMs), note: `${primary}: ${String(e?.message ?? e).slice(0, 160)}` };
    } catch (e2: any) {
      console.warn(`[assess] ${second} failed: ${e2?.message ?? e2}`);
      return { mode: "heuristic" as const, model: null, assessment: heuristicAssessment(insp, f, item, bboxHint), note: `models failed: ${String(e2?.message ?? e2).slice(0, 160)}` };
    }
  }
}
