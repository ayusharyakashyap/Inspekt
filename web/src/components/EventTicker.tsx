import type { EventDoc } from "../lib/types";
import { hhmmss } from "../lib/api";
import { cx } from "./ui";

const TONE: Record<string, string> = {
  snag_opened: "text-red-600",
  snag_assessed: "text-sky-700",
  ops_decision: "text-emerald-700",
  acknowledged_waiver: "text-slate-500",
  check_passed: "text-emerald-600",
  room_entered: "text-amber-700",
  evidence_uploaded: "text-violet-700",
  handover_pack_generated: "text-emerald-700",
};

function summary(e: EventDoc) {
  const p = e.payload ?? {};
  switch (e.event_type) {
    case "room_entered": return `→ ${e.room}`;
    case "check_passed": return p.item;
    case "acknowledged_waiver": return `${p.waiverId} · ${p.description}`;
    case "snag_opened": return `${p.ref} · ${p.description}`;
    case "evidence_uploaded": return `${p.photo ? "photo" : ""}${p.clip ? " + 5s clip" : ""} → ${String(p.photo ?? p.clip ?? "").split("/snags/")[0]}`;
    case "snag_assessed": return `${p.severity} · S$${p.sgd} · ${p.mode}`;
    case "ops_decision": return `${p.ref} · ${p.decision} · earbuds:${p.steeredVia}`;
    case "decision_duplicate_ignored": return `idempotent · standing ${p.standing}`;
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
