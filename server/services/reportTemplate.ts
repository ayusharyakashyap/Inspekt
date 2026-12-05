/**
 * Inspection record (proof record), rendered from the event-sourced data, labelled with the engine that wrote the narrative.
 * All numbers are deterministic and only use costs entered by Ops. Each evidence file is listed with its SHA-256.
 */
import type { Inspection, Finding, Check, EventDoc } from "../types.js";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money = (cur: string, n: number) => `${cur} ${Math.round(n).toLocaleString("en-SG")}`;

export interface RecordMath {
  currency: string;
  findings: number;
  open: number;
  bySeverity: { severity: string; label: string; count: number }[];
  byCategory: { category: string; label: string; count: number; cost: number; dueBy: string | null }[];
  schedule: { ref: string; room: string; title: string; severity: string; category: string; cost: number | null; decision: string; dueBy: string | null }[];
  costTotal: number;
  uncosted: number;
  contract: null | { value: number; retentionPct: number; retention: number; openCost: number; holdback: number; releasable: number };
}

/** Deterministic, auditable math, identical whichever engine wrote the narrative. */
export function computeRecordMath(insp: Inspection, findings: Finding[], at = new Date()): RecordMath {
  const t = insp.template;
  const day = 86_400_000;
  const sla = (sev: string | null) => t.severities.find((s) => s.id === sev)?.slaDays ?? null;
  const due = (days: number | null) => (days == null ? null : new Date(at.getTime() + days * day).toISOString().slice(0, 10));
  const closing = new Set(t.resolutions.filter((r) => r.closes).map((r) => r.id));
  const isOpen = (f: Finding) => !f.decision || !closing.has(f.decision.type);
  const cost = (f: Finding) => f.cost?.amount ?? 0;

  const cats = new Map<string, { count: number; cost: number; maxSla: number | null }>();
  for (const f of findings) {
    const k = f.category ?? "UNCLASSIFIED";
    const c = cats.get(k) ?? { count: 0, cost: 0, maxSla: null };
    c.count++;
    c.cost += cost(f);
    const s = sla(f.severity);
    if (s != null && isOpen(f)) c.maxSla = Math.max(c.maxSla ?? 0, s);
    cats.set(k, c);
  }
  const costTotal = findings.reduce((a, f) => a + cost(f), 0);
  const openCost = findings.filter(isOpen).reduce((a, f) => a + cost(f), 0);
  let contract: RecordMath["contract"] = null;
  if (t.commercial && insp.contractValue) {
    const retention = Math.round((insp.contractValue * t.commercial.retentionPct) / 100);
    const holdback = Math.max(retention, Math.round(openCost * 1.5));
    contract = { value: insp.contractValue, retentionPct: t.commercial.retentionPct, retention, openCost, holdback, releasable: insp.contractValue - holdback };
  }
  return {
    currency: insp.currency,
    findings: findings.length,
    open: findings.filter(isOpen).length,
    bySeverity: t.severities.map((s) => ({ severity: s.id, label: s.label, count: findings.filter((f) => f.severity === s.id).length })),
    byCategory: [...cats].map(([k, v]) => ({ category: k, label: t.categories.find((c) => c.id === k)?.label ?? k, count: v.count, cost: v.cost, dueBy: due(v.maxSla) })),
    schedule: findings.map((f) => ({
      ref: f.ref, room: f.room, title: f.title, severity: f.severity ?? "UNASSESSED", category: f.category ?? "UNCLASSIFIED",
      cost: f.cost?.amount ?? null, decision: f.decision?.label ?? "Awaiting Ops decision", dueBy: isOpen(f) ? due(sla(f.severity)) : null,
    })),
    costTotal,
    uncosted: findings.filter((f) => !f.cost).length,
    contract,
  };
}

export interface Narrative {
  executive_summary: string;
  category_notes: { category: string; note: string }[];
  recommendation: string;
  closing_statement: string;
}

export function deterministicNarrative(insp: Inspection, findings: Finding[], m: RecordMath): Narrative {
  const v = insp.template.vocabulary;
  const top = insp.template.severities[0];
  const nTop = findings.filter((f) => f.severity === top.id).length;
  return {
    executive_summary: `${insp.parties.worker} completed a voice-led ${insp.template.name.toLowerCase()} of ${insp.property.name}. ${findings.length} ${v.findings.toLowerCase()} were recorded against the ${insp.template.name} checklist (v${insp.template.version})${nTop ? `, including ${nTop} ${top.label.toLowerCase()} item(s)` : ""}. ${m.open} remain open. Pre-existing conditions (${v.knownCondition.toLowerCase()}) were excluded.`,
    category_notes: m.byCategory.map((c) => ({ category: c.category, note: `${c.count} item(s)${c.cost ? `, ${money(m.currency, c.cost)} entered by Ops` : ""}${c.dueBy ? `, open items due by ${c.dueBy}` : ""}.` })),
    recommendation: m.contract
      ? `Release ${money(m.currency, m.contract.releasable)} of the ${money(m.currency, m.contract.value)} contract sum and withhold ${money(m.currency, m.contract.holdback)} until open items are certified resolved.`
      : `${m.open} open item(s) to be resolved by the responsible party per the schedule below.${m.uncosted ? ` ${m.uncosted} item(s) await a cost from ${v.ops}.` : ""}`,
    closing_statement: `This record is generated from the append-only Inspekt event log for ${insp.title}. Each evidence file is identified by its SHA-256 fingerprint, recorded at the moment of upload.`,
  };
}

export function renderRecordHtml(opts: {
  insp: Inspection;
  findings: Finding[];
  checks: Check[];
  events: EventDoc[];
  math: RecordMath;
  narrative: Narrative;
  mode: string;
  engineLabel: string;
  mediaBase: string;
  generatedAt: string;
}) {
  const { insp, findings, checks, events, math: m, narrative: n, mode, engineLabel, mediaBase, generatedAt } = opts;
  const t = insp.template;
  const v = t.vocabulary;
  const tone: Record<string, string> = { critical: "#EF4444", major: "#F59E0B", minor: "#0EA5E9", cosmetic: "#64748B" };
  const sevColor = (id: string | null) => tone[t.severities.find((s) => s.id === id)?.tone ?? ""] ?? "#94A3B8";
  const catLabel = (id: string | null) => t.categories.find((c) => c.id === id)?.label ?? id ?? "";
  const cur = m.currency;

  const rows = findings
    .map((f) => {
      const b = f.boundingBox;
      const box = b ? `<div class="bb" style="top:${b.ymin / 10}%;left:${b.xmin / 10}%;height:${(b.ymax - b.ymin) / 10}%;width:${(b.xmax - b.xmin) / 10}%"></div>` : "";
      const ev = f.evidence.map((e) => `<div class="hash">${e.kind} · sha256 ${esc(e.sha256)} · ${e.bytes.toLocaleString()} B · ${esc(e.uploadedAt.replace("T", " ").slice(0, 19))}Z</div>`).join("");
      return `<div class="item">
        <div class="ph">${f.photoKey ? `<img src="${mediaBase}/media/${esc(f.photoKey)}"/>${box}` : `<div class="noimg">No photo</div>`}</div>
        <div class="meta">
          <div class="ref"><b>${esc(f.ref)}</b> · ${esc(f.room)} <span class="sev" style="background:${sevColor(f.severity)}">${esc(f.severity ?? "UNASSESSED")}</span></div>
          <h3>${esc(f.title)}</h3>
          <p class="clause">${esc(f.standardCited ?? "")}</p>
          <p>${esc(f.recordNote ?? "")}</p>
          <p class="mono">${esc(catLabel(f.category))} · Decision: ${esc(f.decision?.label ?? "Awaiting Ops")}${f.cost ? ` · Cost (Ops): ${money(f.cost.currency, f.cost.amount)}` : ""} · Assessed by: ${esc(f.assessModel ?? f.assessMode ?? "Not recorded")}</p>
          ${ev}
        </div></div>`;
    })
    .join("");
  const passed = checks.filter((c) => c.status === "pass");
  const known = checks.filter((c) => c.status === "known_condition");
  const firstEv = events[0]?.created_at ?? insp.createdAt;
  const lastEv = events[events.length - 1]?.created_at ?? generatedAt;

  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(v.reportTitle)} · ${esc(insp.property.name)}</title>
<style>
@page{size:A4;margin:14mm}
*{box-sizing:border-box}body{font:13px/1.5 Inter,system-ui,sans-serif;color:#0F172A;margin:0;padding:28px;background:#fff}
h1{font-size:22px;margin:0}h2{font-size:14px;letter-spacing:.08em;text-transform:uppercase;color:#475569;border-bottom:1px solid #CBD5E1;padding-bottom:4px;margin:26px 0 10px}
h3{margin:2px 0 4px;font-size:14px}.mono{font-family:'JetBrains Mono',ui-monospace,monospace;font-size:11.5px;color:#334155}
.hdr{display:flex;justify-content:space-between;border-bottom:3px solid #0F172A;padding-bottom:12px}.tag{font:600 10px/1 'JetBrains Mono',monospace;background:#F59E0B;color:#111;padding:4px 6px;border-radius:3px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.kpi{border:1px solid #CBD5E1;border-radius:6px;padding:10px}.kpi b{display:block;font-size:18px}
table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #E2E8F0;padding:6px 4px;text-align:left;font-size:12px}th{color:#64748B;font-weight:600}
.item{display:grid;grid-template-columns:220px 1fr;gap:14px;border:1px solid #E2E8F0;border-radius:6px;padding:10px;margin-bottom:10px;page-break-inside:avoid}
.ph{position:relative;width:220px;aspect-ratio:4/3;background:#F1F5F9;overflow:hidden;border-radius:4px}.ph img{width:100%;height:100%;object-fit:cover}
.bb{position:absolute;border:2px solid #EF4444;box-shadow:0 0 0 1px #fff}.noimg{display:grid;place-items:center;height:100%;color:#94A3B8}
.sev{color:#fff;font:600 10px/1 'JetBrains Mono',monospace;padding:3px 5px;border-radius:3px;margin-left:6px}.clause{color:#B45309;font-family:'JetBrains Mono',monospace;font-size:11.5px}
.hash{font:10px/1.4 'JetBrains Mono',monospace;color:#475569;word-break:break-all}
.sig{display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px;margin-top:40px}.sig div{border-top:1px solid #0F172A;padding-top:6px;font-size:11px}
.foot{margin-top:24px;color:#64748B;font-size:10.5px}
</style></head><body>
<div class="hdr"><div><div class="tag">${esc(v.reportTitle.toUpperCase())}</div><h1 style="margin-top:8px">${esc(insp.property.name)}</h1>
<div>${esc(insp.property.address)}</div><div class="mono">${esc(v.client)}: ${esc(insp.parties.client)} · ${esc(v.ops)}: ${esc(insp.parties.ops)} · ${esc(v.worker)}: ${esc(insp.parties.worker)}</div>
<div class="mono">Standard applied: ${esc(t.name)} (template ${esc(t.id)} v${t.version})${insp.baselineInspectionId ? ` · Baseline: ${esc(insp.baselineInspectionId)}` : ""}</div></div>
<div class="mono" style="text-align:right">Generated ${esc(generatedAt.replace("T", " ").slice(0, 16))} SGT<br/>Narrative: ${esc(engineLabel)}<br/>Mode: ${esc(mode)}<br/>Events #1–#${events.length} · ${esc(firstEv.slice(0, 10))} → ${esc(lastEv.slice(0, 10))}</div></div>
<h2>Summary</h2><p>${esc(n.executive_summary)}</p>
<div class="grid">
<div class="kpi"><span class="mono">${esc(v.findings)}</span><b style="color:#EF4444">${m.findings}</b></div>
<div class="kpi"><span class="mono">Open</span><b style="color:#B45309">${m.open}</b></div>
<div class="kpi"><span class="mono">Checks passed</span><b style="color:#059669">${passed.length}</b></div>
<div class="kpi"><span class="mono">Costs entered by Ops</span><b>${money(cur, m.costTotal)}</b>${m.uncosted ? `<span class="mono">${m.uncosted} not yet costed</span>` : ""}</div></div>
${m.contract ? `<p class="mono">Contract ${money(cur, m.contract.value)} · Holdback = max(${m.contract.retentionPct}% retention ${money(cur, m.contract.retention)}, 1.5 × open Ops-entered cost ${money(cur, m.contract.openCost)}) = <b>${money(cur, m.contract.holdback)}</b> · Releasable ${money(cur, m.contract.releasable)}</p>` : ""}
<h2>Recommendation</h2><p>${esc(n.recommendation)}</p>
<h2>Schedule by category</h2><table><tr><th>Category</th><th>Items</th><th>Ops cost</th><th>Open items due by</th><th>Notes</th></tr>
${m.byCategory.map((c) => `<tr><td>${esc(c.label)}</td><td>${c.count}</td><td>${c.cost ? money(cur, c.cost) : "Not set"}</td><td class="mono">${c.dueBy ?? "Not set"}</td><td>${esc(n.category_notes.find((x) => x.category === c.category)?.note ?? "")}</td></tr>`).join("") || `<tr><td colspan="5">Nothing recorded.</td></tr>`}
</table>
<h2>${esc(v.findings)} register (${findings.length}) · with evidence fingerprints</h2>${rows || "<p>Nothing recorded.</p>"}
<h2>Passing checks (${passed.length}) & pre-existing conditions acknowledged (${known.length})</h2>
<table><tr><th>Room</th><th>Item</th><th>Status</th></tr>${[...passed, ...known].map((c) => `<tr><td>${esc(c.room)}</td><td>${esc(c.item)}</td><td class="mono">${c.status === "pass" ? "PASS" + (c.checklistCode ? ` · ${esc(c.checklistCode)}` : "") : `KNOWN · ${esc(c.knownConditionId)}`}</td></tr>`).join("")}</table>
<p>${esc(n.closing_statement)}</p>
<div class="sig"><div>${esc(v.worker)}<br/>${esc(insp.parties.worker)}</div><div>${esc(v.ops)}<br/>${esc(insp.parties.ops)}</div><div>${esc(v.client)}<br/>${esc(insp.parties.client)}</div></div>
<div class="foot">Generated by Inspekt from an append-only event log. AI-assessed fields (title, severity, category, standard cited, record note) are labelled with the model that produced them; decisions and costs are entered by people. This document is not legal advice.</div>
</body></html>`;
}
