import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Loader2, HardHat, LayoutDashboard, Home, Columns3, ArrowRight } from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { Personas, Role, User } from "../lib/types";
import { Logo, cx } from "../components/ui";

const ROLE: Record<Role, { label: string; icon: any; blurb: string }> = {
  admin: { label: "Workspace", icon: Columns3, blurb: "All three views side by side, for every company" },
  ops: { label: "Ops", icon: LayoutDashboard, blurb: "Review findings, decide, set costs" },
  worker: { label: "Field", icon: HardHat, blurb: "Walk the unit hands-free" },
  client: { label: "Client", icon: Home, blurb: "Follow progress and get the record" },
};

/** Demo sign-in: pick an account. Keeps the auth calls; one list per company. */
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
    setErr(null);
    try {
      const home = await login(u.id);
      const next = params.get("next");
      nav(next && next !== "/login" ? next : home, { replace: true });
    } catch (e: any) {
      setErr(`Couldn't sign in as ${u.name}: ${e.message}`);
      setBusy(null);
    }
  };

  const Row = ({ u, first }: { u: User; first: boolean }) => {
    const r = ROLE[u.role];
    return (
      <button
        onClick={() => go(u)}
        disabled={!!busy}
        className={cx("group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[#fbfaf7] disabled:opacity-60", !first && "border-t border-line")}
      >
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-band text-ink">
          {busy === u.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <r.icon className="h-4 w-4" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-ink">{u.name}</span>
          <span className="block truncate text-xs text-ink-2">{u.title}</span>
        </span>
        <span className="hidden text-xs text-ink-2 sm:block">{r.label}</span>
        <ArrowRight className="h-4 w-4 text-ink-2 transition-transform group-hover:translate-x-0.5" />
      </button>
    );
  };

  return (
    <div className="min-h-dvh bg-canvas">
      <main className="mx-auto max-w-[1040px] px-5 py-10">
        <Logo />
        <h1 className="mt-8 text-2xl font-semibold tracking-tight text-ink">Sign in</h1>
        <p className="mt-1 max-w-[60ch] text-sm text-ink-2 [text-wrap:pretty]">
          Choose an account to continue. Inspectors and clients can also open the link they were sent, which works without signing in and only shows their own inspection.
        </p>
        {err && <p role="alert" className="mt-4 text-sm text-crit-ink">{err}</p>}

        {!personas && !err && (
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {[0, 1, 2].map((i) => <div key={i} className="skeleton h-48 rounded-xl" />)}
          </div>
        )}

        {!!personas?.admin.length && (
          <section className="mt-6">
            <h2 className="mb-2 text-sm font-semibold text-ink">Demo workspace</h2>
            <div className="overflow-hidden rounded-xl border border-line bg-surface md:max-w-[calc((100%-2rem)/3)]">
              {personas.admin.map((u, i) => <Row key={u.id} u={u} first={i === 0} />)}
            </div>
          </section>
        )}

        <div className="mt-6 grid gap-6 md:grid-cols-3">
          {personas?.orgs.map((o) => (
            <section key={o.id}>
              <h2 className="mb-2 text-sm font-semibold text-ink">{o.name}</h2>
              <div className="overflow-hidden rounded-xl border border-line bg-surface">
                {o.users.map((u, i) => <Row key={u.id} u={u} first={i === 0} />)}
              </div>
            </section>
          ))}
        </div>
      </main>
    </div>
  );
}
