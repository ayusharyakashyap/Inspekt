import type { Unit, Snag, Check, Severity } from "../types.js";

export const SLA_DAYS: Record<Severity, number> = { CRITICAL: 1, MAJOR: 3, MINOR: 7, COSMETIC: 14 };

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const sgd = (n: number) => `S$${Math.round(n).toLocaleString("en-SG")}`;

export interface PackMath {
  contractSgd: number;
  retention5pct: number;
  totalExposure: number;
  dlpExposure: number;
  fixOnSiteExposure: number;
  undecidedExposure: number;
  recommendedHoldback: number;
  releasableNow: number;
  byTrade: { trade: string; count: number; sgd: number; slaDue: string }[];
  schedule: { ref: string; room: string; title: string; severity: string; trade: string; sgd: number; decision: string; due: string }[];
}

/** Deterministic, auditable money math — identical whichever engine wrote the narrative. */
export function computePackMath(unit: Unit, snags: Snag[], at = new Date()): PackMath {
  const day = 86_400_000;
  const due = (s: Snag) => new Date(at.getTime() + SLA_DAYS[s.severity ?? "MINOR"] * day).toISOString().slice(0, 10);
  const v = (s: Snag) => s.estimated_rectification_sgd ?? 0;
  const totalExposure = snags.reduce((a, s) => a + v(s), 0);
  const dlpExposure = snags.filter((s) => s.decision?.type === "ACCEPT_DLP").reduce((a, s) => a + v(s), 0);
  const fixOnSiteExposure = snags.filter((s) => s.decision?.type === "FIX_ON_SITE").reduce((a, s) => a + v(s), 0);
  const undecidedExposure = snags.filter((s) => !s.decision || s.decision.type === "REQUEST_CLOSEUP").reduce((a, s) => a + v(s), 0);
  const retention5pct = Math.round(unit.contractSgd * 0.05);
  // Hold back the larger of 5% retention or 1.5× the open (non fixed-on-site) rework exposure.
  const recommendedHoldback = Math.max(retention5pct, Math.round((dlpExposure + undecidedExposure) * 1.5));
  const trades = new Map<string, { count: number; sgd: number; maxSla: number }>();
  for (const s of snags) {
    const t = s.trade ?? "UNCLASSIFIED";
    const cur = trades.get(t) ?? { count: 0, sgd: 0, maxSla: 0 };
    cur.count++;
    cur.sgd += v(s);
    cur.maxSla = Math.max(cur.maxSla, SLA_DAYS[s.severity ?? "MINOR"]);
    trades.set(t, cur);
  }
  return {
    contractSgd: unit.contractSgd,
    retention5pct,
    totalExposure,
    dlpExposure,
    fixOnSiteExposure,
    undecidedExposure,
    recommendedHoldback,
    releasableNow: unit.contractSgd - recommendedHoldback,
    byTrade: [...trades].map(([trade, x]) => ({ trade, count: x.count, sgd: x.sgd, slaDue: new Date(at.getTime() + x.maxSla * day).toISOString().slice(0, 10) })),
    schedule: snags.map((s) => ({ ref: s.ref, room: s.room, title: s.title, severity: s.severity ?? "UNASSESSED", trade: s.trade ?? "UNCLASSIFIED", sgd: v(s), decision: s.decision?.label ?? "Awaiting Ops decision", due: due(s) })),
  };
}

export interface Narrative {
  executive_summary: string;
  trade_notes: { trade: string; note: string }[];
  payment_recommendation: string;
  closing_statement: string;
}

export function deterministicNarrative(unit: Unit, snags: Snag[], m: PackMath): Narrative {
  const crit = snags.filter((s) => s.severity === "CRITICAL").length;
  return {
    executive_summary: `${unit.parties.inspector} completed a voice-led handover walkthrough of ${unit.name}. ${snags.length} defect(s) were recorded against the renovation quotation and BCA CONQUAS tolerances${crit ? `, including ${crit} critical item(s)` : ""}, with total rectification exposure of ${sgd(m.totalExposure)}. Pre-existing waivers were excluded.`,
    trade_notes: m.byTrade.map((t) => ({ trade: t.trade, note: `${t.count} item(s), ${sgd(t.sgd)} exposure, all rectification due by ${t.slaDue}.` })),
    payment_recommendation: `Release ${sgd(m.releasableNow)} of the ${sgd(m.contractSgd)} contract sum now and withhold ${sgd(m.recommendedHoldback)} until all DLP items are certified rectified by the owners' representative.`,
    closing_statement: `This report is generated from the immutable SnagLoop audit trail for ${unit.name} and may be relied upon by ${unit.parties.homeowners} in correspondence with ${unit.parties.mainCon}.`,
  };
}

export function renderReportHtml(opts: {
  unit: Unit;
  snags: Snag[];
  checks: Check[];
  math: PackMath;
  narrative: Narrative;
  mode: string;
  engineLabel: string;
  mediaBase: string;
  generatedAt: string;
}) {
  const { unit, snags, checks, math: m, narrative: n, mode, engineLabel, mediaBase, generatedAt } = opts;
  const sevColor: Record<string, string> = { CRITICAL: "#EF4444", MAJOR: "#F59E0B", MINOR: "#0EA5E9", COSMETIC: "#64748B" };
  const snagRows = snags
    .map((s) => {
      const b = s.bounding_box;
      const box = b ? `<div class="bb" style="top:${b.ymin / 10}%;left:${b.xmin / 10}%;height:${(b.ymax - b.ymin) / 10}%;width:${(b.xmax - b.xmin) / 10}%"></div>` : "";
      return `<div class="snag">
        <div class="ph">${s.photoKey ? `<img src="${mediaBase}/media/${esc(s.photoKey)}"/>${box}` : `<div class="noimg">No photo</div>`}</div>
        <div class="meta">
          <div class="ref"><b>${esc(s.ref)}</b> · ${esc(s.room)} <span class="sev" style="background:${sevColor[s.severity ?? ""] ?? "#94A3B8"}">${esc(s.severity ?? "UNASSESSED")}</span></div>
          <h3>${esc(s.title)}</h3>
          <p class="clause">${esc(s.spec_clause_cited ?? "")}</p>
          <p>${esc(s.dlp_claim_sentence ?? "")}</p>
          <p class="mono">Exposure ${sgd(s.estimated_rectification_sgd ?? 0)} · ${esc(s.trade ?? "")} · Decision: ${esc(s.decision?.label ?? "Awaiting Ops")}</p>
        </div></div>`;
    })
    .join("");
  const passed = checks.filter((c) => c.status === "pass");
  const waived = checks.filter((c) => c.status === "acknowledged_waiver");
  return `<!doctype html><html><head><meta charset="utf-8"><title>DLP & Payment Release Report — ${esc(unit.name)}</title>
<style>
@page{size:A4;margin:14mm}
*{box-sizing:border-box}body{font:13px/1.5 Inter,system-ui,sans-serif;color:#0F172A;margin:0;padding:28px;background:#fff}
h1{font-size:22px;margin:0}h2{font-size:14px;letter-spacing:.08em;text-transform:uppercase;color:#475569;border-bottom:1px solid #CBD5E1;padding-bottom:4px;margin:26px 0 10px}
h3{margin:2px 0 4px;font-size:14px}.mono{font-family:'JetBrains Mono',ui-monospace,monospace;font-size:11.5px;color:#334155}
.hdr{display:flex;justify-content:space-between;border-bottom:3px solid #0F172A;padding-bottom:12px}.tag{font:600 10px/1 'JetBrains Mono',monospace;background:#F59E0B;color:#111;padding:4px 6px;border-radius:3px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.kpi{border:1px solid #CBD5E1;border-radius:6px;padding:10px}.kpi b{display:block;font-size:18px}
table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #E2E8F0;padding:6px 4px;text-align:left;font-size:12px}th{color:#64748B;font-weight:600}
.snag{display:grid;grid-template-columns:220px 1fr;gap:14px;border:1px solid #E2E8F0;border-radius:6px;padding:10px;margin-bottom:10px;page-break-inside:avoid}
.ph{position:relative;width:220px;aspect-ratio:4/3;background:#F1F5F9;overflow:hidden;border-radius:4px}.ph img{width:100%;height:100%;object-fit:cover}
.bb{position:absolute;border:2px solid #EF4444;box-shadow:0 0 0 1px #fff}.noimg{display:grid;place-items:center;height:100%;color:#94A3B8}
.sev{color:#fff;font:600 10px/1 'JetBrains Mono',monospace;padding:3px 5px;border-radius:3px;margin-left:6px}.clause{color:#B45309;font-family:'JetBrains Mono',monospace;font-size:11.5px}
.sig{display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px;margin-top:40px}.sig div{border-top:1px solid #0F172A;padding-top:6px;font-size:11px}
.foot{margin-top:24px;color:#64748B;font-size:10.5px}
</style></head><body>
<div class="hdr"><div><div class="tag">OFFICIAL · DEFECT LIABILITY & PAYMENT RELEASE</div><h1 style="margin-top:8px">${esc(unit.name)}</h1>
<div>${esc(unit.address)}</div><div class="mono">Owners: ${esc(unit.parties.homeowners)} · Main-Con: ${esc(unit.parties.mainCon)} · Inspector: ${esc(unit.parties.inspector)}</div></div>
<div class="mono" style="text-align:right">Generated ${esc(generatedAt.replace("T", " ").slice(0, 16))} SGT<br/>Engine: ${esc(engineLabel)}<br/>Mode: ${esc(mode)}</div></div>
<h2>Executive summary</h2><p>${esc(n.executive_summary)}</p>
<div class="grid">
<div class="kpi"><span class="mono">Contract sum</span><b>${sgd(m.contractSgd)}</b></div>
<div class="kpi"><span class="mono">Rework exposure</span><b style="color:#EF4444">${sgd(m.totalExposure)}</b></div>
<div class="kpi"><span class="mono">Recommended holdback</span><b style="color:#B45309">${sgd(m.recommendedHoldback)}</b></div>
<div class="kpi"><span class="mono">Releasable now</span><b style="color:#059669">${sgd(m.releasableNow)}</b></div></div>
<p class="mono">Holdback = max(5% retention ${sgd(m.retention5pct)}, 1.5 × open exposure ${sgd(m.dlpExposure + m.undecidedExposure)}). Fixed-on-site exposure ${sgd(m.fixOnSiteExposure)} excluded once rectified.</p>
<h2>Payment recommendation</h2><p>${esc(n.payment_recommendation)}</p>
<h2>Trade SLA schedule</h2><table><tr><th>Trade</th><th>Items</th><th>Exposure</th><th>Rectify by</th><th>Notes</th></tr>
${m.byTrade.map((t) => `<tr><td class="mono">${esc(t.trade)}</td><td>${t.count}</td><td>${sgd(t.sgd)}</td><td class="mono">${t.slaDue}</td><td>${esc(n.trade_notes.find((x) => x.trade === t.trade)?.note ?? "")}</td></tr>`).join("") || `<tr><td colspan="5">No defects recorded.</td></tr>`}
</table>
<h2>Defect register (${snags.length})</h2>${snagRows || "<p>No defects recorded.</p>"}
<h2>Verified passing items (${passed.length}) & waivers acknowledged (${waived.length})</h2>
<table><tr><th>Room</th><th>Item</th><th>Status</th></tr>${[...passed, ...waived].map((c) => `<tr><td>${esc(c.room)}</td><td>${esc(c.item)}</td><td class="mono">${c.status === "pass" ? "PASS" + (c.specCode ? ` · ${esc(c.specCode)}` : "") : `WAIVED · ${esc(c.waiverId)}`}</td></tr>`).join("")}</table>
<p>${esc(n.closing_statement)}</p>
<div class="sig"><div>Owners' Representative<br/>${esc(unit.parties.inspector)}</div><div>Main Contractor<br/>${esc(unit.parties.mainCon)}</div><div>Homeowners<br/>${esc(unit.parties.homeowners)}</div></div>
<div class="foot">Generated by SnagLoop from an event-sourced audit trail. Tolerances reference the renovation quotation and BCA CONQUAS 9th Ed. clauses as recorded in the unit spec manifest. This document is not legal advice.</div>
</body></html>`;
}
