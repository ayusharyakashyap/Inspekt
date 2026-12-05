/**
 * Inspection record (proof record), rendered from the event-sourced data, labelled with the engine that wrote the narrative.
 * All numbers are deterministic and only use costs entered by Ops. Each evidence file is listed with its SHA-256.
 */
import type { Inspection, Finding, Check, EventDoc, Concern, Comment } from "../types.js";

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
  /** Counts per baseline verdict, when the inspection has a baseline. */
  baseline: null | { new: number; pre_existing: number; worsened: number; no_baseline: number; not_compared: number };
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
    baseline: insp.baselineInspectionId
      ? {
          new: findings.filter((f) => f.baseline?.verdict === "new").length,
          pre_existing: findings.filter((f) => f.baseline?.verdict === "pre_existing").length,
          worsened: findings.filter((f) => f.baseline?.verdict === "worsened").length,
          no_baseline: findings.filter((f) => f.baseline?.verdict === "no_baseline").length,
          not_compared: findings.filter((f) => !f.baseline).length,
        }
      : null,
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
    closing_statement: `${m.baseline ? `Compared with the baseline inspection: ${m.baseline.new} new, ${m.baseline.worsened} worsened, ${m.baseline.pre_existing} pre-existing, ${m.baseline.no_baseline} without a baseline record. ` : ""}This record is generated from the append-only Inspekt event log for ${insp.title}. Each evidence file is identified by its SHA-256 fingerprint, recorded at the moment of upload.`,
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
  concerns?: Concern[];
  comments?: Comment[];
}) {
  const { insp, findings, checks, events, math: m, narrative: n, mode, engineLabel, mediaBase, generatedAt } = opts;
  const concerns = opts.concerns ?? [];
  const comments = opts.comments ?? [];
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
      const bl = f.baseline;
      const verdictLabel: Record<string, string> = { new: "NEW SINCE BASELINE", pre_existing: "PRE-EXISTING", worsened: "WORSENED", no_baseline: "NO BASELINE RECORD" };
      const basisLabel: Record<string, string> = { photo: "baseline photo", checklist_pass: "passing check (no photo)", text_note: "text note (no photo)", none: "nothing recorded" };
      const blHtml = bl
        ? `<div class="bl ${bl.verdict === "no_baseline" ? "warn" : ""}">
            ${bl.baselinePhotoKey ? `<img src="${mediaBase}/media/${esc(bl.baselinePhotoKey)}"/>` : ""}
            <div><b>${verdictLabel[bl.verdict]}</b> vs ${esc(bl.baselineInspectionTitle)} (${esc(bl.baselineAt.slice(0, 10))}) · basis: ${basisLabel[bl.basis]}${bl.baselineRef ? ` ${esc(bl.baselineRef)}` : ""} · confidence ${bl.confidence} · ${esc(bl.model ?? bl.mode)}<br/>${esc(bl.explanation)}
            ${bl.indicativeSigns ? `<br/><i>Indicative only: ${esc(bl.indicativeSigns)}</i>` : ""}
            ${bl.verdict === "no_baseline" ? "<br/><b>No baseline record: the decision on this item is a judgment call.</b>" : ""}
            ${bl.baselinePhotoSha256 ? `<div class="hash">baseline photo sha256 ${esc(bl.baselinePhotoSha256)}</div>` : ""}</div></div>`
        : "";
      const ev = f.evidence.map((e) => `<div class="hash">${e.kind} · sha256 ${esc(e.sha256)} · ${e.bytes.toLocaleString()} B · ${esc(e.uploadedAt.replace("T", " ").slice(0, 19))}Z</div>`).join("");
      return `<div class="item">
        <div class="ph">${f.photoKey ? `<img src="${mediaBase}/media/${esc(f.photoKey)}"/>${box}` : `<div class="noimg">No photo</div>`}</div>
        <div class="meta">
          <div class="ref"><b>${esc(f.ref)}</b> · ${esc(f.room)} <span class="sev" style="background:${sevColor(f.severity)}">${esc(f.severity ?? "UNASSESSED")}</span></div>
          <h3>${esc(f.title)}</h3>
          <p class="clause">${esc(f.standardCited ?? "")}</p>
          <p>${esc(f.recordNote ?? "")}</p>
          <p class="mono">${esc(catLabel(f.category))} · Decision: ${esc(f.decision?.label ?? "Awaiting Ops")}${f.cost ? ` · Cost (Ops): ${money(f.cost.currency, f.cost.amount)}` : ""} · Assessed by: ${esc(f.assessModel ?? f.assessMode ?? "Not recorded")}</p>
          ${blHtml}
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
.bl{display:flex;gap:8px;margin:6px 0;padding:6px;border:1px solid #BAE6FD;background:#F0F9FF;border-radius:4px;font-size:11.5px}.bl.warn{border-color:#FCD34D;background:#FFFBEB}.bl img{width:90px;height:68px;object-fit:cover;border-radius:3px}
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
${m.baseline ? `<p class="mono">Compared against baseline ${esc(insp.baselineInspectionId ?? "")}: ${m.baseline.new} new · ${m.baseline.worsened} worsened · ${m.baseline.pre_existing} pre-existing · <b>${m.baseline.no_baseline} with no baseline record</b>${m.baseline.not_compared ? ` · ${m.baseline.not_compared} not compared (no photo)` : ""}. Known conditions matched by voice are listed separately below.</p>` : ""}
${m.contract ? `<p class="mono">Contract ${money(cur, m.contract.value)} · Holdback = max(${m.contract.retentionPct}% retention ${money(cur, m.contract.retention)}, 1.5 × open Ops-entered cost ${money(cur, m.contract.openCost)}) = <b>${money(cur, m.contract.holdback)}</b> · Releasable ${money(cur, m.contract.releasable)}</p>` : ""}
<h2>Recommendation</h2><p>${esc(n.recommendation)}</p>
<h2>Schedule by category</h2><table><tr><th>Category</th><th>Items</th><th>Ops cost</th><th>Open items due by</th><th>Notes</th></tr>
${m.byCategory.map((c) => `<tr><td>${esc(c.label)}</td><td>${c.count}</td><td>${c.cost ? money(cur, c.cost) : "Not set"}</td><td class="mono">${c.dueBy ?? "Not set"}</td><td>${esc(n.category_notes.find((x) => x.category === c.category)?.note ?? "")}</td></tr>`).join("") || `<tr><td colspan="5">Nothing recorded.</td></tr>`}
</table>
<h2>${esc(v.findings)} register (${findings.length}) · with evidence fingerprints</h2>${rows || "<p>Nothing recorded.</p>"}
<h2>Passing checks (${passed.length}) & pre-existing conditions acknowledged (${known.length})</h2>
<table><tr><th>Room</th><th>Item</th><th>Status</th></tr>${[...passed, ...known].map((c) => `<tr><td>${esc(c.room)}</td><td>${esc(c.item)}</td><td class="mono">${c.status === "pass" ? "PASS" + (c.checklistCode ? ` · ${esc(c.checklistCode)}` : "") : `KNOWN · ${esc(c.knownConditionId)}`}</td></tr>`).join("")}</table>
${concerns.length ? `<h2>${esc(v.client)} concerns (${concerns.length})</h2>
<table><tr><th>Ref</th><th>Raised</th><th>Concern</th><th>Outcome</th><th>Thread</th></tr>${concerns.map((c) => {
  const th = comments.filter((x) => x.threadId === c.id);
  const photo = c.evidence.find((e) => e.kind === "photo");
  return `<tr><td class="mono">${esc(c.ref)}</td><td>${esc(c.raisedBy.name)}<br/><span class="mono">${esc(c.createdAt.slice(0, 16).replace("T", " "))}</span></td><td>${c.room ? `<b>${esc(c.room)}</b> · ` : ""}${esc(c.text)}${photo ? `<br/><span class="mono">photo sha256 ${esc(photo.sha256)}</span>` : ""}</td><td class="mono">${esc(c.status.toUpperCase())}${c.linkedFindingRef ? ` → ${esc(c.linkedFindingRef)}` : ""}</td><td>${th.map((x) => `<div><b>${esc(x.author.name)}</b>${x.aiDrafted ? " <i>(AI-drafted, sent by Ops)</i>" : ""}: ${esc(x.text)}</div>`).join("") || "None"}</td></tr>`;
}).join("")}</table>` : ""}
${(() => {
  const disputes = findings.map((f) => ({ f, th: comments.filter((x) => x.threadId === f.id) })).filter((x) => x.th.length);
  return disputes.length ? `<h2>Comments on ${esc(v.findings.toLowerCase())}</h2>${disputes.map(({ f, th }) => `<p><b class="mono">${esc(f.ref)}</b> ${esc(f.title)}</p>${th.map((x) => `<div style="margin-left:16px"><b>${esc(x.author.name)}</b> (${esc(x.author.role)}): ${esc(x.text)}</div>`).join("")}`).join("")}` : "";
})()}
<p>${esc(n.closing_statement)}</p>
<h2>Sign-off</h2>
<div class="sig">${(["worker", "ops", "client"] as const).map((party) => {
  const label = { worker: v.worker, ops: v.ops, client: v.client }[party];
  const so = (insp.signoffs ?? []).find((x) => x.party === party);
  if (!so) return `<div><b>${esc(label)}</b><br/>${esc(insp.parties[party])}<br/><span class="mono">${party === "ops" ? "Not countersigned" : "NOT SIGNED"}</span></div>`;
  const added = findings.length - so.snapshot.findings;
  return `<div><b>${esc(label)}</b> · ${esc(so.name)}<br/><span class="mono">Signed ${esc(so.at.slice(0, 16).replace("T", " "))} UTC · via ${esc(so.via.replace("_", " "))}</span><br/><i>“${esc(so.statement)}”</i>${so.note ? `<br/>Note: ${esc(so.note)}` : ""}<br/><span class="mono">At signing: ${so.snapshot.findings} ${esc(v.findings.toLowerCase())}, ${so.snapshot.open} open${so.snapshot.openRefs.length ? ` (${esc(so.snapshot.openRefs.join(", "))})` : ""}${so.snapshot.openConcerns ? `, ${so.snapshot.openConcerns} open concern(s)` : ""}</span>${added > 0 ? `<br/><b style="color:#B45309">${added} ${esc(v.findings.toLowerCase())} added after this signature</b>` : ""}</div>`;
}).join("")}</div>
<div class="foot">Generated by Inspekt from an append-only event log. AI-assessed fields (title, severity, category, standard cited, record note, baseline comparison) are labelled with the model that produced them; baseline comparisons state what the earlier record shows and never assign liability; decisions and costs are entered by people. This document is not legal advice.</div>
</body></html>`;
}
