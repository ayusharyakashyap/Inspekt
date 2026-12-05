import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Loader2 } from "lucide-react";
import type { Platform, SeverityDef, Tone } from "../lib/types";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** Wordmark. The mark is a tapping-rod head over a tile corner. */
export function Logo({ dark = false, small = false }: { dark?: boolean; small?: boolean }) {
  return (
    <div className="flex items-center gap-2 select-none">
      <svg viewBox="0 0 24 24" className={small ? "h-5 w-5" : "h-6 w-6"} aria-hidden>
        <rect x="1" y="1" width="22" height="22" rx="5" fill={dark ? "#F4F4F5" : "#18181B"} />
        <path d="M6 7h6M6 7v6" stroke={dark ? "#111315" : "#F7F6F2"} strokeWidth="2" strokeLinecap="round" />
        <circle cx="15.5" cy="15.5" r="3" fill="#F59E0B" />
      </svg>
      <span className={cx("font-semibold tracking-tight", small ? "text-[15px]" : "text-base", dark ? "text-field-ink" : "text-ink")}>Inspekt</span>
    </div>
  );
}

const SEV: Record<Tone, string> = {
  critical: "bg-crit-tint text-crit-ink border-[#f3c9c4]",
  major: "bg-attn-tint text-attn-ink border-[#f1d9a8]",
  minor: "bg-band text-ink-2 border-line-strong",
  cosmetic: "bg-surface text-ink-2 border-line",
};
/** Severity chip. Label and colour come from the template's severity definition. */
export function SeverityBadge({ sev, pending = "Reviewing" }: { sev: SeverityDef | null; pending?: string }) {
  return (
    <span title={sev?.description} className={cx("inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-xs font-medium", sev ? SEV[sev.tone] : "border-line bg-band text-ink-2")}>
      {sev?.label ?? pending}
    </span>
  );
}

type PillTone = "neutral" | "attn" | "ok" | "crit" | "dark" | "slate" | "amber" | "emerald" | "red" | "sky";
export function Pill({ children, tone = "neutral", className }: { children: ReactNode; tone?: PillTone; className?: string }) {
  const t: Record<PillTone, string> = {
    neutral: "bg-surface text-ink-2 border-line",
    attn: "bg-attn-tint text-attn-ink border-[#f1d9a8]",
    ok: "bg-ok-tint text-ok-ink border-[#bfe3cf]",
    crit: "bg-crit-tint text-crit-ink border-[#f3c9c4]",
    dark: "bg-white/5 text-field-ink-2 border-white/10",
    slate: "bg-surface text-ink-2 border-line",
    amber: "bg-attn-tint text-attn-ink border-[#f1d9a8]",
    emerald: "bg-ok-tint text-ok-ink border-[#bfe3cf]",
    red: "bg-crit-tint text-crit-ink border-[#f3c9c4]",
    sky: "bg-band text-ink-2 border-line-strong",
  };
  return <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium", t[tone], className)}>{children}</span>;
}

/** Small connection indicator: a dot plus a word, never a backend name. */
export function LiveDot({ connected, dark, label }: { connected: boolean; dark?: boolean; label?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 text-xs", dark ? "text-field-ink-2" : "text-ink-2")} title={connected ? "Receiving live updates" : "Reconnecting…"}>
      <span className={cx("h-2 w-2 rounded-full", connected ? "bg-ok" : "bg-attn-fill")} />
      {label ?? (connected ? "Live" : "Reconnecting")}
    </span>
  );
}

type BtnVariant = "primary" | "secondary" | "ghost" | "go" | "warn";
export function Button({ variant = "secondary", size = "md", loading, children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: "sm" | "md" | "lg"; loading?: boolean }) {
  const v: Record<BtnVariant, string> = {
    primary: "bg-ink text-white hover:bg-[#2a2a2e] border-transparent",
    secondary: "bg-surface text-ink border-line-strong hover:border-ink-3 hover:bg-[#fbfaf7]",
    ghost: "bg-transparent text-ink-2 border-transparent hover:bg-band hover:text-ink",
    go: "bg-ok-ink text-white border-transparent hover:bg-[#065f46]",
    warn: "bg-attn-fill text-ink border-transparent hover:bg-[#e8930a]",
  };
  const s = { sm: "h-8 px-2.5 text-xs gap-1.5", md: "h-9 px-3.5 text-sm gap-2", lg: "h-11 px-4 text-sm gap-2" }[size];
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={cx("inline-flex items-center justify-center rounded-lg border font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50", v[variant], s, className)}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
}

export function Panel({ title, right, children, className, padded }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; padded?: boolean }) {
  return (
    <section className={cx("rounded-xl border border-line bg-surface", className)}>
      {title && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          {right}
        </header>
      )}
      <div className={padded ? "p-4" : undefined}>{children}</div>
    </section>
  );
}

/** Label / value pair used instead of nested boxed stat cards. */
export function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-xs text-ink-2">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium text-ink">{children}</dd>
    </div>
  );
}

/** System details for the Demo drawer only — never shown on user-facing surfaces. */
export function SystemInfo({ p }: { p?: Platform }) {
  if (!p) return null;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-ink-2">
      <dt>Storage</dt>
      <dd className="text-ink">{p.storage}</dd>
      <dt>AI</dt>
      <dd className="text-ink">{p.gemini ? "Connected" : "Offline — using local rules"}</dd>
      {p.gemini && (
        <>
          <dt>Models</dt>
          <dd className="font-mono text-ink">{p.liveModel} · {p.opsModel}</dd>
        </>
      )}
    </dl>
  );
}

/* Retired: backend/AI badges no longer appear on user-facing surfaces (see SystemInfo in the Demo drawer). */
export const GeminiBadge = (_: { p?: Platform; dark?: boolean }) => null;
export const StorageBadge = (_: { p?: Platform; dark?: boolean }) => null;
