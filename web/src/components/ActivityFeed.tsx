import type { EventDoc, Inspection } from "../lib/types";
import { money, timeAgo } from "../lib/api";
import { cx } from "./ui";

type Line = { text: string; tone: "neutral" | "ok" | "crit" | "attn" };

/** Turns an append-only event into one plain-English line. Returns null for internal events. */
function describe(e: EventDoc, insp?: Inspection): Line | null {
  const p = e.payload ?? {};
  const v = insp?.template.vocabulary;
  const resLabel = (id: string) => insp?.template.resolutions.find((r) => r.id === id)?.label ?? id;
  const sevLabel = (id: string) => insp?.template.severities.find((s) => s.id === id)?.label ?? id;
  switch (e.event_type) {
    case "inspection_created":
    case "inspection_started":
      return { text: "Inspection started", tone: "neutral" };
    case "inspection_completed":
      return { text: "Inspection marked complete", tone: "ok" };
    case "room_entered":
      return { text: `${v?.worker ?? "Inspector"} moved to ${e.room}`, tone: "attn" };
    case "check_passed":
      return { text: `Passed in ${e.room}: ${p.item}`, tone: "ok" };
    case "known_condition_acknowledged":
      return { text: `${p.knownConditionId} already on record: ${p.description}`, tone: "neutral" };
    case "finding_opened":
      return { text: `${p.ref} raised in ${e.room}: ${p.description}`, tone: "crit" };
    case "evidence_uploaded": {
      const kinds = (p.evidence ?? []).map((x: any) => x.kind);
      return { text: `${kinds.includes("clip") ? "Photo and clip" : "Photo"} added to ${p.ref ?? "finding"}`, tone: "neutral" };
    }
    case "finding_assessed":
      return { text: `${p.ref ?? "Finding"} reviewed as ${sevLabel(p.severity).toLowerCase()}`, tone: "neutral" };
    case "assessment_failed":
      return { text: "A photo couldn't be reviewed automatically", tone: "attn" };
    case "ops_decision":
      return { text: `${p.ref}: ${resLabel(p.decision)}${p.crew ? ` · ${p.crew}` : ""}`, tone: "ok" };
    case "cost_set":
      return { text: p.amount == null ? `Cost cleared on ${p.ref}` : `Cost on ${p.ref} set to ${money(p.currency, p.amount)}`, tone: "neutral" };
    case "baseline_compared": {
      const verdict: Record<string, string> = { new: "new since", worsened: "worse than at", pre_existing: "already there at", no_baseline: "not covered by" };
      return { text: `${p.ref}: ${verdict[p.verdict] ?? p.verdict} the ${insp?.baselineInspectionId ? "earlier inspection" : "baseline"}${p.baselineRef ? ` (${p.baselineRef})` : ""}`, tone: p.verdict === "no_baseline" ? "attn" : p.verdict === "pre_existing" ? "neutral" : "crit" };
    }
    case "concern_raised":
      return { text: `${p.ref} raised by ${e.actor}: “${String(p.text).slice(0, 80)}”${p.evidence?.length ? " (with photo)" : ""}`, tone: "attn" };
    case "concern_responded":
      return { text: `${e.actor} replied to ${p.ref}`, tone: "neutral" };
    case "concern_resolved":
      return { text: `${p.ref} resolved by ${e.actor}`, tone: "ok" };
    case "concern_converted":
      return { text: `${p.ref} logged as ${p.findingRef}`, tone: "crit" };
    case "comment_added":
      return { text: `${e.actor} commented on ${p.ref}`, tone: "neutral" };
    case "inspection_signed":
      return { text: `Signed off by ${e.actor}${p.open ? ` with ${p.open} open item${p.open === 1 ? "" : "s"}` : ""}${p.note ? `: “${p.note}”` : ""}`, tone: "ok" };
    case "ops_query":
      return { text: `Asked: “${p.question}”`, tone: "neutral" };
    case "record_generated":
      return { text: `${v?.reportTitle ?? "Record"} generated`, tone: "ok" };
    case "record_failed":
      return { text: "Record generation failed. Try again.", tone: "attn" };
    case "room_not_found":
      return { text: `Didn't recognise the room “${p.input}”`, tone: "attn" };
    case "utterance_unparsed":
      return { text: `Didn't catch: “${p.text}”`, tone: "attn" };
    default:
      return null; // internal (sessions, duplicates, tool errors) stay out of the human feed
  }
}

const DOT: Record<Line["tone"], string> = { neutral: "bg-line-strong", ok: "bg-ok", crit: "bg-crit", attn: "bg-attn-fill" };

export function ActivityFeed({ events, inspection, max = 30 }: { events: EventDoc[]; inspection?: Inspection; max?: number }) {
  const lines = [...events]
    .reverse()
    .map((e) => ({ e, l: describe(e, inspection) }))
    .filter((x): x is { e: EventDoc; l: Line } => !!x.l)
    .slice(0, max);
  if (!lines.length) return <p className="px-4 py-6 text-sm text-ink-2">Activity from the walkthrough shows up here as it happens.</p>;
  return (
    <ol className="divide-y divide-line">
      {lines.map(({ e, l }) => (
        <li key={e.id} className="enter flex gap-3 px-4 py-2.5">
          <span className={cx("mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full", DOT[l.tone])} />
          <span className="min-w-0 flex-1 text-sm leading-snug text-ink">{l.text}</span>
          <time className="num shrink-0 pt-px text-xs text-ink-2" dateTime={e.created_at}>
            {timeAgo(e.created_at)}
          </time>
        </li>
      ))}
    </ol>
  );
}
