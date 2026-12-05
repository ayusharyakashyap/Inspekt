import { useState } from "react";
import { CheckCircle2, Loader2, PenLine } from "lucide-react";
import { api, timeAgo } from "../lib/api";
import type { InspectionState, SignParty } from "../lib/types";
import { cx } from "./ui";

/**
 * Sign-off panel. Shows who has signed, and lets `party` sign: the exact statement, what is open right now,
 * an optional note, and a typed name on magic links. Placeholder UI — see docs/FRONTEND_HANDOFF.md §5c.
 */
export function SignOffPanel({ state, party, endpoint, askName, dark, narrow }: { state: InspectionState; party: SignParty | null; endpoint: string; askName?: boolean; dark?: boolean; narrow?: boolean }) {
  const insp = state.inspection;
  const v = insp.template.vocabulary;
  const label: Record<SignParty, string> = { worker: v.worker, client: v.client, ops: v.ops };
  const signoffs = insp.signoffs ?? [];
  const mine = party ? signoffs.find((s) => s.party === party) : null;
  const [name, setName] = useState(party ? insp.parties[party] : "");
  const [note, setNote] = useState("");
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cur = state.signoff.current;
  const parties: SignParty[] = ["worker", "client", "ops"];

  const sign = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api(endpoint, { json: { name: askName ? name : undefined, note: note || undefined } });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const muted = dark ? "text-slate-400" : "text-slate-500";
  return (
    <div className={cx("space-y-3 text-[13px]", dark ? "text-slate-100" : "text-slate-800")}>
      <div className={cx("grid gap-2", !narrow && "sm:grid-cols-3")}>
        {parties.map((p) => {
          const so = signoffs.find((s) => s.party === p);
          const required = state.signoff.required.includes(p);
          return (
            <div key={p} className={cx("rounded-lg border px-3 py-2", so ? (dark ? "border-emerald-500/40 bg-emerald-500/10" : "border-emerald-300 bg-emerald-50") : dark ? "border-white/10" : "border-slate-200")}>
              <div className={cx("font-mono text-[10px] uppercase tracking-wider", muted)}>{label[p]}{required ? "" : " · optional"}</div>
              {so ? (
                <>
                  <div className="flex items-center gap-1 font-semibold"><CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" /> {so.name}</div>
                  <div className={cx("font-mono text-[10px]", muted)}>{so.via === "seed" ? new Date(so.at).toLocaleDateString("en-SG") : timeAgo(so.at)} · {so.snapshot.open} open at signing</div>
                  {so.note && <div className="text-[11.5px] italic">“{so.note}”</div>}
                </>
              ) : (
                <div className={cx("text-[12px]", muted)}>Not signed</div>
              )}
            </div>
          );
        })}
      </div>

      {party && !mine && (
        <div className={cx("space-y-2 rounded-lg border p-3", dark ? "border-amber-400/40 bg-amber-500/10" : "border-amber-300 bg-amber-50/60")}>
          <p className="italic">“{state.signoff.statements[party]}”</p>
          <div className={cx("font-mono text-[11px]", muted)}>
            Right now: {cur.findings} {v.findings.toLowerCase()} · {cur.open} open{cur.openRefs.length ? ` (${cur.openRefs.join(", ")})` : ""}{cur.openConcerns ? ` · ${cur.openConcerns} open concern(s)` : ""} · {cur.evidenceItems} evidence file(s). This snapshot is saved with your signature.
          </div>
          {askName && <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your full name" className={cx("w-full rounded-md border px-2 py-1.5", dark ? "border-white/15 bg-white/5" : "border-slate-300 bg-white")} />}
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional), e.g. “Signed subject to SN-002 being fixed”" className={cx("w-full rounded-md border px-2 py-1.5", dark ? "border-white/15 bg-white/5" : "border-slate-300 bg-white")} />
          <label className="flex items-center gap-2 text-[12px]">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I agree to the statement above
          </label>
          <button disabled={!agree || busy || (askName && !name.trim())} onClick={sign} className={cx("flex items-center gap-1.5 rounded-lg px-3 py-2 font-bold disabled:opacity-40", dark ? "bg-amber-500 text-slate-950" : "bg-slate-900 text-white")}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <PenLine className="h-4 w-4" />} Sign as {label[party]}
          </button>
          {err && <div className="font-mono text-[11px] text-red-500">{err}</div>}
        </div>
      )}
      {insp.status === "completed" && <div className="font-mono text-[11px] text-emerald-600">Inspection completed: signed by {state.signoff.required.map((p) => label[p]).join(" and ")}.</div>}
    </div>
  );
}
