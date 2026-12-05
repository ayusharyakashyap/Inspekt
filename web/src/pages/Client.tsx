import { useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { FileText, Printer, CheckCircle2, ShieldCheck, Circle, Loader2, AlertTriangle, ExternalLink } from "lucide-react";
import { useInspection } from "../lib/useInspection";
import { api, isEmbed, mediaUrl, money } from "../lib/api";
import type { Finding, Inspection, Report } from "../lib/types";
import { FindingCard } from "../components/FindingCard";
import { ClientConcernCard, RaiseConcern } from "../components/Concerns";
import { SignOffPanel } from "../components/SignOff";
import { Button, LiveDot, Logo, Panel, Pill, cx } from "../components/ui";
import { UserMenu } from "../components/UserMenu";

/** Same rule as the record (server/services/reportTemplate.ts): holdback = max(retention %, 1.5 × open Ops-entered cost). */
function holdbackMath(insp: Inspection, findings: Finding[]) {
  const t = insp.template;
  if (!t.commercial || !insp.contractValue) return null;
  const closing = new Set(t.resolutions.filter((r) => r.closes).map((r) => r.id));
  const openCost = findings.filter((f) => !f.decision || !closing.has(f.decision.type)).reduce((a, f) => a + (f.cost?.amount ?? 0), 0);
  const retention = Math.round((insp.contractValue * t.commercial.retentionPct) / 100);
  const holdback = Math.max(retention, Math.round(openCost * 1.5));
  return { value: insp.contractValue, pct: t.commercial.retentionPct, retention, openCost, holdback, releasable: insp.contractValue - holdback };
}

/** Human milestones for the record, derived from the generator's step log. */
function milestones(r: Report | undefined) {
  const kinds = new Set(r?.steps.map((s) => s.kind));
  const done = [kinds.size > 0, kinds.has("math"), r?.status === "completed"];
  const labels = ["Compiling the findings and photos", "Calculating schedule and holdback", "Formatting the printable record"];
  const current = r?.status === "running" ? done.findIndex((d) => !d) : -1;
  return labels.map((label, i) => ({ label, state: done[i] ? "done" : i === current ? "active" : "todo" }) as const);
}

/** Client portal (/client/:token): homeowner, tenant, buyer or moving customer depending on the template. */
export default function ClientPage() {
  const { token = "" } = useParams();
  const embed = isEmbed();
  const { state, connected } = useInspection(`/api/t/${token}/state`, `token=${encodeURIComponent(token)}`);
  const [starting, setStarting] = useState(false);
  const money$ = useMemo(() => (state ? holdbackMath(state.inspection, state.findings) : null), [state]);

  if (!state)
    return (
      <div className="mx-auto max-w-[1120px] space-y-4 p-5">
        <div className="skeleton h-40 rounded-xl" />
        <div className="skeleton h-64 rounded-xl" />
      </div>
    );

  const { inspection: insp, progress, findings, checks, baseline } = state;
  const t = insp.template;
  const v = t.vocabulary;
  const report: Report | undefined = state.reports[0];
  const thread = (id: string) => state.comments.filter((c) => c.threadId === id);
  const post = (threadId: string) => (text: string) => api(`/api/t/${token}/threads/${threadId}/comments`, { json: { text } });
  const running = starting || report?.status === "running";
  const steps = milestones(report);

  const generate = async () => {
    setStarting(true);
    try {
      await api(`/api/t/${token}/record`, { method: "POST" });
    } finally {
      setStarting(false);
    }
  };
  const printReport = () => {
    if (!report?.htmlKey) return;
    const w = window.open(mediaUrl(report.htmlKey));
    w?.addEventListener("load", () => w.print());
  };

  return (
    <div className="min-h-dvh bg-canvas">
      {!embed && (
        <header className="border-b border-line bg-surface">
          <div className="mx-auto flex h-14 max-w-[1120px] items-center gap-4 px-5">
            <Logo small />
            <span className="h-5 w-px bg-line" />
            <span className="text-sm font-semibold text-ink">{t.name}</span>
            <div className="ml-auto flex items-center gap-4">
              <LiveDot connected={connected} />
              <UserMenu />
            </div>
          </div>
        </header>
      )}

      <main className={cx("mx-auto max-w-[1120px] space-y-4", embed ? "p-3" : "px-5 py-6")}>
        {/* Overview */}
        <section className="rounded-xl border border-line bg-surface">
          <div className="flex flex-wrap items-start gap-x-8 gap-y-4 p-5">
            <div className="min-w-0 flex-1 basis-72">
              <h1 className="text-2xl font-semibold tracking-tight text-ink [text-wrap:balance]">{insp.property.name}</h1>
              <p className="mt-0.5 text-sm text-ink-2">{insp.property.address}</p>
              <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <div className="flex gap-1.5">
                  <dt className="text-ink-2">{v.worker}</dt>
                  <dd className="text-ink">{insp.parties.worker}</dd>
                </div>
                <div className="flex gap-1.5">
                  <dt className="text-ink-2">{v.ops}</dt>
                  <dd className="text-ink">{insp.parties.ops}</dd>
                </div>
              </dl>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {insp.activeRoom && (
                  <Pill tone="attn">
                    <span className="h-1.5 w-1.5 rounded-full bg-attn-fill" /> Inspecting {insp.activeRoom} now
                  </Pill>
                )}
                {baseline && <Pill>Compared with {baseline.title}</Pill>}
              </div>
            </div>
            <dl className="grid grid-cols-3 gap-6">
              {[
                ["Passed", progress.totals.checks, "text-ok-ink"],
                [`Open ${v.findings.toLowerCase()}`, progress.totals.open, progress.totals.open ? "text-crit-ink" : "text-ink"],
                [`${v.knownCondition}s`, progress.totals.known, "text-ink"],
              ].map(([k, val, c]) => (
                <div key={k as string}>
                  <dt className="text-xs text-ink-2">{k}</dt>
                  <dd className={cx("num mt-0.5 text-2xl font-semibold", c as string)}>{val}</dd>
                </div>
              ))}
            </dl>
          </div>

          {money$ ? (
            <div className="border-t border-line bg-band/60 px-5 py-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold text-ink">Payment holdback</h2>
                <p className="num text-xs text-ink-2">
                  Contract {money(insp.currency, money$.value)} · {money$.pct}% retention {money(insp.currency, money$.retention)}
                </p>
              </div>
              <HoldbackMeter m={money$} />
              <dl className="num mt-3 grid grid-cols-3 gap-4 text-sm">
                <div>
                  <dt className="flex items-center gap-1.5 text-xs text-ink-2"><span className="h-2 w-2 rounded-sm bg-crit" /> Open rework</dt>
                  <dd className="mt-0.5 font-semibold text-ink">{money(insp.currency, money$.openCost)}</dd>
                </div>
                <div>
                  <dt className="flex items-center gap-1.5 text-xs text-ink-2"><span className="h-2 w-2 rounded-sm bg-attn-fill" /> Hold back</dt>
                  <dd className="mt-0.5 font-semibold text-attn-ink">{money(insp.currency, money$.holdback)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-2">Can be released</dt>
                  <dd className="mt-0.5 font-semibold text-ok-ink">{money(insp.currency, money$.releasable)}</dd>
                </div>
              </dl>
              {!!progress.totals.uncosted && <p className="mt-2 text-xs text-ink-2">{progress.totals.uncosted} {v.findings.toLowerCase()} haven't been costed by {v.ops} yet, so the holdback may rise.</p>}
            </div>
          ) : progress.totals.costTotal > 0 ? (
            <p className="num border-t border-line bg-band/60 px-5 py-3 text-sm text-ink-2">
              Rework costs entered by {v.ops}: <span className="font-semibold text-ink">{money(insp.currency, progress.totals.costTotal)}</span>
            </p>
          ) : null}
        </section>

        {/* Rooms */}
        <Panel title="Room by room" className="overflow-hidden">
          <ul className="-mb-px -mr-px grid sm:grid-cols-2 lg:grid-cols-3">
            {t.rooms.map((r) => {
              const pr = progress.rooms.find((x) => x.room === r.name);
              const passed = checks.filter((c) => c.room === r.name && c.status === "pass");
              const known = checks.filter((c) => c.room === r.name && c.status === "known_condition");
              const active = insp.activeRoom === r.name;
              return (
                <li key={r.id} className={cx("border-b border-r border-line bg-surface p-4", active && "bg-attn-tint")}>
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-sm font-semibold text-ink">{r.name}</h3>
                    <span className="num text-xs text-ink-2">{pr?.pct ?? 0}% checked</span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-band" role="progressbar" aria-valuenow={pr?.pct ?? 0} aria-valuemin={0} aria-valuemax={100} aria-label={`${r.name} progress`}>
                    <div className={cx("h-full rounded-full transition-[width] duration-500", pr?.openFindings ? "bg-attn-fill" : "bg-ok")} style={{ width: `${pr?.pct ?? 0}%` }} />
                  </div>
                  <ul className="mt-2.5 space-y-1 text-sm">
                    {passed.slice(-3).map((c) => (
                      <li key={c.id} className="flex gap-1.5 text-ink">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-ok" />
                        <span className="line-clamp-1">{c.item}</span>
                      </li>
                    ))}
                    {known.map((c) => (
                      <li key={c.id} className="flex gap-1.5 text-ink-2">
                        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                        <span className="line-clamp-1">{c.knownConditionId} already on record</span>
                      </li>
                    ))}
                    {pr?.findings ? (
                      <li className="flex gap-1.5 font-medium text-crit-ink">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        {pr.findings} {pr.findings === 1 ? v.finding.toLowerCase() : v.findings.toLowerCase()} raised
                      </li>
                    ) : null}
                    {!passed.length && !known.length && !pr?.findings && <li className="text-ink-2">Not inspected yet</li>}
                  </ul>
                </li>
              );
            })}
          </ul>
        </Panel>

        {/* Concerns */}
        <Panel title="Raise a concern" right={<span className="text-xs text-ink-2">{insp.parties.ops} will reply here</span>}>
          <RaiseConcern inspection={insp} endpoint={`/api/t/${token}/concerns`} />
          {state.concerns.length > 0 && (
            <div className="space-y-3 border-t border-line p-4">
              {[...state.concerns].reverse().map((c) => (
                <ClientConcernCard key={c.id} c={c} comments={thread(c.id)} post={post(c.id)} />
              ))}
            </div>
          )}
        </Panel>

        {/* Sign-off */}
        <Panel title="Sign-off" padded>
          <SignOffPanel state={state} party="client" endpoint={`/api/t/${token}/signoff`} askName />
        </Panel>

        {/* Record */}
        <Panel title={v.reportTitle}>
          <div className="grid gap-6 p-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="space-y-3">
              <p className="text-sm leading-relaxed text-ink-2">
                A print-ready record of every {v.finding.toLowerCase()} with its photo, the standard it breaks, who is fixing it and by when
                {money$ ? ", plus the retention holdback and the amount that can be released" : ""}.
              </p>
              <div className="flex flex-wrap gap-2">
                {report?.status === "completed" && report.htmlKey ? (
                  <>
                    <a href={mediaUrl(report.htmlKey)} target="_blank" className="inline-flex h-9 items-center gap-2 rounded-lg bg-ink px-3.5 text-sm font-medium text-white hover:bg-[#2a2a2e]">
                      <ExternalLink className="h-4 w-4" /> View record
                    </a>
                    <Button onClick={printReport}>
                      <Printer className="h-4 w-4" /> Print / Save PDF
                    </Button>
                    <Button variant="ghost" loading={running} onClick={generate}>
                      Regenerate
                    </Button>
                  </>
                ) : (
                  <Button variant="primary" loading={running} onClick={generate}>
                    {!running && <FileText className="h-4 w-4" />} {running ? "Preparing record…" : "Generate record"}
                  </Button>
                )}
              </div>
              {report?.status === "completed" && report.summary?.holdback != null && (
                <dl className="num flex gap-6 pt-1 text-sm">
                  <div>
                    <dt className="text-xs text-ink-2">Hold back</dt>
                    <dd className="font-semibold text-attn-ink">{money(report.summary.currency, report.summary.holdback)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-2">Releasable</dt>
                    <dd className="font-semibold text-ok-ink">{money(report.summary.currency, report.summary.releasable)}</dd>
                  </div>
                </dl>
              )}
            </div>

            <div>
              {report?.status === "failed" ? (
                <p className="flex items-start gap-2 rounded-lg border border-[#f3c9c4] bg-crit-tint px-3 py-2.5 text-sm text-crit-ink">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> The record couldn't be generated. Try again in a moment.
                </p>
              ) : (
                <ol className="space-y-3" aria-live="polite">
                  {steps.map((s) => (
                    <li key={s.label} className="flex items-center gap-3 text-sm">
                      {s.state === "done" ? (
                        <CheckCircle2 className="h-5 w-5 shrink-0 text-ok" />
                      ) : s.state === "active" ? (
                        <Loader2 className="h-5 w-5 shrink-0 animate-spin text-attn" />
                      ) : (
                        <Circle className="h-5 w-5 shrink-0 text-line-strong" />
                      )}
                      <span className={s.state === "todo" ? "text-ink-2" : "text-ink"}>{s.label}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </Panel>

        {/* Findings */}
        <section>
          <h2 className="mb-2 text-lg font-semibold text-ink">{v.findings}</h2>
          <div className="space-y-3">
            {[...findings].reverse().map((f) => (
              <FindingCard key={f.id} finding={f} inspection={insp} mode="client" comments={thread(f.id)} postComment={post(f.id)} />
            ))}
            {!findings.length && (
              <p className="rounded-xl border border-dashed border-line-strong bg-surface px-6 py-8 text-center text-sm text-ink-2">
                No {v.findings.toLowerCase()} so far. Anything the {v.worker.toLowerCase()} flags will appear here with its photo.
              </p>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

function HoldbackMeter({ m }: { m: NonNullable<ReturnType<typeof holdbackMath>> }) {
  const max = Math.max(m.holdback, m.retention * 1.6, 1);
  const pct = (n: number) => `${Math.min(100, (n / max) * 100)}%`;
  return (
    <div className="relative mt-3 h-3 overflow-hidden rounded-full bg-surface ring-1 ring-line" aria-hidden>
      <div className="absolute inset-y-0 left-0 rounded-full bg-attn-fill/80 transition-[width] duration-500" style={{ width: pct(m.holdback) }} />
      <div className="absolute inset-y-0 left-0 rounded-full bg-crit transition-[width] duration-500" style={{ width: pct(m.openCost) }} />
      <div className="absolute inset-y-0 w-0.5 bg-ink" style={{ left: pct(m.retention) }} title={`${m.pct}% retention`} />
    </div>
  );
}
