import type { ReactNode } from "react";
import { Cloud, HardDrive, Sparkles, CircleOff } from "lucide-react";
import type { Platform, SeverityDef, Tone } from "../lib/types";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export function Logo({ dark = false, small = false }: { dark?: boolean; small?: boolean }) {
  return (
    <div className="flex items-center gap-2 select-none">
      <svg viewBox="0 0 32 32" className={small ? "h-6 w-6" : "h-8 w-8"}>
        <rect width="32" height="32" rx="7" fill={dark ? "#F59E0B" : "#0B0F17"} />
        <path d="M8 9h7v2H10v5H8zM24 23h-7v-2h5v-5h2z" fill={dark ? "#0B0F17" : "#F59E0B"} />
        <circle cx="16" cy="16" r="3" fill="#EF4444" />
      </svg>
      <div className={cx("font-extrabold tracking-tight", small ? "text-base" : "text-lg", dark ? "text-white" : "text-slate-900")}>
        In<span className="text-amber-500">spekt</span>
      </div>
    </div>
  );
}

const SEV: Record<Tone, string> = {
  critical: "bg-red-500 text-white",
  major: "bg-amber-500 text-slate-950",
  minor: "bg-sky-500 text-white",
  cosmetic: "bg-slate-500 text-white",
};
/** Severity chip. Label and color come from the template's severity definition. */
export function SeverityBadge({ sev, pending = "ASSESSING" }: { sev: SeverityDef | null; pending?: string }) {
  return <span title={sev?.description} className={cx("rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider", sev ? SEV[sev.tone] : "bg-slate-200 text-slate-600")}>{sev?.label ?? pending}</span>;
}

export function Pill({ children, tone = "slate", mono = true, className }: { children: ReactNode; tone?: "slate" | "amber" | "emerald" | "red" | "dark" | "sky"; mono?: boolean; className?: string }) {
  const t = {
    slate: "bg-white text-slate-700 border-slate-300",
    amber: "bg-amber-50 text-amber-800 border-amber-300",
    emerald: "bg-emerald-50 text-emerald-800 border-emerald-300",
    red: "bg-red-50 text-red-700 border-red-300",
    sky: "bg-sky-50 text-sky-800 border-sky-300",
    dark: "bg-white/5 text-slate-200 border-white/15",
  }[tone];
  return <span className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] whitespace-nowrap", mono && "font-mono", t, className)}>{children}</span>;
}

export function StorageBadge({ p, dark }: { p?: Platform; dark?: boolean }) {
  if (!p) return null;
  const gcp = p.storageMode === "gcp";
  return (
    <span title={p.storageReason}>
      <Pill tone={dark ? "dark" : gcp ? "emerald" : "amber"}>
        {gcp ? <Cloud className="h-3.5 w-3.5" /> : <HardDrive className="h-3.5 w-3.5" />}
        {p.storage}
      </Pill>
    </span>
  );
}

export function GeminiBadge({ p, dark }: { p?: Platform; dark?: boolean }) {
  if (!p) return null;
  return (
    <span title={p.gemini ? `${p.liveModel} · ${p.opsModel} · ${p.managedAgent}` : "Set GEMINI_API_KEY to enable live Gemini calls"}>
      <Pill tone={dark ? "dark" : p.gemini ? "sky" : "red"}>
        {p.gemini ? <Sparkles className="h-3.5 w-3.5" /> : <CircleOff className="h-3.5 w-3.5" />}
        {p.gemini ? "Gemini · live" : "Gemini off · fallbacks"}
      </Pill>
    </span>
  );
}

export function Panel({ title, right, children, className }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("rounded-xl border border-slate-200 bg-white/90 shadow-[0_1px_0_rgba(15,23,42,0.04)] backdrop-blur", className)}>
      {title && (
        <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5">
          <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">{title}</h2>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}
