import { useState } from "react";
import { useParams } from "react-router-dom";
import { FileText, Loader2, Printer, Brain, Terminal, Calculator, FileCheck2, CornerDownRight, Info, CheckCircle2, ShieldCheck } from "lucide-react";
import { useUnit } from "../lib/useUnit";
import { api, isEmbed, mediaUrl, sgd, hhmmss } from "../lib/api";
import type { Report } from "../lib/types";
import { SnagCard } from "../components/SnagCard";
import { GeminiBadge, Logo, Panel, Pill, StorageBadge, cx } from "../components/ui";

const STEP_ICON: Record<string, any> = { reasoning: Brain, sandbox: Terminal, math: Calculator, report: FileCheck2, fallback: CornerDownRight, info: Info };
const MODE_LABEL: Record<string, string> = {
  "managed-agent": "Gemini Managed Agent · remote sandbox",
  "neon-synthesis": "Gemini 4 Neon synthesis (fallback)",
  "deterministic-template": "Deterministic template (fallback)",
};

export default function UnitPage() {
  const { token = "" } = useParams();
  const embed = isEmbed();
  const { state, connected } = useUnit(`/api/t/${token}/state`, `token=${encodeURIComponent(token)}`);
  const [starting, setStarting] = useState(false);

  if (!state) return <div className="grid h-dvh place-items-center font-mono text-sm text-slate-400">{connected ? "Loading unit…" : "Connecting…"}</div>;
  const { unit, progress, snags, checks } = state;
  const report: Report | undefined = state.reports[0];
  const exposure = progress.totals.exposureSgd;
  const retention = Math.round(unit.contractSgd * 0.05);
  const openExposure = snags.filter((s) => s.decision?.type !== "FIX_ON_SITE").reduce((a, s) => a + (s.estimated_rectification_sgd ?? 0), 0);
  const holdback = Math.max(retention, Math.round(openExposure * 1.5));
  const meterMax = Math.max(holdback, retention * 1.6);

  const generate = async () => {
    setStarting(true);
    try {
      await api(`/api/t/${token}/handover`, { method: "POST" });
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
            <div className="text-[13px] font-semibold text-slate-900">Homeowner Live Portal</div>
            <div className="ml-auto flex flex-wrap gap-2">
              <GeminiBadge p={state.platform} />
              <StorageBadge p={state.platform} />
            </div>
          </div>
        </header>
      )}
      <main className={cx("mx-auto max-w-[1200px] space-y-4", embed ? "p-3" : "p-5")}>
        {/* hero */}
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="grid gap-4 p-4 md:grid-cols-[1fr_auto]">
            <div>
              <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-slate-400">Read-only · {unit.parties.homeowners}</div>
              <h1 className="mt-1 text-xl font-extrabold tracking-tight text-slate-900">{unit.name}</h1>
              <div className="text-[13px] text-slate-600">{unit.address}</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Pill>Inspector · {unit.parties.inspector}</Pill>
                <Pill>Main-Con · {unit.parties.mainCon}</Pill>
                {unit.activeRoom && <Pill tone="amber"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />Inspecting {unit.activeRoom}</Pill>}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center md:w-[360px]">
              <Stat k="Passed" v={progress.totals.checks} c="text-emerald-600" />
              <Stat k="Snags" v={progress.totals.snags} c="text-red-600" />
              <Stat k="Waived" v={progress.totals.waived} c="text-slate-600" />
            </div>
          </div>
          {/* retention meter */}
          <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-slate-500">SGD Rework / Retention Holdback Meter</div>
              <div className="font-mono text-[11px] text-slate-500">Contract {sgd(unit.contractSgd)} · 5% retention {sgd(retention)}</div>
            </div>
            <div className="relative mt-2 h-4 overflow-hidden rounded-full bg-slate-200">
              <div className="absolute inset-y-0 left-0 rounded-full bg-amber-400 transition-all duration-700" style={{ width: `${(holdback / meterMax) * 100}%` }} />
              <div className="absolute inset-y-0 left-0 rounded-full bg-red-500 transition-all duration-700" style={{ width: `${(exposure / meterMax) * 100}%` }} />
              <div className="absolute inset-y-[-2px] w-0.5 bg-slate-900" style={{ left: `${(retention / meterMax) * 100}%` }} title="5% retention" />
            </div>
            <div className="mt-1.5 flex flex-wrap gap-4 font-mono text-[11px]">
              <span className="text-red-600">■ Rework exposure {sgd(exposure)}</span>
              <span className="text-amber-600">■ Recommended holdback {sgd(holdback)}</span>
              <span className="text-emerald-700">Releasable now {sgd(unit.contractSgd - holdback)}</span>
            </div>
          </div>
        </section>

        {/* manifest */}
        <Panel title="Live room-by-room manifest" right={<span className="font-mono text-[10px] text-slate-400">from Ops spec manifest</span>}>
          <div className="grid gap-px bg-slate-200 sm:grid-cols-2 lg:grid-cols-4">
            {unit.rooms.map((r) => {
              const pr = progress.rooms.find((x) => x.room === r.name)!;
              const passed = checks.filter((c) => c.room === r.name && c.status === "pass");
              const waived = checks.filter((c) => c.room === r.name && c.status === "acknowledged_waiver");
              const active = unit.activeRoom === r.name;
              return (
                <div key={r.id} className={cx("bg-white p-3", active && "bg-amber-50/80")}>
                  <div className="flex items-center justify-between">
                    <div className="text-[13px] font-semibold text-slate-900">{r.name}</div>
                    <span className="font-mono text-[10.5px] text-slate-500">{pr?.pct ?? 0}%</span>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded bg-slate-100">
                    <div className={cx("h-full transition-all duration-700", pr?.snags ? "bg-gradient-to-r from-emerald-500 to-red-500" : "bg-emerald-500")} style={{ width: `${pr?.pct ?? 0}%` }} />
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-slate-400">{r.specCodes.join(" · ")}</div>
                  <ul className="mt-1.5 space-y-0.5">
                    {passed.slice(-3).map((c) => (
                      <li key={c.id} className="flex gap-1 text-[11px] text-emerald-700"><CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0" /><span className="line-clamp-1">{c.item}</span></li>
                    ))}
                    {waived.map((c) => (
                      <li key={c.id} className="flex gap-1 text-[11px] text-slate-500"><ShieldCheck className="mt-0.5 h-3 w-3 shrink-0" /><span className="line-clamp-1">{c.waiverId} waived</span></li>
                    ))}
                    {pr?.snags ? <li className="text-[11px] font-semibold text-red-600">{pr.snags} snag(s)</li> : null}
                  </ul>
                </div>
              );
            })}
          </div>
        </Panel>

        {/* handover pack */}
        <Panel
          title="Official BCA / DLP Handover Pack"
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
                Generate Official BCA / DLP Handover Pack
              </button>
              <p className="text-[11.5px] leading-relaxed text-slate-500">
                Runs <span className="font-mono">{state.platform.managedAgent}</span> in a remote sandbox to compute the trade SLA schedule and 5% retention holdback, then saves a print-ready report to {state.platform.storageMode === "gcp" ? "Cloud Storage" : "local storage"}. Falls back to Gemini 4 Neon or a deterministic template if the agent is slow.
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
                  <Stat k="Holdback" v={sgd(report.summary.holdback)} c="text-amber-600" small />
                  <Stat k="Releasable" v={sgd(report.summary.releasable)} c="text-emerald-600" small />
                </div>
              )}
            </div>
            <div className="min-h-[120px] rounded-lg border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] text-slate-300">
              {!report && <div className="text-slate-500">Steps timeline appears here: Reasoning → Remote Sandbox → SLA & retention math → Final report.</div>}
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
          <h2 className="mb-2 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">Live snag register</h2>
          <div className="space-y-3">
            {[...snags].reverse().map((s) => (
              <SnagCard key={s.id} snag={s} mode="owner" />
            ))}
            {!snags.length && <div className="rounded-xl border border-dashed border-slate-300 bg-white/70 p-8 text-center font-mono text-[12px] text-slate-400">No defects recorded yet.</div>}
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
