import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Loader2, HardHat, LayoutDashboard, Home, Crown } from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { Personas, Role, User } from "../lib/types";
import { Logo, Panel, cx } from "../components/ui";

const ROLE: Record<Role, { label: string; icon: any; tone: string; blurb: string }> = {
  admin: { label: "Judge", icon: Crown, tone: "border-amber-300 bg-amber-50 text-amber-900", blurb: "Studio across every org" },
  ops: { label: "Ops", icon: LayoutDashboard, tone: "border-slate-300 bg-slate-50 text-slate-900", blurb: "Monitor findings, decide, set costs" },
  worker: { label: "Field", icon: HardHat, tone: "border-sky-300 bg-sky-50 text-sky-900", blurb: "Hands-free walkthrough" },
  client: { label: "Client", icon: Home, tone: "border-emerald-300 bg-emerald-50 text-emerald-900", blurb: "See findings & records" },
};

/** One-click demo accounts. Placeholder UI — keep the calls, restyle freely. */
export default function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [personas, setPersonas] = useState<Personas | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api<Personas>("/api/auth/personas").then(setPersonas).catch((e) => setErr(e.message));
  }, []);

  const go = async (u: User) => {
    setBusy(u.id);
    try {
      const home = await login(u.id);
      const next = params.get("next");
      nav(next && next !== "/login" ? next : home, { replace: true });
    } catch (e: any) {
      setErr(e.message);
      setBusy(null);
    }
  };

  const Card = ({ u }: { u: User }) => {
    const r = ROLE[u.role];
    return (
      <button onClick={() => go(u)} disabled={!!busy} className={cx("flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition hover:shadow-sm active:scale-[0.99]", r.tone)}>
        {busy === u.id ? <Loader2 className="h-5 w-5 animate-spin" /> : <r.icon className="h-5 w-5 shrink-0" />}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-semibold">{u.name}</div>
          <div className="truncate font-mono text-[10.5px] opacity-70">{u.title}</div>
        </div>
        <span className="rounded-full bg-white/70 px-2 py-0.5 font-mono text-[10px]">{r.label}</span>
      </button>
    );
  };

  return (
    <div className="blueprint min-h-dvh">
      <main className="mx-auto max-w-[1100px] space-y-5 p-6">
        <div className="flex items-center justify-between">
          <Logo />
          <span className="font-mono text-[11px] text-slate-500">Demo login · pick who you are</span>
        </div>
        {err && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 font-mono text-[12px] text-red-700">{err}</div>}
        {personas?.admin.map((u) => <Card key={u.id} u={u} />)}
        <div className="grid gap-4 md:grid-cols-3">
          {personas?.orgs.map((o) => (
            <Panel key={o.id} title={o.name}>
              <div className="space-y-2 p-3">
                {o.users.map((u) => <Card key={u.id} u={u} />)}
              </div>
            </Panel>
          ))}
        </div>
        <p className="font-mono text-[11px] text-slate-500">
          Field workers and clients can also open magic links (/walk/…, /client/…) without logging in — each link is scoped to one inspection.
        </p>
      </main>
    </div>
  );
}
