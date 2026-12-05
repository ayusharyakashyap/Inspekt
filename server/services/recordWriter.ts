/**
 * Inspection record ("proof record") generation.
 * Every figure (counts, SLA due dates, Ops-entered costs, holdback) is computed in code. Gemini only writes the
 * narrative sections from the event-sourced payload; if it fails or times out, a deterministic template does.
 * The engine that wrote the narrative is labelled on the record.
 */
import { randomUUID } from "node:crypto";
import { Type } from "@google/genai";
import { ctx, thinking, withTimeout } from "../ctx.js";
import { config, models } from "../config.js";
import { hub } from "../hub.js";
import type { Report, ReportStep } from "../types.js";
import { logEvent, mustInspection } from "./findingEngine.js";
import { computeRecordMath, deterministicNarrative, renderRecordHtml, type Narrative } from "./reportTemplate.js";
import { noDash, NO_DASH_RULE } from "../text.js";

const now = () => new Date().toISOString();

const NARRATIVE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    executive_summary: { type: Type.STRING },
    category_notes: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { category: { type: Type.STRING }, note: { type: Type.STRING } }, required: ["category", "note"] } },
    recommendation: { type: Type.STRING },
    closing_statement: { type: Type.STRING },
  },
  required: ["executive_summary", "category_notes", "recommendation", "closing_statement"],
};

export async function startRecord(inspectionId: string, mediaBase: string) {
  const report: Report = { id: randomUUID(), inspectionId, status: "running", mode: null, steps: [], htmlKey: null, summary: null, createdAt: now(), completedAt: null };
  await ctx.data.putReport(report);
  hub.broadcast(inspectionId, { type: "report", report });
  void runRecord(inspectionId, report.id, mediaBase);
  return report;
}

async function runRecord(inspectionId: string, reportId: string, mediaBase: string) {
  const steps: ReportStep[] = [];
  const push = async (s: Omit<ReportStep, "id" | "at">, patch: Partial<Report> = {}) => {
    steps.push({ id: randomUUID(), at: now(), ...s });
    const r = await ctx.data.patchReport(inspectionId, reportId, { steps, ...patch });
    hub.broadcast(inspectionId, { type: "report", report: r });
  };
  try {
    const [insp, findings, checks, events, concerns, comments] = await Promise.all([mustInspection(inspectionId), ctx.data.listFindings(inspectionId), ctx.data.listChecks(inspectionId), ctx.data.listEvents(inspectionId, 1000), ctx.data.listConcerns(inspectionId), ctx.data.listComments(inspectionId)]);
    const t = insp.template;
    const math = computeRecordMath(insp, findings);
    const payload = {
      inspection: { title: insp.title, type: insp.type, template: t.name, template_version: t.version, property: insp.property, parties: insp.parties, vocabulary: t.vocabulary, severities: t.severities, categories: t.categories, known_conditions: insp.knownConditions },
      findings: findings.map((f) => ({ ref: f.ref, room: f.room, title: f.title, severity: f.severity, category: f.category, standard: f.standardCited, record_note: f.recordNote, ops_cost: f.cost?.amount ?? null, decision: f.decision?.label ?? null, evidence_sha256: f.evidence.map((e) => e.sha256), baseline: f.baseline ? { verdict: f.baseline.verdict, basis: f.baseline.basis, confidence: f.baseline.confidence, ref: f.baseline.baselineRef, explanation: f.baseline.explanation } : null })),
      checks: checks.map((c) => ({ room: c.room, item: c.item, status: c.status, known_condition: c.knownConditionId ?? null })),
      audit_events: events.map((e) => ({ seq: e.seq, type: e.event_type, room: e.room, status: e.status, at: e.created_at })),
      deterministic_figures: math,
    };
    await push({ kind: "info", title: "Event-sourced inspection payload assembled", detail: `${findings.length} ${t.vocabulary.findings.toLowerCase()} · ${checks.length} checks · ${events.length} audit events · ${findings.reduce((a, f) => a + f.evidence.length, 0)} hashed evidence files` });

    let narrative: Narrative | null = null;
    let mode: Report["mode"] = null;
    let engineLabel = "";

    // 1) Gemini writes the narrative
    if (ctx.ai) {
      try {
        await push({ kind: "reasoning", title: `Writing the narrative with ${models.record}` });
        const res = await withTimeout(
          ctx.ai.models.generateContent({
            model: models.record,
            contents: `Write the narrative sections of a "${t.vocabulary.reportTitle}" for a ${t.name} carried out for ${insp.parties.ops}.
Use the deterministic figures exactly as given; never compute, estimate or invent costs (only quote costs Ops entered). Where findings carry a baseline comparison, summarize it factually (new, worsened, pre-existing, no baseline record) without assigning liability. Be concise and formal.
${NO_DASH_RULE}
DATA: ${JSON.stringify(payload)}`,
            config: { responseMimeType: "application/json", responseSchema: NARRATIVE_SCHEMA, temperature: 0.2, ...thinking() },
          }),
          config.aiTimeoutMs,
          "record narrative",
        );
        narrative = JSON.parse(res.text ?? "{}");
        if (typeof narrative?.executive_summary !== "string" || !Array.isArray(narrative.category_notes)) throw new Error("narrative was not the expected JSON");
        mode = "gemini-synthesis";
        engineLabel = models.record;
      } catch (e: any) {
        narrative = null;
        await push({ kind: "fallback", title: `${models.record} failed → deterministic template`, detail: String(e?.message ?? e).slice(0, 240) });
      }
    } else {
      await push({ kind: "fallback", title: "No GEMINI_API_KEY → deterministic template" });
    }

    // 2) deterministic
    if (!narrative) {
      narrative = deterministicNarrative(insp, findings, math);
      mode = "deterministic-template";
      engineLabel = "Deterministic template (fallback)";
    }

    narrative = noDash(narrative);
    await push({ kind: "math", title: "Deterministic schedule & totals", detail: `${math.findings} items · ${math.open} open · Ops-entered cost ${math.currency} ${math.costTotal}${math.contract ? ` · holdback ${math.currency} ${math.contract.holdback}` : ""}` });
    const generatedAt = new Date(Date.now() + 8 * 3600_000).toISOString(); // SGT display
    const html = renderRecordHtml({ insp, findings, checks, events, math, narrative, mode: mode!, engineLabel, mediaBase, generatedAt, concerns, comments });
    const htmlKey = `inspections/${inspectionId}/reports/${reportId}.html`;
    await ctx.media.put(htmlKey, Buffer.from(html, "utf8"), "text/html; charset=utf-8");
    await push({ kind: "report", title: "Final record saved", detail: ctx.media.locate(htmlKey) }, {
      status: "completed", mode, htmlKey, completedAt: now(),
      summary: { engine: engineLabel, findings: math.findings, open: math.open, costTotal: math.costTotal, currency: math.currency, holdback: math.contract?.holdback ?? null, releasable: math.contract?.releasable ?? null },
    });
    await logEvent(inspectionId, "record_generated", mode ?? "system", null, { reportId, mode, htmlKey: ctx.media.locate(htmlKey) });
  } catch (e: any) {
    console.error("[record] failed", e);
    await push({ kind: "fallback", title: "Report generation failed", detail: String(e?.message ?? e) }, { status: "failed", error: String(e?.message ?? e), completedAt: now() });
    await logEvent(inspectionId, "record_failed", "system", null, { reportId, error: String(e?.message ?? e) }, "needs_review");
  }
}
