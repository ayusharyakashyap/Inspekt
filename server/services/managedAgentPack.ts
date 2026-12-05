/**
 * Official BCA / DLP Handover Pack.
 * Primary: Gemini Managed Agent via ai.interactions.create({ agent, environment: "remote", background: true }),
 * polled with ai.interactions.get(id) so /unit renders a live steps timeline.
 * Fallback (agent unavailable / >MANAGED_AGENT_TIMEOUT_MS): gemini-4-neon structured synthesis, then a
 * deterministic template. Money math is always computed deterministically and the engine is labelled.
 */
import { randomUUID } from "node:crypto";
import { Type } from "@google/genai";
import { ctx, withTimeout } from "../ctx.js";
import { config } from "../config.js";
import { hub } from "../hub.js";
import type { Report, ReportStep } from "../types.js";
import { logEvent, mustUnit } from "./snagEngine.js";
import { computePackMath, deterministicNarrative, renderReportHtml, type Narrative } from "./reportTemplate.js";

const now = () => new Date().toISOString();

const NARRATIVE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    executive_summary: { type: Type.STRING },
    trade_notes: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { trade: { type: Type.STRING }, note: { type: Type.STRING } }, required: ["trade", "note"] } },
    payment_recommendation: { type: Type.STRING },
    closing_statement: { type: Type.STRING },
  },
  required: ["executive_summary", "trade_notes", "payment_recommendation", "closing_statement"],
};

function parseNarrative(text: string): Narrative | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    if (typeof j.executive_summary === "string" && Array.isArray(j.trade_notes)) return j as Narrative;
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

export async function startHandoverPack(unitId: string, mediaBase: string) {
  const report: Report = { id: randomUUID(), unitId, status: "running", mode: null, interactionId: null, steps: [], htmlKey: null, summary: null, createdAt: now(), completedAt: null };
  await ctx.data.putReport(report);
  hub.broadcast(unitId, { type: "report", report });
  void runPack(unitId, report.id, mediaBase);
  return report;
}

async function runPack(unitId: string, reportId: string, mediaBase: string) {
  const steps: ReportStep[] = [];
  const push = async (s: Omit<ReportStep, "id" | "at">, patch: Partial<Report> = {}) => {
    steps.push({ id: randomUUID(), at: now(), ...s });
    const r = await ctx.data.patchReport(unitId, reportId, { steps, ...patch });
    hub.broadcast(unitId, { type: "report", report: r });
  };
  try {
    const [unit, snags, checks, events] = await Promise.all([mustUnit(unitId), ctx.data.listSnags(unitId), ctx.data.listChecks(unitId), ctx.data.listEvents(unitId, 500)]);
    const math = computePackMath(unit, snags);
    const payload = {
      unit: { name: unit.name, address: unit.address, contract_sgd: unit.contractSgd, parties: unit.parties, specs: unit.specs, waivers: unit.waivers },
      snags: snags.map((s) => ({ ref: s.ref, room: s.room, title: s.title, severity: s.severity, trade: s.trade, clause: s.spec_clause_cited, sgd: s.estimated_rectification_sgd, decision: s.decision?.type ?? null, dlp: s.dlp_claim_sentence })),
      checks: checks.map((c) => ({ room: c.room, item: c.item, status: c.status, waiver: c.waiverId ?? null })),
      audit_events: events.map((e) => ({ seq: e.seq, type: e.event_type, room: e.room, status: e.status, at: e.created_at })),
    };
    await push({ kind: "info", title: "Event-sourced unit payload assembled", detail: `${snags.length} snags · ${checks.length} checks · ${events.length} audit events` });

    let narrative: Narrative | null = null;
    let mode: Report["mode"] = null;
    let engineLabel = "";
    let interactionId: string | null = null;

    // 1) Gemini Managed Agent (remote sandbox)
    if (ctx.ai) {
      const deadline = Date.now() + config.managedAgentTimeoutMs;
      try {
        await push({ kind: "reasoning", title: `Launching managed agent ${config.managedAgent}`, detail: "environment: remote · background: true" });
        const prompt = `You are preparing an Official BCA CONQUAS / Defect Liability Period Handover & Payment Release pack for a Singapore HDB BTO renovation.
Use the remote sandbox to compute: per-trade SLA schedule (CRITICAL 1 day, MAJOR 3, MINOR 7, COSMETIC 14), total rework exposure, 5% retention holdback on the contract, and recommended holdback = max(5% retention, 1.5 x exposure of snags not fixed on site).
Then reply with ONLY a JSON object: {"executive_summary": string, "trade_notes": [{"trade": string, "note": string}], "payment_recommendation": string, "closing_statement": string}.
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
      await push({ kind: "fallback", title: "No GEMINI_API_KEY → deterministic template", detail: "Managed agent and Gemini 4 Neon skipped" });
    }

    // 2) gemini-4-neon structured synthesis
    if (!narrative && ctx.ai) {
      try {
        await push({ kind: "reasoning", title: `Structured synthesis with ${config.opsModel}` });
        const res = await withTimeout(
          ctx.ai.models.generateContent({
            model: config.opsModel,
            contents: `Write the narrative sections of an Official BCA / DLP Handover & Payment Release report. Use these deterministic figures exactly: ${JSON.stringify(math)}. Data: ${JSON.stringify(payload)}`,
            config: { responseMimeType: "application/json", responseSchema: NARRATIVE_SCHEMA, temperature: 0.2 },
          }),
          20_000,
          "neon synthesis",
        );
        narrative = JSON.parse(res.text ?? "{}");
        mode = "neon-synthesis";
        engineLabel = `${config.opsModel} structured synthesis (fallback)`;
      } catch (e: any) {
        await push({ kind: "fallback", title: `${config.opsModel} synthesis failed → deterministic template`, detail: String(e?.message ?? e).slice(0, 240) });
      }
    }

    // 3) deterministic
    if (!narrative) {
      narrative = deterministicNarrative(unit, snags, math);
      mode = "deterministic-template";
      engineLabel = "Deterministic template (fallback)";
    }

    await push({ kind: "math", title: "Trade SLA schedule & 5% retention holdback", detail: `Exposure S$${math.totalExposure} · holdback S$${math.recommendedHoldback} · releasable S$${math.releasableNow}` });
    const generatedAt = new Date(Date.now() + 8 * 3600_000).toISOString(); // SGT display
    const html = renderReportHtml({ unit, snags, checks, math, narrative, mode: mode!, engineLabel, mediaBase, generatedAt });
    const htmlKey = `units/${unitId}/reports/${reportId}.html`;
    await ctx.media.put(htmlKey, Buffer.from(html, "utf8"), "text/html; charset=utf-8");
    await push({ kind: "report", title: "Final report saved", detail: ctx.media.locate(htmlKey) }, {
      status: "completed", mode, htmlKey, completedAt: now(),
      summary: { engine: engineLabel, exposure: math.totalExposure, holdback: math.recommendedHoldback, releasable: math.releasableNow, snags: snags.length },
    });
    await logEvent(unitId, "handover_pack_generated", mode ?? "system", null, { reportId, mode, htmlKey: ctx.media.locate(htmlKey) });
  } catch (e: any) {
    console.error("[pack] failed", e);
    await push({ kind: "fallback", title: "Report generation failed", detail: String(e?.message ?? e) }, { status: "failed", error: String(e?.message ?? e), completedAt: now() });
    await logEvent(unitId, "handover_pack_failed", "system", null, { reportId, error: String(e?.message ?? e) }, "needs_review");
  }
}
