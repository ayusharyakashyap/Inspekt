/**
 * Client concern triage: a client writes "the tap drips" (optionally with a photo) and Ops gets a draft:
 * is it a duplicate of an existing finding, already a known condition, a new issue, or just a question?
 * plus a neutral suggested reply. The draft is Ops-only — clients never see it, and Ops edits before sending.
 * Guardrails: any related ref must exist on this inspection; the reply never promises liability, fixes or costs.
 */
import { Type } from "@google/genai";
import { z } from "zod";
import { ctx, thinking, withTimeout } from "../ctx.js";
import { config, models } from "../config.js";
import type { Concern, ConcernTriage, Finding, Inspection } from "../types.js";
import { matchChecklist, matchKnown } from "./findingEngine.js";
import { noDash, NO_DASH_RULE } from "../text.js";

const now = () => new Date().toISOString();
const STOP = new Set("the a an is it its was were has have had my our this that there in on at of to and or but not with after before since for from very still also just been be are".split(" "));
const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));

const ResultZ = z.object({
  kind: z.enum(["duplicate", "known_condition", "new_issue", "question"]),
  related_ref: z.string().nullable().optional(),
  severity: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  checklist_code: z.string().nullable().optional(),
  summary: z.string(),
  suggested_reply: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
});
type Raw = z.infer<typeof ResultZ>;

function schema(insp: Inspection) {
  const t = insp.template;
  return {
    type: Type.OBJECT,
    properties: {
      kind: { type: Type.STRING, enum: ["duplicate", "known_condition", "new_issue", "question"] },
      related_ref: { type: Type.STRING, nullable: true, description: "Finding ref (e.g. SN-001) or known condition id, exactly as listed" },
      severity: { type: Type.STRING, enum: t.severities.map((s) => s.id), nullable: true },
      category: { type: Type.STRING, enum: t.categories.map((c) => c.id), nullable: true },
      checklist_code: { type: Type.STRING, nullable: true },
      summary: { type: Type.STRING, description: "One line for Ops" },
      suggested_reply: { type: Type.STRING, description: "2-3 sentence reply to the client, neutral and factual" },
      confidence: { type: Type.STRING, enum: ["high", "medium", "low"] },
    },
    required: ["kind", "summary", "suggested_reply", "confidence"],
    propertyOrdering: ["kind", "related_ref", "severity", "category", "checklist_code", "summary", "suggested_reply", "confidence"],
  };
}

function prompt(insp: Inspection, c: Concern, findings: Finding[]) {
  const t = insp.template;
  const v = t.vocabulary;
  const fl = findings.length ? findings.map((f) => `- ${f.ref} [${f.room}] ${f.title} (status ${f.decision?.label ?? "undecided"})`).join("\n") : "(none)";
  const kl = insp.knownConditions.length ? insp.knownConditions.map((k) => `- ${k.id} [${k.room}] ${k.text} (${k.source})`).join("\n") : "(none)";
  return `You triage a concern raised by the ${v.client.toLowerCase()} on "${insp.title}" (${t.name}) for the ${v.ops} team.
Concern${c.room ? ` (room: ${c.room})` : ""}: "${c.text}"${c.photoKey ? "\nThe attached image is the client's photo." : ""}

Existing ${v.findings.toLowerCase()}:
${fl}

${v.knownCondition}s (already recorded and accepted):
${kl}

Checklist codes: ${t.checklist.map((x) => `${x.code} ${x.title}`).join("; ")}
Severities: ${t.severities.map((s) => `${s.id} (${s.description})`).join("; ")}

kind:
- "duplicate": the same issue is already an existing ${v.finding.toLowerCase()}; related_ref = its ref.
- "known_condition": it matches a ${v.knownCondition.toLowerCase()}; related_ref = its id.
- "new_issue": a physical issue not yet recorded; suggest severity, category, checklist_code.
- "question": no physical issue, just a question.
suggested_reply: polite, factual, 2-3 sentences, addressed to the ${v.client.toLowerCase()}. Acknowledge, say what is on record (cite the ref) and that ${v.ops} will review.
NEVER promise a repair, admit or assign liability, or mention costs or amounts: those are Ops decisions.
${NO_DASH_RULE}`;
}

async function callModel(insp: Inspection, c: Concern, findings: Finding[]) {
  const photo = c.photoKey ? await ctx.media.get(c.photoKey).catch(() => null) : null;
  const res = await withTimeout(
    ctx.ai!.models.generateContent({
      model: models.triage,
      contents: [{
        role: "user",
        parts: [
          ...(photo ? [{ inlineData: { mimeType: photo.contentType || "image/jpeg", data: photo.data.toString("base64") } }] : []),
          { text: prompt(insp, c, findings) },
        ],
      }],
      config: { responseMimeType: "application/json", responseSchema: schema(insp), temperature: 0.2, ...thinking() },
    }),
    config.aiTimeoutMs,
    "concern triage",
  );
  return ResultZ.parse(JSON.parse(res.text ?? "{}"));
}

/** Deterministic fallback: known condition → duplicate (word overlap) → question → new issue. */
function heuristic(insp: Inspection, c: Concern, findings: Finding[]): Raw {
  const v = insp.template.vocabulary;
  const known = matchKnown(insp, c.text, c.room);
  if (known) return {
    kind: "known_condition", related_ref: known.id, summary: `Matches ${v.knownCondition.toLowerCase()} ${known.id}: ${known.text}`, confidence: "medium",
    suggested_reply: `Thanks for flagging this. It is already on record as ${known.id} ("${known.text}"), signed off ${known.signedOff}. ${v.ops} will review your note against that record.`,
  };
  const cw = words(c.text);
  let best: { f: Finding; score: number } | null = null;
  for (const f of findings) {
    let score = 0;
    for (const w of words(`${f.title} ${f.transcript}`)) if (cw.has(w)) score++;
    if (c.room && f.room === c.room) score++;
    if (score >= 3 && (!best || score > best.score)) best = { f, score };
  }
  if (best) return {
    kind: "duplicate", related_ref: best.f.ref, summary: `Likely the same as ${best.f.ref}: ${best.f.title}`, confidence: best.score >= 4 ? "medium" : "low",
    suggested_reply: `Thanks for flagging this. It looks like ${best.f.ref} ("${best.f.title}"), which is already on record. ${v.ops} will confirm and keep you updated in that thread.`,
  };
  if (/\?\s*$|^(when|what|who|how|why|can|could|will|is|are|do|does)\b/i.test(c.text.trim())) return {
    kind: "question", related_ref: null, summary: `Question: ${c.text.slice(0, 80)}`, confidence: "low",
    suggested_reply: `Thanks for your question. ${v.ops} will get back to you shortly.`,
  };
  const item = matchChecklist(insp, c.text, c.room);
  return {
    kind: "new_issue", related_ref: null, severity: null, category: item?.category ?? null, checklist_code: item?.code ?? null,
    summary: `New issue${c.room ? ` in ${c.room}` : ""}${item ? ` (${item.code} ${item.title})` : ""}: ${c.text.slice(0, 80)}`, confidence: "low",
    suggested_reply: `Thanks for raising this. It is not on the record yet, so ${v.ops} will review it and may log it as a ${v.finding.toLowerCase()}. We'll update you here.`,
  };
}

/** The related ref must exist; enums must belong to the template; otherwise downgrade. */
function sanitize(insp: Inspection, r: Raw, findings: Finding[]) {
  const t = insp.template;
  const f = r.related_ref ? findings.find((x) => x.ref === r.related_ref) ?? null : null;
  const k = r.related_ref ? insp.knownConditions.find((x) => x.id === r.related_ref) ?? null : null;
  let kind = r.kind;
  if (kind === "duplicate" && !f) kind = "new_issue";
  if (kind === "known_condition" && !k) kind = "new_issue";
  const ok = <T extends { id?: string; code?: string }>(list: T[], v?: string | null, key: "id" | "code" = "id") => (v && list.some((x) => x[key] === v) ? v : null);
  return {
    kind,
    finding: kind === "duplicate" ? f : null,
    known: kind === "known_condition" ? k : null,
    severity: kind === "new_issue" ? ok(t.severities, r.severity) : null,
    category: kind === "new_issue" ? ok(t.categories, r.category) : null,
    checklistCode: kind === "new_issue" ? ok(t.checklist, r.checklist_code, "code") : null,
    confidence: kind !== r.kind ? ("low" as const) : r.confidence,
  };
}

export async function triageConcern(insp: Inspection, c: Concern): Promise<ConcernTriage> {
  const findings = await ctx.data.listFindings(insp.id);
  let mode: ConcernTriage["mode"] = "heuristic";
  let raw: Raw;
  if (ctx.ai) {
    try {
      raw = await callModel(insp, c, findings);
      mode = "gemini";
    } catch (e: any) {
      console.warn("[triage] gemini failed, heuristic:", e?.message ?? e);
      raw = heuristic(insp, c, findings);
    }
  } else raw = heuristic(insp, c, findings);
  raw = noDash(raw);
  const s = sanitize(insp, raw, findings);
  return {
    kind: s.kind,
    relatedFindingId: s.finding?.id ?? null,
    relatedFindingRef: s.finding?.ref ?? null,
    relatedKnownConditionId: s.known?.id ?? null,
    severity: s.severity, category: s.category, checklistCode: s.checklistCode,
    summary: raw.summary, suggestedReply: raw.suggested_reply, confidence: s.confidence,
    mode, model: mode === "gemini" ? models.triage : null, at: now(),
  };
}
