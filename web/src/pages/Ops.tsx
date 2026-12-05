import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Search, Loader2, Sparkles, Filter, Activity, FileText } from "lucide-react";
import { useInspection } from "../lib/useInspection";
import { api, isEmbed, mediaUrl, money } from "../lib/api";
import type { OrgSummary } from "../lib/types";
import { FindingCard } from "../components/FindingCard";
import { OpsConcernCard } from "../components/Concerns";
import { SignOffPanel } from "../components/SignOff";
import { EventTicker } from "../components/EventTicker";
import { GeminiBadge, Logo, Panel, Pill, StorageBadge, cx } from "../components/ui";
import { UserMenu } from "../components/UserMenu";

/** /ops → portfolio of every org's inspections; /ops/:inspectionId → live console for one inspection. */
export default function Ops() {
  const { inspectionId } = useParams();
  return inspectionId ? <OpsInspection id={inspectionId} /> : <Portfolio />;
}

function Portfolio() {
  const [orgs, setOrgs] = useState<OrgSummary[] | null>(null);
  useEffect(() => {
    void api<{ orgs: OrgSummary[] }>("/api/orgs").then((r) => setOrgs(r.orgs));
  }, []);
  return (
    <div className="blueprint min-h-dvh">
      <header className="border-b border-slate-200 bg-white/85 px-5 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-[1200px] items-center gap-3">
          <Logo />
          <div className="text-[13px] font-semibold text-slate-900">Ops · all inspections</div>
          <div className="ml-auto"><UserMenu /></div>
        </div>
      </header>
      <main className="mx-auto max-w-[1200px] space-y-5 p-5">
        {!orgs && <div className="font-mono text-sm text-slate-400">Loading…</div>}
        {orgs?.map((o) => (
          <Panel key={o.id} title={o.name} right={<span className="font-mono text-[10px] text-slate-400">{o.templates.map((t) => t.name).join(" · ")}</span>}>
            <div className="divide-y divide-slate-100">
              {o.inspections.map((i) => (
                <Link key={i.id} to={`/ops/${i.id}`} className="grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-3 hover:bg-slate-50">
                  <div className="min-w-0">
                    <div className="text-[14px] font-semibold text-slate-900">{i.title}</div>
                    <div className="truncate font-mono text-[11px] text-slate-500">{i.templateName} · {i.property.name} · {i.vocabulary.client}: {i.parties.client}</div>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11px]">
                    <Pill tone={i.status === "in_progress" ? "amber" : i.status === "completed" ? "emerald" : "slate"}>{i.status.replace("_", " ")}</Pill>
                    <span className="text-slate-500">{i.totals.findings} {i.vocabulary.findings.toLowerCase()} · {i.totals.undecided} undecided</span>
                  </div>
                </Link>
              ))}
            </div>
          </Panel>
        ))}
      </main>
    </div>
  );
}

function OpsInspection({ id }: { id: string }) {
  const embed = isEmbed();
  const { state, connected } = useInspection(`/api/inspections/${id}/state`, `role=ops&inspection=${encodeURIComponent(id)}`);
  const insp = state?.inspection;
  const v = insp?.template.vocabulary;
  const SUGGESTIONS = [`Which ${v?.findings.toLowerCase() ?? "findings"} are undecided?`, "Total cost entered so far?", `List all ${insp?.template.severities[0]?.label.toLowerCase() ?? "critical"} items`, "What happened in the last few minutes?"];
  const [filter, setFilter] = useState<"all" | "undecided" | "decided">("all");
  const thread = (threadId: string) => (state?.comments ?? []).filter((c) => c.threadId === threadId);
  const [q, setQ] = useState("");
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<{ q: string; answer: string; mode: string; calls: { name: string; args: any }[]; ms: number } | null>(null);

  const findings = useMemo(() => {
    const s = [...(state?.findings ?? [])].reverse();
    return s.filter((x) => (filter === "all" ? true : filter === "undecided" ? !x.decision : !!x.decision));
  }, [state?.findings, filter]);

  const ask = async (question: string) => {
    if (!question.trim()) return;
    setAsking(true);
    const t = performance.now();
    try {
      const r = await api(`/api/inspections/${id}/ask`, { json: { question } });
      setAnswer({ q: question, answer: r.answer, mode: r.mode, calls: r.calls ?? [], ms: Math.round(performance.now() - t) });
    } catch (e: any) {
      setAnswer({ q: question, answer: `Error: ${e.message}`, mode: "error", calls: [], ms: 0 });
    } finally {
      setAsking(false);
    }
  };

  const totals = state?.progress.totals;
  const byCategory = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of state?.findings ?? []) if (f.category) m.set(f.category, (m.get(f.category) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]);
  }, [state?.findings]);
  const report = state?.reports[0];
  const cur = insp?.currency ?? "";

  return (
    <div className="blueprint min-h-dvh">
      {!embed && (
        <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/85 backdrop-blur">
          <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-3 px-5 py-3">
            <Logo />
            <div className="h-6 w-px bg-slate-200" />
            <div>
              <div className="text-[13px] font-semibold text-slate-900">{v?.ops ?? "Ops"} Console · <Link to="/ops" className="text-slate-500 underline">all</Link></div>
              <div className="font-mono text-[10.5px] text-slate-500">{insp?.parties.ops} · {insp?.title} · {insp?.template.name}</div>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Pill tone={connected ? "emerald" : "red"}>
                <span className={cx("h-1.5 w-1.5 rounded-full", connected ? "bg-emerald-500" : "bg-red-500")} />
                {connected ? "live" : "reconnecting"}
              </Pill>
              <GeminiBadge p={state?.platform} />
              <StorageBadge p={state?.platform} />
              <UserMenu />
            </div>
          </div>
        </header>
      )}

      <main className={cx("mx-auto grid max-w-[1400px] gap-4", embed ? "p-3 xl:grid-cols-1" : "p-5 xl:grid-cols-[minmax(0,1fr)_380px]")}>
        <div className="space-y-4">
          {/* Ask the site */}
          <Panel>
            <form onSubmit={(e) => (e.preventDefault(), void ask(q))} className="flex items-center gap-2 p-3">
              <Search className="h-4 w-4 shrink-0 text-slate-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Ask anything — “${SUGGESTIONS[0]}”`} className="min-w-0 flex-1 bg-transparent text-[14px] focus:outline-none" />
              <button className="flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[12px] font-semibold text-white">
                {asking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-amber-400" />} Ask
              </button>
            </form>
            {!answer && (
              <div className="no-scrollbar flex gap-1.5 overflow-x-auto px-3 pb-3">
                {SUGGESTIONS.map((s) => (
                  <button key={s} onClick={() => (setQ(s), void ask(s))} className="shrink-0 rounded-full border border-slate-200 px-2.5 py-1 text-[11.5px] text-slate-600 hover:border-slate-400">
                    {s}
                  </button>
                ))}
              </div>
            )}
            {answer && (
              <div className="enter border-t border-slate-200 px-4 py-3">
                <div className="mb-1 flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] text-slate-500">
                  <span className="font-semibold text-slate-800">{answer.mode}</span>· {answer.ms}ms ·
                  {answer.calls.map((c, i) => (
                    <span key={i} className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">{c.name}({Object.entries(c.args ?? {}).filter(([, v]) => v != null).map(([k, v]) => `${k}=${v}`).join(", ")})</span>
                  ))}
                  <button onClick={() => setAnswer(null)} className="ml-auto text-slate-400 hover:text-slate-700">clear</button>
                </div>
                <pre className="whitespace-pre-wrap font-sans text-[13.5px] leading-relaxed text-slate-800">{answer.answer}</pre>
              </div>
            )}
          </Panel>

          {/* snag feed */}
          {insp && !!state?.concerns.length && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">{v?.client} concerns</h2>
                <span className="rounded bg-amber-500 px-1.5 font-mono text-[10px] text-slate-950">{state.concerns.filter((c) => c.status === "open" || c.status === "triaging").length} open</span>
              </div>
              {[...state.concerns].reverse().filter((c) => c.status !== "resolved").map((c) => (
                <OpsConcernCard key={c.id} c={c} comments={thread(c.id)} inspection={insp} />
              ))}
              {state.concerns.some((c) => c.status === "resolved") && (
                <div className="font-mono text-[10.5px] text-slate-400">{state.concerns.filter((c) => c.status === "resolved").length} resolved: {state.concerns.filter((c) => c.status === "resolved").map((c) => c.ref).join(", ")}</div>
              )}
            </div>
          )}
          <div className="flex items-center gap-2">
            <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">Live {v?.findings.toLowerCase() ?? "findings"}</h2>
            <span className="rounded bg-slate-900 px-1.5 font-mono text-[10px] text-white">{state?.findings.length ?? 0}</span>
            <div className="ml-auto flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5">
              <Filter className="ml-1.5 h-3 w-3 text-slate-400" />
              {(["all", "undecided", "decided"] as const).map((f) => (
                <button key={f} onClick={() => setFilter(f)} className={cx("rounded-md px-2 py-0.5 font-mono text-[10.5px]", filter === f ? "bg-slate-900 text-white" : "text-slate-500")}>
                  {f}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-3">
            {insp && findings.map((f) => (
              <FindingCard key={f.id} finding={f} inspection={insp} mode="ops" comments={thread(f.id)} postComment={(text) => api(`/api/inspections/${insp.id}/threads/${f.id}/comments`, { json: { text } })} />
            ))}
            {!findings.length && (
              <div className="rounded-xl border border-dashed border-slate-300 bg-white/70 p-10 text-center">
                <Activity className="mx-auto h-6 w-6 text-slate-300" />
                <div className="mt-2 text-sm font-medium text-slate-600">No {v?.findings.toLowerCase() ?? "findings"} yet</div>
                <div className="font-mono text-[11px] text-slate-400">Cards appear here the moment the {v?.worker.toLowerCase() ?? "worker"} flags an issue.</div>
              </div>
            )}
          </div>
        </div>

        {!embed && (
          <aside className="space-y-4">
            <Panel title="Summary">
              <div className="grid grid-cols-2 gap-px bg-slate-200">
                {[
                  ["Costs entered", money(cur, totals?.costTotal ?? 0), "text-slate-900"],
                  ["Awaiting decision", totals?.undecided ?? 0, "text-amber-600"],
                  ["Checks passed", totals?.checks ?? 0, "text-emerald-600"],
                  [`${v?.knownCondition ?? "Known"} matched`, totals?.known ?? 0, "text-slate-700"],
                ].map(([k, val, c]) => (
                  <div key={k as string} className="bg-white px-4 py-3">
                    <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">{k}</div>
                    <div className={cx("text-xl font-bold", c as string)}>{val}</div>
                  </div>
                ))}
              </div>
              <div className="space-y-1 px-4 py-3">
                {byCategory.map(([c, n]) => (
                  <div key={c} className="flex justify-between text-[12px] text-slate-700">
                    <span>{insp?.template.categories.find((x) => x.id === c)?.label ?? c}</span>
                    <span className="font-mono text-slate-500">{n}</span>
                  </div>
                ))}
                {!!totals?.uncosted && <div className="font-mono text-[10.5px] text-amber-700">{totals.uncosted} item(s) still need a cost from Ops</div>}
              </div>
              <div className="flex items-center gap-2 border-t border-slate-200 px-4 py-3">
                <button onClick={() => void api(`/api/inspections/${id}/record`, { method: "POST" })} disabled={report?.status === "running"} className="flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-60">
                  {report?.status === "running" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5 text-amber-400" />} Generate {v?.reportTitle ?? "record"}
                </button>
                {report?.status === "completed" && report.htmlKey && <a href={mediaUrl(report.htmlKey)} target="_blank" className="font-mono text-[11px] text-emerald-700 underline">open</a>}
              </div>
            </Panel>
            {state && (
              <Panel title="Sign-off">
                <div className="p-3">
                  <SignOffPanel state={state} party="ops" endpoint={`/api/inspections/${state.inspection.id}/signoff`} narrow />
                </div>
              </Panel>
            )}
            <Panel title="Rooms">
              <div className="divide-y divide-slate-100">
                {state?.progress.rooms.map((r) => (
                  <div key={r.room} className="flex items-center gap-3 px-4 py-2">
                    <span className={cx("h-2 w-2 rounded-full", r.room === state.inspection.activeRoom ? "bg-amber-500" : r.pct > 0 ? "bg-emerald-500" : "bg-slate-200")} />
                    <span className="flex-1 text-[12.5px] text-slate-700">{r.room}</span>
                    <span className="font-mono text-[10.5px] text-slate-400">{r.passed}✓ {r.known}≈ {r.findings}✗</span>
                  </div>
                ))}
              </div>
            </Panel>
            <Panel title="Audit trail · append-only events" right={<span className="font-mono text-[10px] text-slate-400">{state?.platform.storageMode === "gcp" ? "Firestore" : "local"}</span>}>
              <div className="max-h-[420px] overflow-y-auto">
                <EventTicker events={state?.events ?? []} />
              </div>
            </Panel>
          </aside>
        )}
      </main>
    </div>
  );
}
