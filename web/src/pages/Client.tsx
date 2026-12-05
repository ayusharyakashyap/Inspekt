import { useState } from "react";
import { useParams } from "react-router-dom";
import { FileText, Loader2, Printer, Brain, Terminal, Calculator, FileCheck2, CornerDownRight, Info, CheckCircle2, ShieldCheck } from "lucide-react";
import { useInspection } from "../lib/useInspection";
import { api, isEmbed, mediaUrl, money, hhmmss } from "../lib/api";
import type { Report } from "../lib/types";
import { FindingCard } from "../components/FindingCard";
import { ClientConcernCard, RaiseConcern } from "../components/Concerns";
import { SignOffPanel } from "../components/SignOff";
import { GeminiBadge, Logo, Panel, Pill, StorageBadge, cx } from "../components/ui";
import { UserMenu } from "../components/UserMenu";

const STEP_ICON: Record<string, any> = { reasoning: Brain, sandbox: Terminal, math: Calculator, report: FileCheck2, fallback: CornerDownRight, info: Info };
const MODE_LABEL: Record<string, string> = {
  "managed-agent": "Gemini Managed Agent · remote sandbox",
  "gemini-synthesis": "Gemini synthesis (fallback)",
  "deterministic-template": "Deterministic template (fallback)",
};

/** Client portal (/client/:token) — homeowner, tenant, buyer or moving customer, depending on the template. */
export default function ClientPage() {
  const { token = "" } = useParams();
  const embed = isEmbed();
  const { state, connected } = useInspection(`/api/t/${token}/state`, `token=${encodeURIComponent(token)}`);
  const [starting, setStarting] = useState(false);

  if (!state) return <div className="grid h-dvh place-items-center font-mono text-sm text-slate-400">{connected ? "Loading…" : "Connecting…"}</div>;
  const { inspection: insp, progress, findings, checks, baseline } = state;
  const t = insp.template;
  const v = t.vocabulary;
  const report: Report | undefined = state.reports[0];
  const thread = (id: string) => state.comments.filter((c) => c.threadId === id);
  const post = (threadId: string) => (text: string) => api(`/api/t/${token}/threads/${threadId}/comments`, { json: { text } });

  const generate = async () => {
    setStarting(true);
    try {
      await api(`/api/t/${token}/record`, { method: "POST" });
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="blueprint min-h-dvh">
      {!embed && (
        <header className="border-b border-slate-200 bg-white/85 backdrop-blur">
          <div className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-3 px-5 py-3">
            <Logo />
            <div className="h-6 w-px bg-slate-200" />
            <div className="text-[13px] font-semibold text-slate-900">{v.client} Portal</div>
            <div className="ml-auto flex flex-wrap gap-2">
              <GeminiBadge p={state.platform} />
              <StorageBadge p={state.platform} />
              <UserMenu />
            </div>
          </div>
        </header>
      )}
      <main className={cx("mx-auto max-w-[1200px] space-y-4", embed ? "p-3" : "p-5")}>
        {/* hero */}
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="grid gap-4 p-4 md:grid-cols-[1fr_auto]">
            <div>
              <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-slate-400">{t.name} · {insp.parties.client}</div>
              <h1 className="mt-1 text-xl font-extrabold tracking-tight text-slate-900">{insp.property.name}</h1>
              <div className="text-[13px] text-slate-600">{insp.property.address}</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Pill>{v.worker} · {insp.parties.worker}</Pill>
                <Pill>{v.ops} · {insp.parties.ops}</Pill>
                {baseline && <Pill tone="sky">Compared against: {baseline.title}</Pill>}
                {insp.activeRoom && <Pill tone="amber"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />Inspecting {insp.activeRoom}</Pill>}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center md:w-[360px]">
              <Stat k="Passed" v={progress.totals.checks} c="text-emerald-600" />
              <Stat k={v.findings} v={progress.totals.findings} c="text-red-600" />
              <Stat k="Pre-existing" v={progress.totals.known} c="text-slate-600" />
            </div>
          </div>
          {progress.totals.costTotal > 0 && (
            <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-2 font-mono text-[11px] text-slate-600">
              Costs entered by {v.ops}: <b>{money(insp.currency, progress.totals.costTotal)}</b>
              {progress.totals.uncosted ? ` · ${progress.totals.uncosted} item(s) not yet costed` : ""}
            </div>
          )}
        </section>

        {/* manifest */}
        <Panel title="Live room-by-room progress" right={<span className="font-mono text-[10px] text-slate-400">{t.name} v{t.version}</span>}>
          <div className="grid gap-px bg-slate-200 sm:grid-cols-2 lg:grid-cols-4">
            {t.rooms.map((r) => {
              const pr = progress.rooms.find((x) => x.room === r.name)!;
              const passed = checks.filter((c) => c.room === r.name && c.status === "pass");
              const known = checks.filter((c) => c.room === r.name && c.status === "known_condition");
              const active = insp.activeRoom === r.name;
              return (
                <div key={r.id} className={cx("bg-white p-3", active && "bg-amber-50/80")}>
                  <div className="flex items-center justify-between">
                    <div className="text-[13px] font-semibold text-slate-900">{r.name}</div>
                    <span className="font-mono text-[10.5px] text-slate-500">{pr?.pct ?? 0}%</span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded bg-slate-100">
                    <div className={cx("h-full transition-all duration-700", pr?.findings ? "bg-gradient-to-r from-emerald-500 to-red-500" : "bg-emerald-500")} style={{ width: `${pr?.pct ?? 0}%` }} />
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-slate-400">{r.checklistCodes.join(" · ")}</div>
                  <ul className="mt-1.5 space-y-0.5">
                    {passed.slice(-3).map((c) => (
                      <li key={c.id} className="flex gap-1 text-[11px] text-emerald-700"><CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0" /><span className="line-clamp-1">{c.item}</span></li>
                    ))}
                    {known.map((c) => (
                      <li key={c.id} className="flex gap-1 text-[11px] text-slate-500"><ShieldCheck className="mt-0.5 h-3 w-3 shrink-0" /><span className="line-clamp-1">{c.knownConditionId} pre-existing</span></li>
                    ))}
                    {pr?.findings ? <li className="text-[11px] font-semibold text-red-600">{pr.findings} {v.findings.toLowerCase()}</li> : null}
                  </ul>
                </div>
              );
            })}
          </div>
        </Panel>

        {/* client concerns */}
        <Panel title={`Your concerns`} right={<span className="font-mono text-[10px] text-slate-400">replies from {insp.parties.ops}</span>}>
          <RaiseConcern inspection={insp} endpoint={`/api/t/${token}/concerns`} />
          {state.concerns.length > 0 && (
            <div className="space-y-2 border-t border-slate-200 p-4">
              {[...state.concerns].reverse().map((c) => (
                <ClientConcernCard key={c.id} c={c} comments={thread(c.id)} post={post(c.id)} />
              ))}
            </div>
          )}
        </Panel>

        {/* sign-off */}
        <Panel title="Sign-off">
          <div className="p-4">
            <SignOffPanel state={state} party="client" endpoint={`/api/t/${token}/signoff`} askName />
          </div>
        </Panel>

        {/* handover pack */}
        <Panel
          title={v.reportTitle}
          right={report?.mode ? <span className="font-mono text-[10px] text-slate-500">{MODE_LABEL[report.mode]}</span> : <span className="font-mono text-[10px] text-slate-400">Gemini Managed Agents</span>}
        >
          <div className="grid gap-4 p-4 md:grid-cols-[280px_1fr]">
            <div className="space-y-2">
              <button
                onClick={generate}
                disabled={starting || report?.status === "running"}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-[13px] font-bold text-white transition hover:bg-slate-800 disabled:opacity-60"
              >
                {starting || report?.status === "running" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4 text-amber-400" />}
                Generate {v.reportTitle}
              </button>
              <p className="text-[11.5px] leading-relaxed text-slate-500">
                Runs <span className="font-mono">{state.platform.managedAgent}</span> to write the narrative over the event log, with evidence SHA-256 fingerprints and Ops-entered figures, and saves a print-ready record to {state.platform.storageMode === "gcp" ? "Cloud Storage" : "local storage"}. Falls back to Gemini synthesis or a deterministic template.
              </p>
              {report?.status === "completed" && report.htmlKey && (
                <div className="flex gap-2">
                  <a href={mediaUrl(report.htmlKey)} target="_blank" className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[12px] font-semibold text-emerald-800">
                    <FileCheck2 className="h-4 w-4" /> Open report
                  </a>
                  <button
                    onClick={() => {
                      const w = window.open(mediaUrl(report.htmlKey));
                      w?.addEventListener("load", () => w.print());
                    }}
                    className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-[12px] font-semibold text-slate-700"
                  >
                    <Printer className="h-4 w-4" /> PDF
                  </button>
                </div>
              )}
              {report?.summary && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <Stat k="Open items" v={report.summary.open} c="text-amber-600" small />
                  <Stat k="Ops costs" v={money(report.summary.currency, report.summary.costTotal)} c="text-slate-800" small />
                </div>
              )}
            </div>
            <div className="min-h-[120px] rounded-lg border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] text-slate-300">
              {!report && <div className="text-slate-500">Steps timeline appears here: Reasoning → Remote Sandbox → Deterministic schedule → Final record.</div>}
              <ol className="space-y-1.5">
                {report?.steps.map((s) => {
                  const Icon = STEP_ICON[s.kind] ?? Info;
                  return (
                    <li key={s.id} className="ticker-row grid grid-cols-[auto_1fr_auto] gap-2">
                      <Icon className={cx("mt-0.5 h-3.5 w-3.5", s.kind === "fallback" ? "text-amber-400" : s.kind === "report" ? "text-emerald-400" : "text-sky-400")} />
                      <div className="min-w-0">
                        <div className="text-slate-100">{s.title}</div>
                        {s.detail && <div className="line-clamp-3 whitespace-pre-wrap break-words text-slate-500">{s.detail}</div>}
                      </div>
                      <span className="text-slate-600">{hhmmss(s.at)}</span>
                    </li>
                  );
                })}
                {report?.status === "running" && (
                  <li className="flex items-center gap-2 text-amber-300">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> working…
                  </li>
                )}
              </ol>
            </div>
          </div>
        </Panel>

        {/* snags */}
        <div>
          <h2 className="mb-2 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">Live {v.findings.toLowerCase()} register</h2>
          <div className="space-y-3">
            {[...findings].reverse().map((f) => (
              <FindingCard key={f.id} finding={f} inspection={insp} mode="client" comments={thread(f.id)} postComment={post(f.id)} />
            ))}
            {!findings.length && <div className="rounded-xl border border-dashed border-slate-300 bg-white/70 p-8 text-center font-mono text-[12px] text-slate-400">Nothing recorded yet.</div>}
          </div>
        </div>
      </main>
    </div>
  );
}

function Stat({ k, v, c, small }: { k: string; v: any; c: string; small?: boolean }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
      <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">{k}</div>
      <div className={cx("font-bold", small ? "text-base" : "text-2xl", c)}>{v}</div>
    </div>
  );
}
