import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Search, X, ChevronLeft, FileText, ExternalLink, ArrowRight } from "lucide-react";
import { useInspection } from "../lib/useInspection";
import { api, isEmbed, mediaUrl, money } from "../lib/api";
import type { OrgSummary } from "../lib/types";
import { FindingCard } from "../components/FindingCard";
import { OpsConcernCard } from "../components/Concerns";
import { SignOffPanel } from "../components/SignOff";
import { ActivityFeed } from "../components/ActivityFeed";
import { Button, LiveDot, Logo, Panel, Pill, cx } from "../components/ui";
import { UserMenu } from "../components/UserMenu";

/** /ops → every org's inspections; /ops/:inspectionId → live console for one inspection. */
export default function Ops() {
  const { inspectionId } = useParams();
  return inspectionId ? <OpsInspection id={inspectionId} /> : <Portfolio />;
}

const STATUS: Record<string, { label: string; tone: "attn" | "ok" | "neutral" }> = {
  in_progress: { label: "In progress", tone: "attn" },
  completed: { label: "Completed", tone: "ok" },
  scheduled: { label: "Scheduled", tone: "neutral" },
};

function Portfolio() {
  const [orgs, setOrgs] = useState<OrgSummary[] | null>(null);
  useEffect(() => {
    void api<{ orgs: OrgSummary[] }>("/api/orgs").then((r) => setOrgs(r.orgs));
  }, []);
  return (
    <div className="min-h-dvh bg-canvas">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex h-14 max-w-[1120px] items-center gap-4 px-5">
          <Logo small />
          <span className="h-5 w-px bg-line" />
          <h1 className="text-sm font-semibold text-ink">Inspections</h1>
          <div className="ml-auto">
            <UserMenu />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1120px] space-y-6 px-5 py-6">
        {!orgs && (
          <div className="space-y-3">
            <div className="skeleton h-6 w-48 rounded" />
            <div className="skeleton h-40 rounded-xl" />
          </div>
        )}
        {orgs?.map((o) => (
          <section key={o.id}>
            <h2 className="mb-2 text-base font-semibold text-ink">{o.name}</h2>
            <div className="overflow-hidden rounded-xl border border-line bg-surface">
              {o.inspections.map((i, idx) => {
                const st = STATUS[i.status] ?? STATUS.scheduled;
                return (
                  <Link key={i.id} to={`/ops/${i.id}`} className={cx("group grid grid-cols-[1fr_auto] items-center gap-4 px-4 py-3.5 transition-colors hover:bg-[#fbfaf7]", idx > 0 && "border-t border-line")}>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-ink">{i.property.name}</div>
                      <div className="truncate text-sm text-ink-2">
                        {i.templateName} · {i.vocabulary.client} {i.parties.client}
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <span className="num hidden text-sm text-ink-2 sm:block">
                        {i.totals.findings} {i.vocabulary.findings.toLowerCase()}
                        {i.totals.undecided ? <span className="text-attn-ink"> · {i.totals.undecided} to decide</span> : null}
                      </span>
                      <Pill tone={st.tone}>{st.label}</Pill>
                      <ArrowRight className="h-4 w-4 text-ink-2 transition-transform group-hover:translate-x-0.5" />
                    </div>
                  </Link>
                );
              })}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}

type Filter = "all" | "undecided" | "decided";

function OpsInspection({ id }: { id: string }) {
  const embed = isEmbed();
  const { state, connected } = useInspection(`/api/inspections/${id}/state`, `role=ops&inspection=${encodeURIComponent(id)}`);
  const insp = state?.inspection;
  const v = insp?.template.vocabulary;
  const findingsWord = v?.findings.toLowerCase() ?? "findings";
  const suggestions = [`Which ${findingsWord} still need a decision?`, "Total rework cost so far?", `List the ${insp?.template.severities[0]?.label.toLowerCase() ?? "critical"} ones`, "What happened in the last 10 minutes?"];
  const [filter, setFilter] = useState<Filter>("all");
  const thread = (threadId: string) => (state?.comments ?? []).filter((c) => c.threadId === threadId);
  const [q, setQ] = useState("");
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<{ q: string; text: string; error?: boolean } | null>(null);

  const findings = useMemo(() => {
    const s = [...(state?.findings ?? [])].reverse();
    return s.filter((x) => (filter === "all" ? true : filter === "undecided" ? !x.decision : !!x.decision));
  }, [state?.findings, filter]);
  const counts = useMemo(() => ({ all: state?.findings.length ?? 0, undecided: state?.findings.filter((f) => !f.decision).length ?? 0, decided: state?.findings.filter((f) => !!f.decision).length ?? 0 }), [state?.findings]);

  const ask = async (question: string) => {
    if (!question.trim()) return;
    setAsking(true);
    try {
      const r = await api(`/api/inspections/${id}/ask`, { json: { question } });
      setAnswer({ q: question, text: r.answer });
    } catch (e: any) {
      setAnswer({ q: question, text: `Couldn't answer that right now (${e.message}). Try again in a moment.`, error: true });
    } finally {
      setAsking(false);
    }
  };

  const totals = state?.progress.totals;
  const report = state?.reports[0];
  const cur = insp?.currency ?? "";

  return (
    <div className={cx("min-h-dvh bg-canvas", embed && "min-h-0")}>
      {!embed && (
        <header className="sticky top-0 z-10 border-b border-line bg-surface">
          <div className="mx-auto flex h-14 max-w-[1360px] items-center gap-4 px-5">
            <Logo small />
            <span className="h-5 w-px bg-line" />
            <Link to="/ops" className="inline-flex items-center gap-1 text-sm text-ink-2 hover:text-ink">
              <ChevronLeft className="h-4 w-4" /> Inspections
            </Link>
            <span className="hidden truncate text-sm text-ink-2 md:block">{insp?.parties.ops}</span>
            <div className="ml-auto flex items-center gap-4">
              <LiveDot connected={connected} />
              <UserMenu />
            </div>
          </div>
        </header>
      )}

      <main className={cx("mx-auto grid max-w-[1360px] gap-5", embed ? "p-3" : "px-5 py-5 xl:grid-cols-[minmax(0,1fr)_360px]")}>
        <div className="min-w-0 space-y-4">
          {insp && (
            <div>
              <h1 className={cx("font-semibold tracking-tight text-ink [text-wrap:balance]", embed ? "text-lg" : "text-2xl")}>{insp.property.name}</h1>
              <p className="mt-0.5 text-sm text-ink-2">
                {insp.template.name} · {insp.property.address}
              </p>
            </div>
          )}
          {/* Ask */}
          <section className="rounded-xl border border-line bg-surface">
            <form onSubmit={(e) => (e.preventDefault(), void ask(q))} className="flex items-center gap-2 py-2 pl-3.5 pr-2">
              <Search className="h-4 w-4 shrink-0 text-ink-2" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={`Ask about ${findingsWord}, trades or costs…`}
                aria-label="Ask a question about this inspection"
                className="h-9 min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-3 focus:outline-none"
              />
              <Button type="submit" variant="primary" size="sm" loading={asking} disabled={!q.trim()}>
                Ask
              </Button>
            </form>
            {!answer && !asking && (
              <div className="flex flex-wrap gap-1.5 border-t border-line px-3 py-2.5">
                {suggestions.map((s) => (
                  <button key={s} onClick={() => (setQ(s), void ask(s))} className="rounded-full border border-line px-2.5 py-1 text-xs text-ink-2 transition-colors hover:border-line-strong hover:text-ink">
                    {s}
                  </button>
                ))}
              </div>
            )}
            {asking && (
              <div className="space-y-2 border-t border-line px-4 py-3">
                <div className="skeleton h-4 w-3/4 rounded" />
                <div className="skeleton h-4 w-1/2 rounded" />
              </div>
            )}
            {answer && !asking && (
              <div className="enter border-t border-line px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-xs text-ink-2">{answer.q}</p>
                  <button onClick={() => setAnswer(null)} className="inline-flex shrink-0 items-center gap-1 rounded text-xs font-medium text-ink-2 hover:text-ink">
                    <X className="h-3.5 w-3.5" /> Clear
                  </button>
                </div>
                <p className={cx("mt-1.5 whitespace-pre-wrap text-sm leading-relaxed", answer.error ? "text-crit-ink" : "text-ink")}>{answer.text}</p>
              </div>
            )}
          </section>

          {/* Client concerns */}
          {insp && !!state?.concerns.length && (
            <section className="space-y-3">
              <div className="flex items-center gap-3">
                <h2 className="text-lg font-semibold text-ink">{v?.client} concerns</h2>
                {state.concerns.some((c) => c.status === "open" || c.status === "triaging") && (
                  <Pill tone="attn">{state.concerns.filter((c) => c.status === "open" || c.status === "triaging").length} to answer</Pill>
                )}
              </div>
              {[...state.concerns].reverse().filter((c) => c.status !== "resolved").map((c) => (
                <OpsConcernCard key={c.id} c={c} comments={thread(c.id)} inspection={insp} />
              ))}
              {state.concerns.some((c) => c.status === "resolved") && (
                <p className="text-xs text-ink-2">Resolved: {state.concerns.filter((c) => c.status === "resolved").map((c) => c.ref).join(", ")}</p>
              )}
            </section>
          )}

          {/* Findings */}
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold text-ink">{v?.findings ?? "Findings"}</h2>
            <div role="tablist" aria-label="Filter" className="ml-auto inline-flex rounded-lg border border-line bg-surface p-0.5">
              {(["all", "undecided", "decided"] as const).map((k) => (
                <button
                  key={k}
                  role="tab"
                  aria-selected={filter === k}
                  onClick={() => setFilter(k)}
                  className={cx("rounded-md px-2.5 py-1 text-xs font-medium transition-colors", filter === k ? "bg-ink text-white" : "text-ink-2 hover:text-ink")}
                >
                  {k === "all" ? "All" : k === "undecided" ? "To decide" : "Decided"} <span className="num opacity-70">{counts[k]}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-3">
            {!state && <div className="skeleton h-72 rounded-xl" />}
            {insp && findings.map((f) => (
              <FindingCard key={f.id} finding={f} inspection={insp} mode="ops" comments={thread(f.id)} postComment={(text) => api(`/api/inspections/${insp.id}/threads/${f.id}/comments`, { json: { text } })} />
            ))}
            {state && !findings.length && (
              <div className="rounded-xl border border-dashed border-line-strong bg-surface px-6 py-10 text-center">
                <p className="text-sm font-medium text-ink">{filter === "all" ? `No ${findingsWord} yet` : `Nothing ${filter === "undecided" ? "to decide" : "decided"} yet`}</p>
                <p className="mt-1 text-sm text-ink-2">
                  When the {v?.worker.toLowerCase() ?? "inspector"} flags something, it appears here with the photo, the spec it breaks and buttons to decide.
                </p>
              </div>
            )}
          </div>
        </div>

        {!embed && insp && (
          <aside className="space-y-4">
            <Panel title="Summary">
              <dl className="grid grid-cols-2 gap-px bg-line">
                {[
                  ["Rework cost", money(cur, totals?.costTotal ?? 0), "text-ink"],
                  ["To decide", totals?.undecided ?? 0, totals?.undecided ? "text-attn-ink" : "text-ink"],
                  ["Checks passed", totals?.checks ?? 0, "text-ok-ink"],
                  [`${v?.knownCondition ?? "Known"}s matched`, totals?.known ?? 0, "text-ink"],
                ].map(([k, val, c]) => (
                  <div key={k as string} className="bg-surface px-4 py-3">
                    <dt className="text-xs text-ink-2">{k}</dt>
                    <dd className={cx("num mt-0.5 text-lg font-semibold", c as string)}>{val}</dd>
                  </div>
                ))}
              </dl>
              {!!totals?.uncosted && <p className="border-t border-line px-4 py-2.5 text-xs text-attn-ink">{totals.uncosted} {totals.uncosted === 1 ? v?.finding.toLowerCase() : findingsWord} still need a cost.</p>}
              <div className="flex items-center gap-2 border-t border-line px-4 py-3">
                <Button variant="primary" size="sm" loading={report?.status === "running"} onClick={() => void api(`/api/inspections/${id}/record`, { method: "POST" })}>
                  {report?.status !== "running" && <FileText className="h-4 w-4" />} {report?.status === "running" ? "Preparing record…" : "Generate record"}
                </Button>
                {report?.status === "completed" && report.htmlKey && (
                  <a href={mediaUrl(report.htmlKey)} target="_blank" className="inline-flex items-center gap-1 text-sm font-medium text-ink underline decoration-line-strong hover:decoration-ink">
                    Open <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </Panel>

            {state && (
              <Panel title="Sign-off" padded>
                <SignOffPanel state={state} party="ops" endpoint={`/api/inspections/${state.inspection.id}/signoff`} narrow />
              </Panel>
            )}
            <Panel title="Rooms">
              <ul className="divide-y divide-line">
                {state.progress.rooms.map((r) => {
                  const active = r.room === insp.activeRoom;
                  return (
                    <li key={r.room} className={cx("flex items-center gap-3 px-4 py-2.5", active && "bg-attn-tint")}>
                      <span className={cx("h-2 w-2 shrink-0 rounded-full", active ? "bg-attn-fill" : r.openFindings ? "bg-crit" : r.pct > 0 ? "bg-ok" : "bg-line-strong")} />
                      <span className="flex-1 text-sm text-ink">{r.room}</span>
                      <span className="num text-xs text-ink-2">
                        {r.passed} passed{r.findings ? <span className="text-crit-ink"> · {r.findings} {r.findings === 1 ? v?.finding.toLowerCase() : findingsWord}</span> : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Panel>

            <Panel title="Recent activity">
              <div className="max-h-[420px] overflow-y-auto">
                <ActivityFeed events={state.events} inspection={insp} />
              </div>
            </Panel>
          </aside>
        )}
      </main>
    </div>
  );
}
