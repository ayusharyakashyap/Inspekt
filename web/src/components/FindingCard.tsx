import { useState } from "react";
import { CheckCircle2, AlertTriangle, Headphones, Fingerprint, Pencil, ChevronRight, History } from "lucide-react";
import type { BaselineComparison, Comment, Finding, Inspection, ResolutionDef } from "../lib/types";
import { api, categoryOf, mediaUrl, money, severityOf, shortHash, timeAgo } from "../lib/api";
import { BBoxPhoto } from "./BBoxPhoto";
import { Button, SeverityBadge, cx } from "./ui";
import { CommentThread } from "./Concerns";

const SOURCE: Record<string, string> = {
  live_voice: "Voice",
  live_proactive_video: "Spotted on camera",
  quick_snap: "Quick Snap",
  simulation: "Demo",
  seed: "Earlier visit",
  client_concern: "Raised by client",
};

const DECIDED_STYLE: Record<ResolutionDef["tone"], string> = {
  go: "text-ok-ink",
  neutral: "text-ink",
  warn: "text-attn-ink",
};
const BUTTON_VARIANT: Record<ResolutionDef["tone"], "go" | "secondary"> = { go: "go", neutral: "secondary", warn: "secondary" };

/**
 * One finding. `mode="ops"` adds the template's resolution buttons, crew choice and the Ops-only cost field.
 * Uses a container query so it reads well both full-width and inside a narrow pane.
 */
export function FindingCard({ finding: f, inspection, mode, comments, postComment }: {
  finding: Finding; inspection: Inspection; mode: "ops" | "client";
  /** Thread on this finding (clients can question or dispute; Ops replies). Omit to hide it. */
  comments?: Comment[]; postComment?: (text: string) => Promise<unknown>;
}) {
  const t = inspection.template;
  const v = t.vocabulary;
  const category = categoryOf(inspection, f.category);
  const crews = category?.crews?.length ? category.crews : [];
  const [crew, setCrew] = useState(crews[0]);
  const [busy, setBusy] = useState<string | null>(null);
  const [flash, setFlash] = useState<{ text: string; tone: "ok" | "crit" | "neutral" } | null>(null);
  const [showNote, setShowNote] = useState(false);
  const [editingCost, setEditingCost] = useState(false);
  const [costInput, setCostInput] = useState(f.cost?.amount?.toString() ?? "");
  const resolution = t.resolutions.find((r) => r.id === f.decision?.type);
  const sev = severityOf(inspection, f.severity);

  const say = (text: string, tone: "ok" | "crit" | "neutral" = "neutral") => {
    setFlash({ text, tone });
    setTimeout(() => setFlash(null), 3500);
  };

  const decide = async (r: ResolutionDef, override = false) => {
    setBusy(r.id);
    try {
      const res = await api(`/api/inspections/${inspection.id}/findings/${f.id}/decision`, { json: { type: r.id, crew: r.withCrew ? crew : undefined, override } });
      if (res.already_decided) say(`Already decided as “${res.finding.decision?.label}”. Not announced again.`);
      else say(res.steer?.via === "queued" ? `Saved. The ${v.worker.toLowerCase()} will hear it when they reconnect.` : `Sent to the ${v.worker.toLowerCase()}'s earbuds.`, "ok");
    } catch (e: any) {
      say(`Couldn't save the decision: ${e.message}. Try again.`, "crit");
    } finally {
      setBusy(null);
    }
  };

  const saveCost = async () => {
    const amount = costInput.trim() === "" ? null : Number(costInput.replace(/,/g, ""));
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) return say("Enter an amount of 0 or more.", "crit");
    setBusy("cost");
    try {
      await api(`/api/inspections/${inspection.id}/findings/${f.id}/cost`, { json: { amount } });
      setEditingCost(false);
    } catch (e: any) {
      say(`Couldn't save the cost: ${e.message}`, "crit");
    } finally {
      setBusy(null);
    }
  };

  const pending = f.status === "assessing" || f.status === "awaiting_evidence";
  const photoEvidence = f.evidence.filter((e) => e.kind === "photo").at(-1);

  return (
    <article className={cx("enter @container rounded-xl border bg-surface", sev?.tone === "critical" ? "border-[#f0bdb6]" : "border-line")}>
      <div className="grid gap-4 p-4 @2xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1fr)]">
        {/* evidence */}
        <div className="space-y-2">
          <BBoxPhoto finding={f} waitingFor={v.worker} />
          {f.clipKey && (
            <video src={mediaUrl(f.clipKey)} controls playsInline muted loop preload="metadata" className="aspect-video w-full rounded-lg bg-[#2a2a2e]" aria-label="5-second evidence clip" />
          )}
          {photoEvidence && (
            <p className="flex items-center gap-1.5 text-xs text-ink-2" title={`SHA-256 ${photoEvidence.sha256}\nUploaded by ${photoEvidence.uploadedBy}`}>
              <Fingerprint className="h-3.5 w-3.5" />
              Photo fingerprint <span className="font-mono text-ink">{shortHash(photoEvidence.sha256)}</span>
            </p>
          )}
        </div>

        {/* details */}
        <div className="flex min-w-0 flex-col gap-3">
          <div>
            <p className="text-xs text-ink-2">
              <span className="font-mono font-medium text-ink">{f.ref}</span> · {f.room} · {SOURCE[f.source] ?? f.source} · {timeAgo(f.createdAt)}
            </p>
            <div className="mt-1 flex items-start gap-3">
              <h3 className="flex-1 text-base font-semibold leading-snug text-ink [text-wrap:balance]">{f.title}</h3>
              <SeverityBadge sev={sev} pending={pending ? "Reviewing" : "Unrated"} />
            </div>
          </div>

          {pending ? (
            <div className="space-y-2" aria-live="polite">
              <p className="text-sm text-ink-2">{f.status === "awaiting_evidence" ? `Waiting for a photo from the ${v.worker.toLowerCase()}…` : "Reviewing photo against the spec…"}</p>
              <div className="skeleton h-14 rounded-lg" />
              <div className="skeleton h-4 w-2/3 rounded" />
            </div>
          ) : f.status === "needs_review" ? (
            <p className="flex items-start gap-2 text-sm text-attn-ink">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> This photo couldn't be reviewed automatically. Check it by eye and set the severity yourself.
            </p>
          ) : (
            <>
              {f.standardCited && (
                <div>
                  <p className="text-xs text-ink-2">Breaks the standard</p>
                  <p className="mt-0.5 text-sm leading-relaxed text-[#7c4a06]">
                    {f.checklistCode && <span className="mr-1.5 font-mono text-xs font-semibold text-attn-ink">{f.checklistCode}</span>}
                    {f.standardCited}
                  </p>
                </div>
              )}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
                <div>
                  <dt className="text-xs text-ink-2">Rework cost</dt>
                  <dd className="mt-0.5">
                    {mode === "ops" && editingCost ? (
                      <form onSubmit={(e) => (e.preventDefault(), void saveCost())} className="flex items-center gap-1.5">
                        <span className="text-sm text-ink-2">{inspection.currency}</span>
                        <input
                          autoFocus
                          value={costInput}
                          onChange={(e) => setCostInput(e.target.value)}
                          onKeyDown={(e) => e.key === "Escape" && setEditingCost(false)}
                          inputMode="decimal"
                          aria-label="Rework cost"
                          className="num h-8 w-24 rounded-md border border-line-strong px-2 text-sm focus:border-attn focus:outline-none"
                        />
                        <Button size="sm" variant="primary" loading={busy === "cost"}>Save</Button>
                      </form>
                    ) : mode === "ops" ? (
                      <button onClick={() => setEditingCost(true)} className="group inline-flex items-center gap-1.5 rounded text-sm font-semibold text-ink hover:text-attn-ink">
                        {f.cost ? <span className="num">{money(f.cost.currency, f.cost.amount)}</span> : <span className="font-medium text-attn-ink">Add cost</span>}
                        <Pencil className="h-3.5 w-3.5 text-ink-2 group-hover:text-attn-ink" />
                      </button>
                    ) : (
                      <span className={cx("text-sm", f.cost ? "num font-semibold text-ink" : "text-ink-2")}>{f.cost ? money(f.cost.currency, f.cost.amount) : "Not costed yet"}</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-2">Trade</dt>
                  <dd className="mt-0.5 truncate text-sm font-medium text-ink">{category?.label ?? "Unassigned"}</dd>
                </div>
              </dl>
              {f.recordNote && (
                <div>
                  <button onClick={() => setShowNote((s) => !s)} aria-expanded={showNote} className="inline-flex items-center gap-1 text-xs font-medium text-ink-2 hover:text-ink">
                    <ChevronRight className={cx("h-3.5 w-3.5 transition-transform", showNote && "rotate-90")} /> Wording for the record
                  </button>
                  {showNote && <p className="mt-1.5 pl-5 text-sm leading-relaxed text-ink">{f.recordNote}</p>}
                </div>
              )}
              {inspection.baselineInspectionId && <BaselinePanel b={f.baseline} />}
            </>
          )}

          <div className="mt-auto space-y-2.5 pt-1">
            {f.decision ? (
              <div className={cx("flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line pt-3", DECIDED_STYLE[resolution?.tone ?? "neutral"])}>
                <span className="flex items-center gap-1.5 text-sm font-semibold">
                  <CheckCircle2 className="h-4 w-4" /> {f.decision.label}
                  {f.decision.crew && <span className="font-normal opacity-90">· {f.decision.crew}</span>}
                </span>
                {f.decision.steeredVia && mode === "ops" && (
                  <span className="flex items-center gap-1 text-xs opacity-90">
                    <Headphones className="h-3.5 w-3.5" /> {f.decision.steeredVia === "queued" ? "Queued for earbuds" : "Sent to earbuds"}
                  </span>
                )}
              </div>
            ) : mode === "client" ? (
              <p className="border-t border-line pt-3 text-sm text-ink-2">Waiting for {v.ops}'s decision</p>
            ) : null}

            {mode === "ops" && (
              <>
                {!f.decision && crews.length > 0 && t.resolutions.some((r) => r.withCrew) && (
                  <div role="radiogroup" aria-label="Crew" className="flex flex-wrap gap-1.5">
                    {crews.map((c) => (
                      <button
                        key={c}
                        role="radio"
                        aria-checked={crew === c}
                        onClick={() => setCrew(c)}
                        className={cx("rounded-full border px-2.5 py-1 text-xs font-medium transition-colors", crew === c ? "border-ok bg-ok-tint text-ok-ink" : "border-line text-ink-2 hover:border-line-strong hover:text-ink")}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                )}
                <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(3, t.resolutions.length)}, minmax(0, 1fr))` }}>
                  {t.resolutions.map((r) => (
                    <Button
                      key={r.id}
                      variant={f.decision ? (f.decision.type === r.id ? BUTTON_VARIANT[r.tone] : "secondary") : BUTTON_VARIANT[r.tone]}
                      loading={busy === r.id}
                      disabled={!!busy || (!!f.decision && f.decision.type !== r.id)}
                      onClick={(e) => decide(r, e.shiftKey)}
                      title={f.decision ? "Already decided. Shift-click to override." : undefined}
                      className="h-auto min-h-10 px-2 py-2 leading-tight"
                    >
                      {r.label}
                    </Button>
                  ))}
                </div>
                {flash && (
                  <p role="status" className={cx("enter text-sm", flash.tone === "ok" ? "text-ok-ink" : flash.tone === "crit" ? "text-crit-ink" : "text-ink-2")}>
                    {flash.text}
                  </p>
                )}
              </>
            )}
            {comments && (
              <div className="border-t border-line pt-3">
                <CommentThread comments={comments} post={postComment} compact placeholder={mode === "client" ? "Question or disagree? Comment here" : "Reply"} />
              </div>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

const VERDICT: Record<BaselineComparison["verdict"], { label: string; cls: string }> = {
  new: { label: "New since the earlier inspection", cls: "border-[#f3c9c4] bg-crit-tint text-crit-ink" },
  worsened: { label: "Worse than at the earlier inspection", cls: "border-[#f3c9c4] bg-crit-tint text-crit-ink" },
  pre_existing: { label: "Already there at the earlier inspection", cls: "border-line bg-band text-ink" },
  no_baseline: { label: "Not covered by the earlier inspection", cls: "border-[#f1d9a8] bg-attn-tint text-attn-ink" },
};
const BASIS: Record<BaselineComparison["basis"], string> = {
  photo: "compared with its photo",
  checklist_pass: "it was recorded as passing, no photo",
  text_note: "from its written note, no photo",
  none: "nothing recorded about this item",
};

/** What the earlier inspection (move-in, pre-pack) shows for this item. States the record, never who is liable. */
function BaselinePanel({ b }: { b: BaselineComparison | null }) {
  if (!b) return <div className="skeleton h-10 rounded-lg" aria-label="Comparing with the earlier inspection" />;
  const v = VERDICT[b.verdict];
  return (
    <div className={cx("rounded-lg border px-3 py-2 text-sm leading-snug", v.cls)}>
      <div className="flex items-start gap-2.5">
        {b.baselinePhotoKey && (
          <img src={mediaUrl(b.baselinePhotoKey)} alt={`Earlier photo ${b.baselineRef ?? ""}`} title={`Earlier photo ${b.baselineRef} · fingerprint ${b.baselinePhotoSha256}`} className="h-12 w-16 shrink-0 rounded object-cover" />
        )}
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1.5 font-semibold">
            <History className="h-4 w-4" /> {v.label}
          </p>
          <p className="text-xs opacity-90">
            {b.baselineInspectionTitle}{b.baselineRef ? ` · ${b.baselineRef}` : ""} · {BASIS[b.basis]} · {b.confidence} confidence
          </p>
          <p className="mt-1 text-ink">{b.explanation}</p>
          {b.indicativeSigns && <p className="mt-0.5 text-xs italic text-ink-2">Indicative only: {b.indicativeSigns}</p>}
          {b.verdict === "no_baseline" && <p className="mt-0.5 text-xs font-medium">No earlier record, so this one is a judgment call.</p>}
        </div>
      </div>
    </div>
  );
}
