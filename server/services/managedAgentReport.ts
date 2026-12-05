/**
 * Inspection record ("proof record") generation.
 * Primary: Gemini Managed Agent via ai.interactions.create({ agent, environment: "remote", background: true }),
 * polled with ai.interactions.get(id) so the client portal renders a live steps timeline.
 * Fallback (agent unavailable / >MANAGED_AGENT_TIMEOUT_MS): Gemini structured synthesis, then a deterministic template.
 * All numbers are computed deterministically from Ops-entered data; the engine that wrote the narrative is labelled.
 */
import { randomUUID } from "node:crypto";
import { Type } from "@google/genai";
import { ctx, withTimeout } from "../ctx.js";
import { config } from "../config.js";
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

function parseNarrative(text: string): Narrative | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    if (typeof j.executive_summary === "string" && Array.isArray(j.category_notes)) return j as Narrative;
  } catch {}
  return null;
}

function describeStep(s: any): Omit<ReportStep, "id" | "at"> | null {
  const text = (parts?: any[]) => (parts ?? []).map((p) => p?.text).filter(Boolean).join(" ").slice(0, 400);
  switch (s?.type) {
    case "thought":
      return { kind: "reasoning", title: "Reasoning", detail: text(s.summary) || undefined };
    case "code_execution_call":
      return { kind: "sandbox", title: "Remote sandbox · code execution", detail: String(s.arguments?.code ?? "").slice(0, 600) };
    case "code_execution_result":
      return { kind: "math", title: "Sandbox result", detail: String(s.result ?? s.output ?? "").slice(0, 600) };
    case "model_output":
      return { kind: "report", title: "Draft report output", detail: text(s.content) };
    case "function_call":
    case "google_search_call":
    case "url_context_call":
      return { kind: "sandbox", title: `Tool · ${s.type.replace(/_/g, " ")}`, detail: s.name };
    default:
      return s?.type ? { kind: "info", title: s.type.replace(/_/g, " ") } : null;
  }
}

export async function startRecord(inspectionId: string, mediaBase: string) {
  const report: Report = { id: randomUUID(), inspectionId, status: "running", mode: null, interactionId: null, steps: [], htmlKey: null, summary: null, createdAt: now(), completedAt: null };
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
    let interactionId: string | null = null;

    // 1) Gemini Managed Agent (remote sandbox)
    if (ctx.ai) {
      const deadline = Date.now() + config.managedAgentTimeoutMs;
      try {
        await push({ kind: "reasoning", title: `Launching managed agent ${config.managedAgent}`, detail: "environment: remote · background: true" });
        const prompt = `You are preparing the "${t.vocabulary.reportTitle}" for a ${t.name} carried out by ${insp.parties.ops}.
Use the remote sandbox to verify the deterministic figures provided (counts per severity and category, SLA due dates from each severity's slaDays, totals of costs ENTERED BY OPS, and contract holdback if present). Never estimate or invent costs. Where findings carry a baseline comparison, summarize it factually (new / worsened / pre-existing / no baseline record) without assigning liability.
${NO_DASH_RULE}
Then reply with ONLY a JSON object: {"executive_summary": string, "category_notes": [{"category": string, "note": string}], "recommendation": string, "closing_statement": string}.
DATA:
${JSON.stringify(payload)}`;
        const created: any = await withTimeout(
          (ctx.ai as any).interactions.create({ agent: config.managedAgent, environment: "remote", background: true, input: prompt }),
          Math.max(3000, deadline - Date.now()),
          "interactions.create",
        );
        interactionId = created.id;
        await push({ kind: "sandbox", title: "Remote sandbox provisioned", detail: `interaction ${created.id}` }, { interactionId });
        let seen = 0;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 1500));
          const it: any = await withTimeout((ctx.ai as any).interactions.get(created.id), 8000, "interactions.get");
          const st: any[] = it.steps ?? [];
          for (; seen < st.length; seen++) {
            const d = describeStep(st[seen]);
            if (d) await push(d);
          }
          if (it.status === "completed") {
            narrative = parseNarrative(it.output_text ?? "");
            if (!narrative) throw new Error("agent output was not the expected JSON");
            mode = "managed-agent";
            engineLabel = `Gemini Managed Agent · ${config.managedAgent} (remote sandbox)`;
            break;
          }
          if (["failed", "cancelled", "budget_exceeded", "incomplete"].includes(it.status)) throw new Error(`agent status ${it.status}`);
        }
        if (!narrative) throw new Error(`exceeded ${config.managedAgentTimeoutMs}ms`);
      } catch (e: any) {
        await push({ kind: "fallback", title: "Managed agent unavailable → falling back", detail: String(e?.message ?? e).slice(0, 240) });
        if (interactionId) void (ctx.ai as any).interactions.cancel?.(interactionId).catch(() => undefined);
      }
    } else {
      await push({ kind: "fallback", title: "No GEMINI_API_KEY → deterministic template", detail: "Managed agent and Gemini synthesis skipped" });
    }

    // 2) gemini-4-neon structured synthesis
    if (!narrative && ctx.ai) {
      try {
        await push({ kind: "reasoning", title: `Structured synthesis with ${config.opsModel}` });
        const res = await withTimeout(
          ctx.ai.models.generateContent({
            model: config.opsModel,
            contents: `Write the narrative sections of a "${t.vocabulary.reportTitle}". ${NO_DASH_RULE} Use the deterministic figures exactly; only mention costs that Ops entered; never estimate costs. Data: ${JSON.stringify(payload)}`,
            config: { responseMimeType: "application/json", responseSchema: NARRATIVE_SCHEMA, temperature: 0.2 },
          }),
          20_000,
          "neon synthesis",
        );
        narrative = JSON.parse(res.text ?? "{}");
        mode = "gemini-synthesis";
        engineLabel = `${config.opsModel} structured synthesis (fallback)`;
      } catch (e: any) {
        await push({ kind: "fallback", title: `${config.opsModel} synthesis failed → deterministic template`, detail: String(e?.message ?? e).slice(0, 240) });
      }
    }

    // 3) deterministic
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
