/**
 * "Ask anything" for Ops, Gemini with typed query tools over one inspection.
 * The model has no raw DB access, only these four tools. Tool enums come from the inspection's template.
 * Without a key, a deterministic router answers the same questions with the same tools (labelled "local-router").
 */
import { Type, type FunctionDeclaration, type Content } from "@google/genai";
import { ctx, thinking, withTimeout } from "../ctx.js";
import { config, models } from "../config.js";
import type { Finding, Inspection } from "../types.js";
import { mustInspection } from "./findingEngine.js";
import { noDash, NO_DASH_RULE } from "../text.js";

function declFor(insp: Inspection): FunctionDeclaration[] {
  const t = insp.template;
  return [
    {
      name: "query_findings",
      description: `List ${t.vocabulary.findings.toLowerCase()} with optional filters. Returns ref, room, title, severity, category, ops-entered cost, decision and baseline comparison (new / worsened / pre_existing / no_baseline).`,
      parameters: {
        type: Type.OBJECT,
        properties: {
          room: { type: Type.STRING, nullable: true },
          severity: { type: Type.STRING, enum: t.severities.map((s) => s.id), nullable: true },
          text: { type: Type.STRING, nullable: true, description: "substring match on title/transcript" },
        },
      },
    },
    {
      name: "filter_by_category_or_status",
      description: "Filter findings by category and/or decision status.",
      parameters: {
        type: Type.OBJECT,
        properties: {
          category: { type: Type.STRING, enum: t.categories.map((c) => c.id), nullable: true },
          status: { type: Type.STRING, enum: ["undecided", "any", ...t.resolutions.map((r) => r.id)], nullable: true },
        },
      },
    },
    {
      name: "summarize_costs",
      description: "Totals of costs ENTERED BY OPS (never estimated), split by category and decision, plus how many findings have no cost yet and any contract retention.",
      parameters: { type: Type.OBJECT, properties: {} },
    },
    {
      name: "get_audit_timeline",
      description: "Recent append-only audit events (room entries, checks, findings, evidence hashes, decisions), newest last.",
      parameters: { type: Type.OBJECT, properties: { limit: { type: Type.INTEGER, nullable: true }, finding_ref: { type: Type.STRING, nullable: true } } },
    },
  ];
}

const brief = (insp: Inspection) => (f: Finding) => ({
  ref: f.ref, room: f.room, title: f.title,
  severity: insp.template.severities.find((s) => s.id === f.severity)?.label ?? f.severity,
  category: insp.template.categories.find((c) => c.id === f.category)?.label ?? f.category,
  cost: f.cost?.amount ?? null, decision: f.decision?.label ?? "undecided", status: f.status,
  baseline: f.baseline ? `${f.baseline.verdict} (basis ${f.baseline.basis}${f.baseline.baselineRef ? ` ${f.baseline.baselineRef}` : ""}, ${f.baseline.confidence})` : null,
});

export async function runOpsTool(inspectionId: string, name: string, args: Record<string, any>) {
  const [findings, insp] = await Promise.all([ctx.data.listFindings(inspectionId), mustInspection(inspectionId)]);
  const catLabel = (id: string | null) => insp.template.categories.find((c) => c.id === id)?.label ?? id ?? "Unclassified";
  switch (name) {
    case "query_findings":
      return findings
        .filter((f) => !args.room || f.room.toLowerCase().includes(String(args.room).toLowerCase()))
        .filter((f) => !args.severity || f.severity === args.severity)
        .filter((f) => !args.text || `${f.title} ${f.transcript}`.toLowerCase().includes(String(args.text).toLowerCase()))
        .map(brief(insp));
    case "filter_by_category_or_status":
      return findings
        .filter((f) => !args.category || f.category === args.category)
        .filter((f) => !args.status || args.status === "any" || (args.status === "undecided" ? !f.decision : f.decision?.type === args.status))
        .map(brief(insp));
    case "summarize_costs": {
      const byCategory: Record<string, number> = {};
      const byDecision: Record<string, number> = {};
      let total = 0;
      for (const f of findings) {
        const v = f.cost?.amount ?? 0;
        total += v;
        byCategory[catLabel(f.category)] = (byCategory[catLabel(f.category)] ?? 0) + v;
        const d = f.decision?.label ?? "undecided";
        byDecision[d] = (byDecision[d] ?? 0) + v;
      }
      const pct = insp.template.commercial?.retentionPct;
      return {
        currency: insp.currency, total_entered_cost: total, by_category: byCategory, by_decision: byDecision,
        findings_without_cost: findings.filter((f) => !f.cost).length,
        contract_value: insp.contractValue, retention: pct && insp.contractValue ? { pct, amount: Math.round((insp.contractValue * pct) / 100) } : null,
      };
    }
    case "get_audit_timeline": {
      const events = await ctx.data.listEvents(inspectionId, Math.min(Number(args.limit ?? 25), 100));
      const findingId = args.finding_ref ? findings.find((f) => f.ref === String(args.finding_ref))?.id : null;
      return events
        .filter((e) => !findingId || (e.payload as any)?.findingId === findingId)
        .map((e) => ({ seq: e.seq, at: e.created_at, type: e.event_type, actor: e.actor, room: e.room, status: e.status, payload: e.payload }));
    }
    default:
      return { error: `unknown tool ${name}` };
  }
}

/* -------------------------- deterministic router --------------------------- */

async function localRouter(insp: Inspection, q: string) {
  const calls: { name: string; args: any; result: any }[] = [];
  const call = async (name: string, args: any) => {
    const result = await runOpsTool(insp.id, name, args);
    calls.push({ name, args, result });
    return result as any;
  };
  const cur = insp.currency;
  const fmt = (list: any[]) => (list.length ? list.map((f) => `${f.ref} · ${f.room} · ${f.title}${f.cost != null ? ` · ${cur} ${f.cost}` : ""} · ${f.decision}`).join("\n") : "None.");
  if (/cost|total|\$|money|price|retention|holdback/i.test(q)) {
    const r = await call("summarize_costs", {});
    return { answer: `Ops-entered costs: ${cur} ${r.total_entered_cost.toLocaleString()} across ${Object.keys(r.by_category).length} categor(ies). ${r.findings_without_cost} finding(s) still need a cost from Ops.${r.retention ? ` Contract retention (${r.retention.pct}%) = ${cur} ${r.retention.amount.toLocaleString()}.` : ""}`, calls };
  }
  if (/timeline|audit|history|log|happened|hash/i.test(q)) {
    const r = await call("get_audit_timeline", { limit: 12 });
    return { answer: r.map((e: any) => `#${e.seq} ${e.type}${e.room ? ` · ${e.room}` : ""}`).join("\n") || "No events yet.", calls };
  }
  const t = insp.template;
  const ql = q.toLowerCase();
  const category = t.categories.find((c) => c.label.toLowerCase().split(/[^a-z]+/).some((w) => w.length > 3 && ql.includes(w)))?.id;
  const resolution = t.resolutions.find((r) => ql.includes(r.label.toLowerCase().split(" ")[0]))?.id;
  const status = /undecided|pending|open|waiting|not decided/i.test(q) ? "undecided" : resolution;
  const severity = t.severities.find((s) => ql.includes(s.label.toLowerCase()))?.id;
  let r: any[];
  if (category || status) {
    r = await call("filter_by_category_or_status", { category, status });
    if (severity) r = r.filter((f) => f.severity === t.severities.find((s) => s.id === severity)?.label);
  } else r = await call("query_findings", { severity });
  return { answer: fmt(r), calls };
}

/* ------------------------------ gemini loop ------------------------------- */

export async function askInspection(inspectionId: string, question: string) {
  const insp = await mustInspection(inspectionId);
  if (!ctx.ai) return { mode: "local-router" as const, model: null, ...(await localRouter(insp, question)) };
  const calls: { name: string; args: any; result: any }[] = [];
  const contents: Content[] = [{ role: "user", parts: [{ text: question }] }];
  const v = insp.template.vocabulary;
  try {
    for (let i = 0; i < 5; i++) {
      const res = await withTimeout(
        ctx.ai.models.generateContent({
          model: models.assistant,
          contents,
          config: {
            temperature: 0.1,
            ...thinking(),
            tools: [{ functionDeclarations: declFor(insp) }],
            systemInstruction: `You are the ${v.ops} assistant for ${insp.parties.ops} on "${insp.title}" (${insp.template.name}). Answer in 1 to 4 crisp lines using ONLY data from the tools. Use refs like ${v.findingPrefix}-001. Only quote costs that Ops entered (summarize_costs); never estimate costs yourself. Today is ${new Date().toDateString()}. ${NO_DASH_RULE}`,
          },
        }),
        config.aiTimeoutMs,
        "ops assistant",
      );
      const fcs = res.functionCalls ?? [];
      if (!fcs.length) return { mode: "gemini" as const, model: models.assistant, answer: noDash(res.text ?? ""), calls };
      contents.push(res.candidates?.[0]?.content ?? { role: "model", parts: fcs.map((fc) => ({ functionCall: fc })) });
      const parts = [];
      for (const fc of fcs) {
        const result = await runOpsTool(inspectionId, fc.name ?? "", (fc.args ?? {}) as any);
        calls.push({ name: fc.name ?? "", args: fc.args, result });
        parts.push({ functionResponse: { id: fc.id, name: fc.name, response: { output: result } } });
      }
      contents.push({ role: "user", parts });
    }
    return { mode: "gemini" as const, model: models.assistant, answer: "Stopped after 5 tool rounds.", calls };
  } catch (e: any) {
    console.warn("[ops] gemini failed, using local router:", e?.message ?? e);
    const r = await localRouter(insp, question);
    return { mode: "local-router" as const, model: null, ...r, note: String(e?.message ?? e).slice(0, 200) };
  }
}
