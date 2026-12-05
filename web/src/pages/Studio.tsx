import { useEffect, useState } from "react";
import { QrCode, RotateCcw, Loader2, X, CheckCircle2, ShieldCheck, ScanSearch, ExternalLink, Smartphone, HardHat, Home, Zap, Eye, Headphones, MessageSquareWarning } from "lucide-react";
import { useInspection } from "../lib/useInspection";
import { api } from "../lib/api";
import type { OrgSummary } from "../lib/types";
import { EventTicker } from "../components/EventTicker";
import { GeminiBadge, Logo, StorageBadge, cx } from "../components/ui";
import { UserMenu } from "../components/UserMenu";

interface Info {
  inspectionId: string; title: string; orgId: string; tokens: { worker: string; client: string };
  scenarios: { id: string; label: string; tone: "pass" | "known" | "finding" | "concern" }[];
  urls: { walk: string; ops: string; client: string };
}

const TONE_ICON = { pass: CheckCircle2, known: ShieldCheck, finding: ScanSearch, concern: MessageSquareWarning } as const;

/** Judge studio: worker phone, ops console and client portal for one inspection, side by side. */
export default function Studio() {
  const [inspectionId, setInspectionId] = useState(() => new URLSearchParams(location.search).get("inspection") ?? "skyterrace-88b-14-22");
  const { state, connected } = useInspection(`/api/inspections/${inspectionId}/state`, `role=studio&inspection=${encodeURIComponent(inspectionId)}`);
  const [info, setInfo] = useState<Info | null>(null);
  const [orgs, setOrgs] = useState<OrgSummary[]>([]);
  const [qr, setQr] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);

  useEffect(() => {
    void api<{ orgs: OrgSummary[] }>("/api/orgs").then((r) => setOrgs(r.orgs));
  }, []);
  useEffect(() => {
    setInfo(null);
    void api<Info>(`/api/demo/info?inspection=${encodeURIComponent(inspectionId)}`).then(setInfo);
    history.replaceState(null, "", `/?inspection=${encodeURIComponent(inspectionId)}`);
  }, [inspectionId]);

  const run = async (id: string) => {
    setBusy(id);
    try {
      await api(`/api/demo/${inspectionId}/simulate/${id}`, { method: "POST" });
    } finally {
      setBusy(null);
    }
  };
  const reset = async () => {
    if (!confirm("Reset this demo inspection? This clears its findings, checks, events and reports.")) return;
    setBusy("reset");
    await api(`/api/demo/reset?inspection=${encodeURIComponent(inspectionId)}`, { method: "POST" });
    setResetKey((k) => k + 1);
    setBusy(null);
  };
  const v = state?.inspection.template.vocabulary;

  const t = state?.telemetry ?? {};
  const isLocalhost = /localhost|127\.0\.0\.1/.test(location.host);

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-[#0B0F17] text-slate-100">
      {/* telemetry bar */}
      <header className="flex flex-wrap items-center gap-3 border-b border-white/10 px-4 py-2.5">
        <Logo dark />
        <div className="hidden font-mono text-[10.5px] leading-tight text-slate-500 lg:block">
          Speak & Show → Proactive Capture → Gemini → Ops Tap → Hear
          <div className="text-slate-400">{state?.inspection.template.name}</div>
        </div>
        <select value={inspectionId} onChange={(e) => setInspectionId(e.target.value)} className="rounded-lg border border-white/15 bg-[#0d1220] px-2 py-1.5 text-[12px] text-slate-200">
          {orgs.map((o) => (
            <optgroup key={o.id} label={o.name}>
              {o.inspections.map((i) => (
                <option key={i.id} value={i.id}>{i.title} ({i.status.replace("_", " ")})</option>
              ))}
            </optgroup>
          ))}
        </select>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Latency label="Live Tool" icon={Zap} v={t.liveTool} />
          <Latency label="Gemini Vision" icon={Eye} v={t.vision} />
          <Latency label="Earbud Steering" icon={Headphones} v={t.earbudSteering} />
          <div className="mx-1 h-5 w-px bg-white/10" />
          <GeminiBadge p={state?.platform} dark />
          <StorageBadge p={state?.platform} dark />
          <UserMenu dark />
          <span className={cx("h-2 w-2 rounded-full", connected ? "bg-emerald-400" : "bg-red-500")} title={connected ? "hub connected" : "reconnecting"} />
          <button onClick={() => setQr(true)} className="flex items-center gap-1.5 rounded-lg border border-white/15 px-2.5 py-1.5 text-[12px] font-semibold hover:bg-white/5">
            <QrCode className="h-4 w-4" /> Pair phone
          </button>
          <button onClick={reset} className="flex items-center gap-1.5 rounded-lg border border-white/15 px-2.5 py-1.5 text-[12px] font-semibold hover:bg-white/5">
            {busy === "reset" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />} Reset
          </button>
        </div>
      </header>

      {/* simulation bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-[#0d1220] px-4 py-2">
        <span className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-amber-400">Quick judge simulation</span>
        {info?.scenarios.map((s) => {
          const Icon = TONE_ICON[s.tone];
          return (
            <button
              key={s.id}
              disabled={!!busy}
              onClick={() => run(s.id)}
              className={cx(
                "flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-semibold transition active:scale-[0.97] disabled:opacity-50",
                s.tone === "pass" && "border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10",
                s.tone === "known" && "border-white/15 text-slate-300 hover:bg-white/5",
                s.tone === "finding" && "border-red-500/40 text-red-300 hover:bg-red-500/10",
                s.tone === "concern" && "border-sky-500/40 text-sky-300 hover:bg-sky-500/10",
              )}
            >
              {busy === s.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />}
              {s.label}
            </button>
          );
        })}
        {info && !info.scenarios.length && <span className="font-mono text-[11px] text-slate-500">No scripted scenarios for this inspection — use the phone.</span>}
        <span className="ml-auto hidden font-mono text-[10.5px] text-slate-500 xl:block">Same tools as the live agent · local sample photos · real Gemini when keyed</span>
      </div>

      {/* 3 panes */}
      {info && (
        <div key={resetKey} className="grid min-h-0 flex-1 grid-cols-1 gap-3 p-3 lg:grid-cols-[400px_minmax(0,1fr)_minmax(0,1fr)]">
          <Pane n={1} title={`${v?.worker ?? "Worker"} Phone + Live Eyes`} icon={Smartphone} href={info.urls.walk}>
            <div className="flex h-full items-start justify-center overflow-hidden bg-[#06080d] py-2">
              <div className="h-full max-h-[860px] w-[372px] overflow-hidden rounded-[34px] border-[6px] border-[#1d2433] shadow-2xl shadow-black">
                <iframe src={`/walk/${info.tokens.worker}?embed=1`} allow="microphone; camera; autoplay" className="h-full w-full" title="walk" />
              </div>
            </div>
          </Pane>
          <Pane n={2} title={`${v?.ops ?? "Ops"} Console`} icon={HardHat} href={info.urls.ops}>
            <iframe src={`/ops/${info.inspectionId}?embed=1`} className="h-full w-full bg-white" title="ops" />
          </Pane>
          <Pane n={3} title={`${v?.client ?? "Client"} Portal + Record`} icon={Home} href={info.urls.client}>
            <iframe src={`/client/${info.tokens.client}?embed=1`} className="h-full w-full bg-white" title="client" />
          </Pane>
        </div>
      )}

      {/* event ticker */}
      <div className="h-[132px] shrink-0 overflow-y-auto border-t border-white/10 bg-[#080b12]">
        <EventTicker events={state?.events ?? []} dark max={30} />
      </div>

      {qr && info && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" onClick={() => setQr(false)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 text-slate-900" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">Pair your phone</h3>
              <button onClick={() => setQr(false)}>
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-1 text-[13px] text-slate-600">Scan to open the field app with earbuds + Live Eyes.</p>
            <img src={`/api/qr?url=${encodeURIComponent(info.urls.walk)}`} className="mx-auto my-4 w-60" alt="QR to /walk" />
            <div className="break-all rounded-lg bg-slate-100 p-2 font-mono text-[11px]">{info.urls.walk}</div>
            {isLocalhost && <p className="mt-2 font-mono text-[11px] text-amber-700">You're on localhost — phones can't reach it. Use the Cloud Run URL (or set PUBLIC_BASE_URL). Mic/camera need HTTPS.</p>}
            <div className="mt-3 grid grid-cols-2 gap-2 text-[12px]">
              <a href={info.urls.ops} target="_blank" className="flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5">/ops <ExternalLink className="h-3 w-3" /></a>
              <a href={info.urls.client} target="_blank" className="flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5">/client <ExternalLink className="h-3 w-3" /></a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Latency({ label, v, icon: Icon }: { label: string; v?: { ms: number; note?: string }; icon: any }) {
  const ms = v?.ms;
  const tone = ms == null ? "text-slate-500" : ms < 1500 ? "text-emerald-300" : ms < 5000 ? "text-amber-300" : "text-red-300";
  return (
    <span title={v?.note} className="flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 font-mono text-[11px]">
      <Icon className="h-3.5 w-3.5 text-slate-400" />
      <span className="text-slate-400">{label}:</span>
      <span key={ms} className={cx("ticker-row tabular-nums font-semibold", tone)}>{ms == null ? "___" : `${ms}ms`}</span>
    </span>
  );
}

function Pane({ n, title, icon: Icon, href, children }: { n: number; title: string; icon: any; href: string; children: React.ReactNode }) {
  return (
    <section className="flex min-h-[520px] flex-col overflow-hidden rounded-xl border border-white/10 bg-[#0d1220] lg:min-h-0">
      <header className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
        <span className="grid h-5 w-5 place-items-center rounded bg-amber-500 font-mono text-[11px] font-bold text-slate-950">{n}</span>
        <Icon className="h-4 w-4 text-slate-400" />
        <span className="text-[12.5px] font-semibold">{title}</span>
        <a href={href} target="_blank" className="ml-auto text-slate-500 hover:text-white">
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </header>
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  );
}
