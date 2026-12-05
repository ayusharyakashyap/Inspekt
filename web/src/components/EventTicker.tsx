import type { EventDoc } from "../lib/types";
import { hhmmss } from "../lib/api";
import { cx } from "./ui";

const TONE: Record<string, string> = {
  finding_opened: "text-red-600",
  finding_assessed: "text-sky-700",
  ops_decision: "text-emerald-700",
  cost_set: "text-emerald-700",
  baseline_compared: "text-sky-700",
  known_condition_acknowledged: "text-slate-500",
  check_passed: "text-emerald-600",
  room_entered: "text-amber-700",
  evidence_uploaded: "text-violet-700",
  record_generated: "text-emerald-700",
  inspection_signed: "text-emerald-700",
  inspection_completed: "text-emerald-700",
  concern_raised: "text-sky-700",
  concern_triaged: "text-violet-700",
  concern_converted: "text-red-600",
  concern_responded: "text-emerald-700",
  concern_resolved: "text-emerald-700",
  comment_added: "text-slate-600",
  evidence_linked: "text-violet-700",
};

function summary(e: EventDoc) {
  const p = e.payload ?? {};
  switch (e.event_type) {
    case "room_entered": return `→ ${e.room}`;
    case "check_passed": return p.item;
    case "known_condition_acknowledged": return `${p.knownConditionId} (${p.source}) · ${p.description}`;
    case "finding_opened": return `${p.ref} · ${p.description}`;
    case "evidence_uploaded": return `${p.ref ?? ""} · ${(p.evidence ?? []).map((x: any) => `${x.kind} sha256:${String(x.sha256).slice(0, 10)}…`).join(" + ")}`;
    case "finding_assessed": return `${p.ref ?? ""} · ${p.severity} · ${p.category} · ${p.mode}`;
    case "ops_decision": return `${p.ref} · ${p.decision}${p.steeredVia ? ` · earbuds:${p.steeredVia}` : ""}`;
    case "baseline_compared": return `${p.ref} · ${p.verdict} · basis ${p.basis}${p.baselineRef ? ` ${p.baselineRef}` : ""} · ${p.confidence}`;
    case "cost_set": return `${p.ref} · ${p.amount == null ? "cleared" : `${p.currency} ${p.amount}`}`;
    case "decision_duplicate_ignored": return `idempotent · standing ${p.standing}`;
    case "inspection_signed": return `${p.party} · ${p.open} open at signing${p.openRefs?.length ? ` (${p.openRefs.join(", ")})` : ""}${p.note ? ` · “${p.note}”` : ""}`;
    case "inspection_completed": return (p.signedBy ?? []).join(" · ");
    case "concern_raised": return `${p.ref} · “${String(p.text).slice(0, 60)}”${p.evidence?.length ? ` · photo sha256:${String(p.evidence[0].sha256).slice(0, 10)}…` : ""}`;
    case "concern_triaged": return `${p.ref} · ${p.kind}${p.relatedRef ? ` → ${p.relatedRef}` : ""} · ${p.confidence} · ${p.mode}`;
    case "concern_responded": case "concern_resolved": return `${p.ref}${p.aiDrafted ? " · AI-drafted reply" : ""}`;
    case "concern_converted": return `${p.ref} → ${p.findingRef}`;
    case "evidence_linked": return `${p.ref} ← ${p.fromConcern} · ${(p.evidence ?? []).map((x: any) => `sha256:${String(x.sha256).slice(0, 10)}…`).join(" + ")}`;
    case "comment_added": return `${p.ref} · ${p.role}${p.aiDrafted ? " (AI draft)" : ""} · “${String(p.text).slice(0, 50)}”`;
    case "ops_query": return `“${p.question}” · ${p.mode}`;
    default: return Object.values(p).filter((v) => typeof v === "string").slice(0, 2).join(" · ");
  }
}

export function EventTicker({ events, dark, max = 40 }: { events: EventDoc[]; dark?: boolean; max?: number }) {
  const list = [...events].slice(-max).reverse();
  return (
    <ol className={cx("divide-y font-mono text-[11px]", dark ? "divide-white/5" : "divide-slate-100")}>
      {list.map((e) => (
        <li key={e.id} className="ticker-row grid grid-cols-[auto_auto_1fr_auto] items-baseline gap-2 px-3 py-1.5">
          <span className={dark ? "text-slate-500" : "text-slate-400"}>#{e.seq}</span>
          <span className={cx("font-semibold", dark ? "text-amber-300" : TONE[e.event_type] ?? "text-slate-700")}>{e.event_type}</span>
          <span className={cx("truncate", dark ? "text-slate-300" : "text-slate-600")}>{summary(e)}</span>
          <span className={cx("tabular-nums", e.status === "needs_review" ? "text-red-500" : dark ? "text-slate-500" : "text-slate-400")}>
            {e.latency_ms != null ? `${e.latency_ms}ms` : hhmmss(e.created_at)}
          </span>
        </li>
      ))}
      {!list.length && <li className="px-3 py-6 text-center text-slate-400">No events yet — start the walk.</li>}
    </ol>
  );
}
