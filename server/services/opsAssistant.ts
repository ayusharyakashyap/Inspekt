/**
 * "Ask the Site Anything" — gemini-4-neon with typed Firestore query tools.
 * The model never sees raw DB access: only these four typed tools. Without a key, a deterministic
 * router answers the same questions with the same tools (labelled "local-router").
 */
import { Type, type FunctionDeclaration, type Content } from "@google/genai";
import { ctx, withTimeout } from "../ctx.js";
import { config } from "../config.js";
import type { Snag } from "../types.js";
import { mustUnit } from "./snagEngine.js";

const decl: FunctionDeclaration[] = [
  {
    name: "query_snags",
    description: "List snags with optional filters. Returns ref, room, title, severity, trade, SGD, decision.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        room: { type: Type.STRING, nullable: true },
        severity: { type: Type.STRING, enum: ["CRITICAL", "MAJOR", "MINOR", "COSMETIC"], nullable: true },
        text: { type: Type.STRING, nullable: true, description: "substring match on title/transcript" },
      },
    },
  },
  {
    name: "filter_by_trade_or_status",
    description: "Filter snags by trade and/or decision status.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        trade: { type: Type.STRING, enum: ["WET_WORKS_TILING", "CARPENTRY", "PLUMBING_SANITARY", "ELECTRICAL", "PAINTING_GLAZING"], nullable: true },
        status: { type: Type.STRING, enum: ["undecided", "FIX_ON_SITE", "ACCEPT_DLP", "REQUEST_CLOSEUP", "any"], nullable: true },
      },
    },
  },
  {
    name: "calculate_retention_exposure",
    description: "Total SGD rework exposure, split by trade and decision, plus the 5% retention holdback on the contract.",
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: "get_audit_timeline",
    description: "Recent immutable audit events (room entries, checks, snags, decisions), newest last.",
    parameters: { type: Type.OBJECT, properties: { limit: { type: Type.INTEGER, nullable: true }, snag_ref: { type: Type.STRING, nullable: true } } },
  },
];

const brief = (s: Snag) => ({
  ref: s.ref, room: s.room, title: s.title, severity: s.severity, trade: s.trade,
  sgd: s.estimated_rectification_sgd, decision: s.decision?.type ?? "undecided", status: s.status,
});

export async function runOpsTool(unitId: string, name: string, args: Record<string, any>) {
  const snags = await ctx.data.listSnags(unitId);
  switch (name) {
    case "query_snags":
      return snags
        .filter((s) => !args.room || s.room.toLowerCase().includes(String(args.room).toLowerCase()))
        .filter((s) => !args.severity || s.severity === args.severity)
        .filter((s) => !args.text || `${s.title} ${s.transcript}`.toLowerCase().includes(String(args.text).toLowerCase()))
        .map(brief);
    case "filter_by_trade_or_status":
      return snags
        .filter((s) => !args.trade || s.trade === args.trade)
        .filter((s) => !args.status || args.status === "any" || (args.status === "undecided" ? !s.decision : s.decision?.type === args.status))
        .map(brief);
    case "calculate_retention_exposure": {
      const unit = await mustUnit(unitId);
      const byTrade: Record<string, number> = {};
      const byDecision: Record<string, number> = {};
      let total = 0;
      for (const s of snags) {
        const v = s.estimated_rectification_sgd ?? 0;
        total += v;
        byTrade[s.trade ?? "UNCLASSIFIED"] = (byTrade[s.trade ?? "UNCLASSIFIED"] ?? 0) + v;
        const d = s.decision?.type ?? "undecided";
        byDecision[d] = (byDecision[d] ?? 0) + v;
      }
      const retention = Math.round(unit.contractSgd * 0.05);
      return { contract_sgd: unit.contractSgd, total_rework_exposure_sgd: total, by_trade: byTrade, by_decision: byDecision, retention_5pct_sgd: retention, unassessed_snags: snags.filter((s) => s.estimated_rectification_sgd == null).length };
    }
    case "get_audit_timeline": {
      const events = await ctx.data.listEvents(unitId, Math.min(Number(args.limit ?? 25), 100));
      const ref = args.snag_ref ? String(args.snag_ref) : null;
      const snagId = ref ? snags.find((s) => s.ref === ref)?.id : null;
      return events
        .filter((e) => !snagId || (e.payload as any)?.snagId === snagId)
        .map((e) => ({ seq: e.seq, at: e.created_at, type: e.event_type, actor: e.actor, room: e.room, status: e.status, payload: e.payload }));
    }
    default:
      return { error: `unknown tool ${name}` };
  }
}

/* -------------------------- deterministic router --------------------------- */

const TRADE_WORDS: [RegExp, string][] = [
  [/carpent|cabinet|wardrobe|laminate|hinge/i, "CARPENTRY"],
  [/wet|tile|tiling|quartz|backsplash/i, "WET_WORKS_TILING"],
  [/plumb|sanitary|shower|leak/i, "PLUMBING_SANITARY"],
  [/electric|socket|power/i, "ELECTRICAL"],
  [/paint|glaz/i, "PAINTING_GLAZING"],
];

async function localRouter(unitId: string, q: string) {
  const calls: { name: string; args: any; result: any }[] = [];
  const call = async (name: string, args: any) => {
    const result = await runOpsTool(unitId, name, args);
    calls.push({ name, args, result });
    return result as any;
  };
  const fmt = (list: any[]) => (list.length ? list.map((s) => `${s.ref} · ${s.room} · ${s.title}${s.sgd != null ? ` · S$${s.sgd}` : ""} · ${s.decision}`).join("\n") : "None.");
  if (/exposure|total|sgd|\$|cost|retention|holdback|money/i.test(q)) {
    const r = await call("calculate_retention_exposure", {});
    return { answer: `Total rework exposure: S$${r.total_rework_exposure_sgd.toLocaleString()} across ${Object.keys(r.by_trade).length} trade(s). 5% retention on the S$${r.contract_sgd.toLocaleString()} contract = S$${r.retention_5pct_sgd.toLocaleString()}.${r.unassessed_snags ? ` ${r.unassessed_snags} snag(s) still being assessed.` : ""}`, calls };
  }
  if (/timeline|audit|history|log|happened/i.test(q)) {
    const r = await call("get_audit_timeline", { limit: 12 });
    return { answer: r.map((e: any) => `#${e.seq} ${e.type}${e.room ? ` · ${e.room}` : ""}`).join("\n") || "No events yet.", calls };
  }
  const trade = TRADE_WORDS.find(([re]) => re.test(q))?.[1];
  const status = /undecided|pending|open|waiting|not decided/i.test(q) ? "undecided" : /dlp/i.test(q) ? "ACCEPT_DLP" : /fix/i.test(q) ? "FIX_ON_SITE" : undefined;
  const severity = /critical/i.test(q) ? "CRITICAL" : /major/i.test(q) ? "MAJOR" : /minor/i.test(q) ? "MINOR" : undefined;
  let r: any[];
  if (trade || status) {
    r = await call("filter_by_trade_or_status", { trade, status });
    if (severity) r = r.filter((s) => s.severity === severity);
  } else r = await call("query_snags", { severity });
  return { answer: fmt(r), calls };
}

/* ------------------------------ gemini loop ------------------------------- */

export async function askSite(unitId: string, question: string) {
  const unit = await mustUnit(unitId);
  if (!ctx.ai) return { mode: "local-router" as const, model: null, ...(await localRouter(unitId, question)) };
  const calls: { name: string; args: any; result: any }[] = [];
  const contents: Content[] = [{ role: "user", parts: [{ text: question }] }];
  try {
    for (let i = 0; i < 5; i++) {
      const res = await withTimeout(
        ctx.ai.models.generateContent({
          model: config.opsModel,
          contents,
          config: {
            temperature: 0.1,
            tools: [{ functionDeclarations: decl }],
            systemInstruction: `You are the site assistant for ${unit.parties.mainCon} at ${unit.name}. Answer the supervisor in 1–4 crisp lines using ONLY data from the tools. Use snag refs (SN-001) and S$ amounts. Today is ${new Date().toDateString()}.`,
          },
        }),
        20_000,
        "ops assistant",
      );
      const fcs = res.functionCalls ?? [];
      if (!fcs.length) return { mode: "gemini-4-neon" as const, model: config.opsModel, answer: res.text ?? "", calls };
      contents.push(res.candidates?.[0]?.content ?? { role: "model", parts: fcs.map((fc) => ({ functionCall: fc })) });
      const parts = [];
      for (const fc of fcs) {
        const result = await runOpsTool(unitId, fc.name ?? "", (fc.args ?? {}) as any);
        calls.push({ name: fc.name ?? "", args: fc.args, result });
        parts.push({ functionResponse: { id: fc.id, name: fc.name, response: { output: result } } });
      }
      contents.push({ role: "user", parts });
    }
    return { mode: "gemini-4-neon" as const, model: config.opsModel, answer: "Stopped after 5 tool rounds.", calls };
  } catch (e: any) {
    console.warn("[ops] gemini failed, using local router:", e?.message ?? e);
    const r = await localRouter(unitId, question);
    return { mode: "local-router" as const, model: null, ...r, note: String(e?.message ?? e).slice(0, 200) };
  }
}
