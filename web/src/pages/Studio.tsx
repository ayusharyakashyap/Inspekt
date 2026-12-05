import { useEffect, useRef, useState } from "react";
import { QrCode, RotateCcw, X, CheckCircle2, ShieldCheck, ScanSearch, ExternalLink, Smartphone, HardHat, Home, ChevronDown, FlaskConical, MessageSquareWarning } from "lucide-react";
import { useInspection } from "../lib/useInspection";
import { api } from "../lib/api";
import type { OrgSummary, Telemetry } from "../lib/types";
import { Button, LiveDot, Logo, SystemInfo, cx } from "../components/ui";
import { UserMenu } from "../components/UserMenu";

interface Info {
  inspectionId: string; title: string; orgId: string; tokens: { worker: string; client: string };
  scenarios: { id: string; label: string; tone: "pass" | "known" | "finding" | "concern" }[];
  urls: { walk: string; ops: string; client: string };
}

const TONE_ICON = { pass: CheckCircle2, known: ShieldCheck, finding: ScanSearch, concern: MessageSquareWarning } as const;
const TONE_COLOR = { pass: "text-ok", known: "text-ink-2", finding: "text-crit", concern: "text-attn-ink" } as const;

/** Multi-view workspace: the worker's phone, the ops console and the client portal for one inspection, side by side. */
export default function Studio() {
  const [inspectionId, setInspectionId] = useState(() => new URLSearchParams(location.search).get("inspection") ?? "skyterrace-88b-14-22");
  const { state, connected } = useInspection(`/api/inspections/${inspectionId}/state`, `role=studio&inspection=${encodeURIComponent(inspectionId)}`);
  const [info, setInfo] = useState<Info | null>(null);
  const [orgs, setOrgs] = useState<OrgSummary[]>([]);
  const [qr, setQr] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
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
    if (!confirm("Reset this inspection? All findings, checks and reports for it will be cleared.")) return;
    setBusy("reset");
    await api(`/api/demo/reset?inspection=${encodeURIComponent(inspectionId)}`, { method: "POST" });
    setResetKey((k) => k + 1);
    setBusy(null);
  };
  const v = state?.inspection.template.vocabulary;
  const insp = state?.inspection;

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-[#ECEAE4]">
      <header className="relative z-20 flex h-[52px] shrink-0 items-center gap-4 border-b border-line bg-surface px-4">
        <Logo small />
        <span className="h-5 w-px bg-line" />
        <label className="relative flex min-w-0 items-center">
          <span className="sr-only">Inspection</span>
          <select
            value={inspectionId}
            onChange={(e) => setInspectionId(e.target.value)}
            className="max-w-[440px] appearance-none truncate rounded-md bg-transparent py-1 pl-1 pr-6 text-sm font-semibold text-ink hover:bg-band focus:outline-none"
          >
            {orgs.map((o) => (
              <optgroup key={o.id} label={o.name}>
                {o.inspections.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.property.name} · {i.templateName}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-1 h-4 w-4 text-ink-2" />
        </label>
        {insp && <span className="hidden truncate text-sm text-ink-2 xl:block">{insp.property.address}</span>}

        <div className="ml-auto flex items-center gap-2">
          <LiveDot connected={connected} />
          <span className="mx-1 h-5 w-px bg-line" />
          <Button size="sm" onClick={() => setQr(true)}>
            <QrCode className="h-4 w-4" /> Pair phone
          </Button>
          <Button size="sm" variant="ghost" loading={busy === "reset"} onClick={reset}>
            {busy !== "reset" && <RotateCcw className="h-4 w-4" />} Reset
          </Button>
          <div className="relative">
            <Button size="sm" variant="ghost" aria-expanded={demoOpen} onClick={() => setDemoOpen((o) => !o)}>
              <FlaskConical className="h-4 w-4" /> Demo <ChevronDown className={cx("h-3.5 w-3.5 transition-transform", demoOpen && "rotate-180")} />
            </Button>
            {demoOpen && (
              <DemoMenu
                info={info}
                busy={busy}
                onRun={(id) => void run(id)}
                onClose={() => setDemoOpen(false)}
                platform={state?.platform}
                telemetry={state?.telemetry}
              />
            )}
          </div>
          <span className="mx-1 h-5 w-px bg-line" />
          <UserMenu />
        </div>
      </header>

      {info && (
        <div key={resetKey} className="grid min-h-0 flex-1 grid-cols-1 gap-3 p-3 lg:grid-cols-[392px_minmax(0,1fr)_minmax(0,1fr)]">
          <Pane title={v?.worker ?? "Inspector"} icon={Smartphone} href={info.urls.walk}>
            <div className="flex h-full items-start justify-center overflow-hidden bg-band py-3">
              <div className="h-full max-h-[860px] w-[364px] overflow-hidden rounded-[32px] border-[6px] border-[#26282c] bg-field shadow-[0_12px_32px_-12px_rgba(24,24,27,0.45)]">
                <iframe src={`/walk/${info.tokens.worker}?embed=1`} allow="microphone; camera; autoplay" className="h-full w-full" title={`${v?.worker ?? "Inspector"} app`} />
              </div>
            </div>
          </Pane>
          <Pane title={v?.ops ?? "Site Ops"} icon={HardHat} href={info.urls.ops}>
            <iframe src={`/ops/${info.inspectionId}?embed=1`} className="h-full w-full bg-canvas" title={`${v?.ops ?? "Ops"} console`} />
          </Pane>
          <Pane title={v?.client ?? "Homeowner"} icon={Home} href={info.urls.client}>
            <iframe src={`/client/${info.tokens.client}?embed=1`} className="h-full w-full bg-canvas" title={`${v?.client ?? "Client"} portal`} />
          </Pane>
        </div>
      )}

      {qr && info && <PairDialog url={info.urls.walk} urls={info.urls} worker={v?.worker ?? "inspector"} onClose={() => setQr(false)} />}
    </div>
  );
}

function DemoMenu({ info, busy, onRun, onClose, platform, telemetry }: { info: Info | null; busy: string | null; onRun: (id: string) => void; onClose: () => void; platform?: Parameters<typeof SystemInfo>[0]["p"]; telemetry?: Telemetry }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    setTimeout(() => document.addEventListener("mousedown", onDown));
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  const timings: [string, keyof Telemetry][] = [["Voice action", "liveTool"], ["Photo review", "vision"], ["Ops → earbuds", "earbudSteering"]];
  return (
    <div ref={ref} role="menu" className="enter absolute right-0 top-[calc(100%+8px)] w-[340px] rounded-xl border border-line bg-surface p-1.5 shadow-[0_16px_40px_-16px_rgba(24,24,27,0.35)]">
      <div className="px-2.5 pb-1 pt-2 text-xs font-medium text-ink-2">Run a scripted walkthrough step</div>
      {info?.scenarios.map((s) => {
        const Icon = TONE_ICON[s.tone];
        return (
          <button
            key={s.id}
            role="menuitem"
            disabled={!!busy}
            onClick={() => onRun(s.id)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-ink hover:bg-band disabled:opacity-50"
          >
            <Icon className={cx("h-4 w-4 shrink-0", TONE_COLOR[s.tone])} />
            <span className="flex-1">{s.label}</span>
            {busy === s.id && <span className="text-xs text-ink-2">Running…</span>}
          </button>
        );
      })}
      {info && !info.scenarios.length && <div className="px-2.5 py-2 text-sm text-ink-2">No scripted steps for this inspection. Use the phone instead.</div>}
      <div className="mx-2.5 my-1.5 border-t border-line" />
      <div className="space-y-2 px-2.5 pb-2 pt-1">
        <div className="text-xs font-medium text-ink-2">System</div>
        <SystemInfo p={platform} />
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-ink-2">
          {timings.map(([label, key]) => (
            <div key={key} className="contents">
              <dt>{label}</dt>
              <dd className="num font-mono text-ink">{telemetry?.[key] ? `${telemetry[key]!.ms} ms` : "None yet"}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

function PairDialog({ url, urls, worker, onClose }: { url: string; urls: Info["urls"]; worker: string; onClose: () => void }) {
  const isLocalhost = /localhost|127\.0\.0\.1/.test(location.host);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" onClick={onClose}>
      <div role="dialog" aria-labelledby="pair-title" className="enter w-full max-w-sm rounded-2xl border border-line bg-surface p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 id="pair-title" className="text-base font-semibold text-ink">Pair a phone</h3>
            <p className="mt-1 text-sm text-ink-2">Scan with the {worker.toLowerCase()}'s phone to open the walkthrough app.</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-md p-1 text-ink-2 hover:bg-band hover:text-ink">
            <X className="h-5 w-5" />
          </button>
        </div>
        <img src={`/api/qr?url=${encodeURIComponent(url)}`} className="mx-auto my-5 w-56" alt="QR code for the walkthrough app" />
        <div className="break-all rounded-lg bg-band px-3 py-2 font-mono text-xs text-ink">{url}</div>
        {isLocalhost && <p className="mt-3 text-xs text-attn-ink">Phones can't reach localhost. Open this page from the deployed URL to pair; the camera and microphone also need HTTPS.</p>}
        <div className="mt-4 grid grid-cols-2 gap-2">
          <a href={urls.ops} target="_blank" className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line-strong text-sm font-medium text-ink hover:bg-band">
            Ops console <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <a href={urls.client} target="_blank" className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line-strong text-sm font-medium text-ink hover:bg-band">
            Client portal <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>
    </div>
  );
}

function Pane({ title, icon: Icon, href, children }: { title: string; icon: any; href: string; children: React.ReactNode }) {
  return (
    <section className="flex min-h-[560px] flex-col overflow-hidden rounded-xl border border-line bg-surface lg:min-h-0">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <Icon className="h-4 w-4 text-ink-2" />
        <span className="text-sm font-semibold text-ink">{title}</span>
        <a href={href} target="_blank" aria-label={`Open ${title} in a new tab`} className="ml-auto rounded-md p-1 text-ink-2 hover:bg-band hover:text-ink">
          <ExternalLink className="h-4 w-4" />
        </a>
      </header>
      <div className="min-h-0 flex-1">{children}</div>
    </section>
  );
}
