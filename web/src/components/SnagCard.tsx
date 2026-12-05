import { useState } from "react";
import { Wrench, CalendarClock, Ruler, Loader2, CheckCircle2, Video, AlertTriangle, Headphones, Sparkles } from "lucide-react";
import type { DecisionType, Snag } from "../lib/types";
import { api, CREW, mediaUrl, sgd, TRADE_LABEL, timeAgo } from "../lib/api";
import { BBoxPhoto } from "./BBoxPhoto";
import { SeverityBadge, cx } from "./ui";

const DECISION_STYLE: Record<DecisionType, string> = {
  FIX_ON_SITE: "bg-emerald-600 text-white",
  ACCEPT_DLP: "bg-slate-900 text-white",
  REQUEST_CLOSEUP: "bg-amber-500 text-slate-950",
};

const SOURCE: Record<string, string> = {
  live_voice: "Live voice",
  live_proactive_video: "Proactive video",
  quick_snap: "Quick Snap",
  simulation: "Simulation",
};

export function SnagCard({ snag, mode }: { snag: Snag; mode: "ops" | "owner" }) {
  const crews = CREW[snag.trade ?? ""] ?? ["Site crew · 15m"];
  const [crew, setCrew] = useState(crews[0]);
  const [busy, setBusy] = useState<DecisionType | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [showDlp, setShowDlp] = useState(false);

  const decide = async (type: DecisionType, override = false) => {
    setBusy(type);
    try {
      const r = await api(`/api/ops/snags/${snag.id}/decision`, { json: { type, crew: type === "FIX_ON_SITE" ? crew : undefined, override } });
      setFlash(r.already_decided ? `Already decided: ${r.snag.decision?.label} — not re-announced` : `Sent to earbuds via ${r.steer?.via?.replace("_", " ")}`);
    } catch (e: any) {
      setFlash(`Failed: ${e.message}`);
    } finally {
      setBusy(null);
      setTimeout(() => setFlash(null), 3500);
    }
  };

  const assessing = snag.status === "assessing" || snag.status === "awaiting_evidence";
  return (
    <article className={cx("enter overflow-hidden rounded-xl border bg-white shadow-sm", snag.severity === "CRITICAL" ? "border-red-300" : "border-slate-200")}>
      <div className="grid gap-0 md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        <div className="space-y-2 p-3">
          <BBoxPhoto snag={snag} />
          {snag.clipKey && (
            <div className="relative overflow-hidden rounded-lg bg-black">
              <video src={mediaUrl(snag.clipKey)} controls playsInline muted loop className="aspect-video w-full" />
              <span className="absolute left-2 top-2 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10px] text-white">
                <Video className="h-3 w-3" /> 5s evidence clip
              </span>
            </div>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2 p-3 md:pl-1">
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] text-slate-500">
            <span className="font-semibold text-slate-900">{snag.ref}</span>·<span>{snag.room}</span>·<span>{SOURCE[snag.source] ?? snag.source}</span>·<span>{timeAgo(snag.createdAt)}</span>
          </div>
          <div className="flex items-start gap-2">
            <h3 className="flex-1 text-[15px] font-semibold leading-snug text-slate-900">{snag.title}</h3>
            <SeverityBadge s={snag.severity} />
          </div>

          {assessing ? (
            <div className="shimmer flex items-center gap-2 rounded-md border border-amber-200 px-2.5 py-2 font-mono text-[11px] text-amber-900">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {snag.status === "awaiting_evidence" ? "Waiting for photo + clip from inspector…" : "Assessing with Gemini 4 Neon…"}
            </div>
          ) : snag.status === "needs_review" ? (
            <div className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 font-mono text-[11px] text-red-800">
              <AlertTriangle className="h-3.5 w-3.5" /> Assessment failed — needs manual review (logged)
            </div>
          ) : (
            <>
              <p className="rounded-md border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-amber-900">{snag.spec_clause_cited}</p>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-md border border-slate-200 px-2.5 py-1.5">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">Rework exposure</div>
                  <div className="text-lg font-bold text-red-600">{sgd(snag.estimated_rectification_sgd)}</div>
                </div>
                <div className="rounded-md border border-slate-200 px-2.5 py-1.5">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">Trade</div>
                  <div className="truncate text-[13px] font-semibold text-slate-800">{TRADE_LABEL[snag.trade ?? ""] ?? "—"}</div>
                </div>
              </div>
              <button onClick={() => setShowDlp((s) => !s)} className="text-left font-mono text-[10.5px] text-slate-500 hover:text-slate-900">
                {showDlp ? "▾" : "▸"} DLP claim sentence
              </button>
              {showDlp && <p className="rounded-md bg-slate-50 px-2.5 py-2 text-[12px] italic leading-relaxed text-slate-700">“{snag.dlp_claim_sentence}”</p>}
              <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-400">
                <Sparkles className="h-3 w-3" />
                {snag.assessMode === "heuristic" ? "heuristic fallback (no Gemini)" : `${snag.assessModel ?? snag.assessMode}`} · {snag.assessLatencyMs}ms
              </div>
            </>
          )}

          <div className="mt-auto space-y-2 pt-1">
            {snag.decision ? (
              <div className={cx("flex items-center justify-between gap-2 rounded-lg px-3 py-2", DECISION_STYLE[snag.decision.type])}>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                    <CheckCircle2 className="h-4 w-4" /> {snag.decision.label}
                  </div>
                  {snag.decision.crew && <div className="truncate font-mono text-[10.5px] opacity-80">{snag.decision.crew}</div>}
                </div>
                {snag.decision.steeredVia && (
                  <span className="flex shrink-0 items-center gap-1 rounded bg-black/20 px-1.5 py-0.5 font-mono text-[10px]">
                    <Headphones className="h-3 w-3" /> {snag.decision.steeredVia.replace("_", " ")}
                  </span>
                )}
              </div>
            ) : mode === "owner" ? (
              <div className="rounded-lg border border-dashed border-slate-300 px-3 py-2 font-mono text-[11px] text-slate-500">Awaiting contractor decision</div>
            ) : null}

            {mode === "ops" && (
              <>
                {!snag.decision && (
                  <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
                    {crews.map((c) => (
                      <button key={c} onClick={() => setCrew(c)} className={cx("shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px]", crew === c ? "border-emerald-500 bg-emerald-50 text-emerald-800" : "border-slate-200 text-slate-500")}>
                        {c}
                      </button>
                    ))}
                  </div>
                )}
                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    ["FIX_ON_SITE", "Fix On-Site Now", Wrench],
                    ["ACCEPT_DLP", "Accept into 7-Day DLP", CalendarClock],
                    ["REQUEST_CLOSEUP", "Spirit-Level / Close-Up", Ruler],
                  ] as const).map(([type, label, Icon]) => (
                    <button
                      key={type}
                      disabled={!!busy}
                      onClick={(e) => decide(type, e.shiftKey)}
                      title={snag.decision ? "Already decided — idempotent (shift-click to override)" : label}
                      className={cx(
                        "flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-lg border px-1.5 py-1.5 text-center text-[11px] font-semibold leading-tight transition active:scale-[0.97]",
                        snag.decision?.type === type ? "border-transparent ring-2 ring-offset-1 " + DECISION_STYLE[type] : "border-slate-200 bg-white text-slate-800 hover:border-slate-400",
                        busy && "opacity-60",
                      )}
                    >
                      {busy === type ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />}
                      {label}
                    </button>
                  ))}
                </div>
                {flash && <div className="enter rounded-md bg-slate-900 px-2.5 py-1.5 font-mono text-[10.5px] text-amber-300">{flash}</div>}
              </>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
