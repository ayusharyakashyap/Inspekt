import { useState } from "react";
import { Loader2, CheckCircle2, Video, AlertTriangle, Headphones, Sparkles, Fingerprint, Pencil, History } from "lucide-react";
import type { BaselineComparison, Comment, Finding, Inspection, ResolutionDef } from "../lib/types";
import { api, categoryOf, mediaUrl, money, severityOf, shortHash, timeAgo } from "../lib/api";
import { BBoxPhoto } from "./BBoxPhoto";
import { SeverityBadge, cx } from "./ui";
import { CommentThread } from "./Concerns";

const TONE_STYLE: Record<ResolutionDef["tone"], string> = {
  go: "bg-emerald-600 text-white",
  neutral: "bg-slate-900 text-white",
  warn: "bg-amber-500 text-slate-950",
};

const SOURCE: Record<string, string> = {
  live_voice: "Live voice",
  live_proactive_video: "Proactive video",
  quick_snap: "Quick Snap",
  simulation: "Simulation",
  client_concern: "Client concern",
};

/**
 * One finding. `mode="ops"` shows resolution buttons (from the template) and the cost field (Ops-entered only).
 * Placeholder UI — the redesign should keep the data bindings, not the look.
 */
export function FindingCard({ finding: f, inspection, mode, comments, postComment }: {
  finding: Finding; inspection: Inspection; mode: "ops" | "client";
  /** Thread on this finding (clients can dispute; Ops replies). Omit to hide the thread. */
  comments?: Comment[]; postComment?: (text: string) => Promise<unknown>;
}) {
  const t = inspection.template;
  const category = categoryOf(inspection, f.category);
  const crews = category?.crews?.length ? category.crews : ["Site crew"];
  const [crew, setCrew] = useState(crews[0]);
  const [busy, setBusy] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [showNote, setShowNote] = useState(false);
  const [editingCost, setEditingCost] = useState(false);
  const [costInput, setCostInput] = useState(f.cost?.amount?.toString() ?? "");
  const resolution = t.resolutions.find((r) => r.id === f.decision?.type);

  const decide = async (r: ResolutionDef, override = false) => {
    setBusy(r.id);
    try {
      const res = await api(`/api/inspections/${inspection.id}/findings/${f.id}/decision`, { json: { type: r.id, crew: r.withCrew ? crew : undefined, override } });
      setFlash(res.already_decided ? `Already decided: ${res.finding.decision?.label} — not re-announced` : `Sent to earbuds via ${res.steer?.via?.replace("_", " ")}`);
    } catch (e: any) {
      setFlash(`Failed: ${e.message}`);
    } finally {
      setBusy(null);
      setTimeout(() => setFlash(null), 3500);
    }
  };

  const saveCost = async () => {
    const amount = costInput.trim() === "" ? null : Number(costInput);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) return setFlash("Enter a positive number");
    setBusy("cost");
    try {
      await api(`/api/inspections/${inspection.id}/findings/${f.id}/cost`, { json: { amount } });
      setEditingCost(false);
    } catch (e: any) {
      setFlash(`Failed: ${e.message}`);
    } finally {
      setBusy(null);
    }
  };

  const assessing = f.status === "assessing" || f.status === "awaiting_evidence";
  const sev = severityOf(inspection, f.severity);
  return (
    <article className={cx("enter overflow-hidden rounded-xl border bg-white shadow-sm", sev?.tone === "critical" ? "border-red-300" : "border-slate-200")}>
      <div className="grid gap-0 md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        <div className="space-y-2 p-3">
          <BBoxPhoto finding={f} />
          {f.clipKey && (
            <div className="relative overflow-hidden rounded-lg bg-black">
              <video src={mediaUrl(f.clipKey)} controls playsInline muted loop className="aspect-video w-full" />
              <span className="absolute left-2 top-2 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[10px] text-white">
                <Video className="h-3 w-3" /> 5s evidence clip
              </span>
            </div>
          )}
          {f.evidence.length > 0 && (
            <ul className="space-y-0.5">
              {f.evidence.map((e) => (
                <li key={e.key} title={`SHA-256 ${e.sha256}\n${e.bytes.toLocaleString()} bytes · uploaded by ${e.uploadedBy} at ${e.uploadedAt}`} className="flex items-center gap-1.5 font-mono text-[10px] text-slate-500">
                  <Fingerprint className="h-3 w-3 text-violet-500" /> {e.kind} · sha256 {shortHash(e.sha256)} · {timeAgo(e.uploadedAt)}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-2 p-3 md:pl-1">
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] text-slate-500">
            <span className="font-semibold text-slate-900">{f.ref}</span>·<span>{f.room}</span>·<span>{SOURCE[f.source] ?? f.source}</span>·<span>{timeAgo(f.createdAt)}</span>
          </div>
          <div className="flex items-start gap-2">
            <h3 className="flex-1 text-[15px] font-semibold leading-snug text-slate-900">{f.title}</h3>
            <SeverityBadge sev={sev} />
          </div>

          {assessing ? (
            <div className="shimmer flex items-center gap-2 rounded-md border border-amber-200 px-2.5 py-2 font-mono text-[11px] text-amber-900">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {f.status === "awaiting_evidence" ? `Waiting for photo + clip from ${t.vocabulary.worker.toLowerCase()}…` : "Assessing with Gemini…"}
            </div>
          ) : f.status === "needs_review" ? (
            <div className="flex items-center gap-2 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 font-mono text-[11px] text-red-800">
              <AlertTriangle className="h-3.5 w-3.5" /> Assessment failed — needs manual review (logged)
            </div>
          ) : (
            <>
              <p className="rounded-md border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-amber-900">{f.standardCited}</p>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-md border border-slate-200 px-2.5 py-1.5">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">Cost (set by Ops)</div>
                  {mode === "ops" && editingCost ? (
                    <form onSubmit={(e) => (e.preventDefault(), void saveCost())} className="flex items-center gap-1">
                      <span className="font-mono text-[11px] text-slate-500">{inspection.currency}</span>
                      <input autoFocus value={costInput} onChange={(e) => setCostInput(e.target.value)} inputMode="decimal" className="w-full min-w-0 rounded border border-slate-300 px-1 text-[13px]" />
                      <button className="rounded bg-slate-900 px-1.5 text-[11px] text-white">{busy === "cost" ? "…" : "Save"}</button>
                    </form>
                  ) : (
                    <button disabled={mode !== "ops"} onClick={() => setEditingCost(true)} className="flex items-center gap-1 text-left text-lg font-bold text-slate-800">
                      {f.cost ? money(f.cost.currency, f.cost.amount) : <span className="text-[13px] font-medium text-slate-400">{mode === "ops" ? "Add cost" : "Not set"}</span>}
                      {mode === "ops" && <Pencil className="h-3 w-3 text-slate-400" />}
                    </button>
                  )}
                </div>
                <div className="rounded-md border border-slate-200 px-2.5 py-1.5">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">Category</div>
                  <div className="truncate text-[13px] font-semibold text-slate-800">{category?.label ?? "—"}</div>
                </div>
              </div>
              {inspection.baselineInspectionId && <BaselinePanel b={f.baseline} />}
              <button onClick={() => setShowNote((s) => !s)} className="text-left font-mono text-[10.5px] text-slate-500 hover:text-slate-900">
                {showNote ? "▾" : "▸"} Record note
              </button>
              {showNote && <p className="rounded-md bg-slate-50 px-2.5 py-2 text-[12px] italic leading-relaxed text-slate-700">“{f.recordNote}”</p>}
              <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-400">
                <Sparkles className="h-3 w-3" />
                {f.assessMode === "heuristic" ? "heuristic fallback (no Gemini)" : `${f.assessModel ?? f.assessMode}`} · {f.assessLatencyMs ?? "—"}ms · AI-suggested
              </div>
            </>
          )}

          <div className="mt-auto space-y-2 pt-1">
            {f.decision ? (
              <div className={cx("flex items-center justify-between gap-2 rounded-lg px-3 py-2", TONE_STYLE[resolution?.tone ?? "neutral"])}>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                    <CheckCircle2 className="h-4 w-4" /> {f.decision.label}
                  </div>
                  {f.decision.crew && <div className="truncate font-mono text-[10.5px] opacity-80">{f.decision.crew}</div>}
                </div>
                {f.decision.steeredVia && (
                  <span className="flex shrink-0 items-center gap-1 rounded bg-black/20 px-1.5 py-0.5 font-mono text-[10px]">
                    <Headphones className="h-3 w-3" /> {f.decision.steeredVia.replace("_", " ")}
                  </span>
                )}
              </div>
            ) : mode === "client" ? (
              <div className="rounded-lg border border-dashed border-slate-300 px-3 py-2 font-mono text-[11px] text-slate-500">Awaiting {t.vocabulary.ops} decision</div>
            ) : null}

            {mode === "ops" && (
              <>
                {!f.decision && t.resolutions.some((r) => r.withCrew) && (
                  <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
                    {crews.map((c) => (
                      <button key={c} onClick={() => setCrew(c)} className={cx("shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px]", crew === c ? "border-emerald-500 bg-emerald-50 text-emerald-800" : "border-slate-200 text-slate-500")}>
                        {c}
                      </button>
                    ))}
                  </div>
                )}
                <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(4, t.resolutions.length)}, minmax(0, 1fr))` }}>
                  {t.resolutions.map((r) => (
                    <button
                      key={r.id}
                      disabled={!!busy}
                      onClick={(e) => decide(r, e.shiftKey)}
                      title={f.decision ? "Already decided — idempotent (shift-click to override)" : r.label}
                      className={cx(
                        "flex min-h-[48px] items-center justify-center rounded-lg border px-1.5 py-1.5 text-center text-[11px] font-semibold leading-tight transition active:scale-[0.97]",
                        f.decision?.type === r.id ? "border-transparent ring-2 ring-offset-1 " + TONE_STYLE[r.tone] : "border-slate-200 bg-white text-slate-800 hover:border-slate-400",
                        busy && "opacity-60",
                      )}
                    >
                      {busy === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : r.label}
                    </button>
                  ))}
                </div>
                {flash && <div className="enter rounded-md bg-slate-900 px-2.5 py-1.5 font-mono text-[10.5px] text-amber-300">{flash}</div>}
              </>
            )}
            {comments && (
              <div className="border-t border-slate-100 pt-2">
                <CommentThread comments={comments} post={postComment} compact placeholder={mode === "client" ? "Question or disagreement? Comment here…" : "Reply…"} />
              </div>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

const VERDICT: Record<BaselineComparison["verdict"], { label: string; cls: string }> = {
  new: { label: "New since baseline", cls: "border-red-200 bg-red-50 text-red-900" },
  worsened: { label: "Worse than baseline", cls: "border-orange-200 bg-orange-50 text-orange-900" },
  pre_existing: { label: "Pre-existing", cls: "border-sky-200 bg-sky-50 text-sky-900" },
  no_baseline: { label: "No baseline record", cls: "border-amber-300 bg-amber-50 text-amber-900" },
};
const BASIS: Record<BaselineComparison["basis"], string> = {
  photo: "baseline photo",
  checklist_pass: "passing check, no photo",
  text_note: "text note, no photo",
  none: "nothing recorded",
};

/** What the baseline inspection shows for this item. Placeholder UI. */
function BaselinePanel({ b }: { b: BaselineComparison | null }) {
  if (!b)
    return (
      <div className="flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 font-mono text-[10.5px] text-slate-500">
        <Loader2 className="h-3 w-3 animate-spin" /> Comparing with baseline…
      </div>
    );
  const v = VERDICT[b.verdict];
  return (
    <div className={cx("rounded-md border px-2.5 py-2 text-[11.5px] leading-snug", v.cls)}>
      <div className="flex items-start gap-2">
        {b.baselinePhotoKey && <img src={mediaUrl(b.baselinePhotoKey)} title={`Baseline photo ${b.baselineRef} · sha256 ${b.baselinePhotoSha256}`} className="h-12 w-16 shrink-0 rounded object-cover" />}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 font-semibold">
            <History className="h-3.5 w-3.5" /> {v.label}
            <span className="font-mono text-[10px] font-normal opacity-70">
              vs {b.baselineInspectionTitle} · {BASIS[b.basis]}{b.baselineRef ? ` ${b.baselineRef}` : ""} · {b.confidence}
            </span>
          </div>
          <div className="mt-0.5">{b.explanation}</div>
          {b.indicativeSigns && <div className="mt-0.5 italic opacity-80">Indicative only: {b.indicativeSigns}</div>}
          {b.verdict === "no_baseline" && <div className="mt-0.5 font-semibold">No baseline: the decision on this item is a judgment call.</div>}
        </div>
      </div>
    </div>
  );
}
