import { useState } from "react";
import { CheckCircle2, PenLine } from "lucide-react";
import { api, timeAgo } from "../lib/api";
import type { InspectionState, SignParty } from "../lib/types";
import { Button, cx } from "./ui";

/**
 * Sign-off. Shows who has signed, and lets `party` sign: the exact statement, what is open right now,
 * an optional note, and a typed name on magic links. `dark` = the field (Walk) palette.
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
      setErr(`Couldn't sign: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const ink = dark ? "text-field-ink" : "text-ink";
  const ink2 = dark ? "text-field-ink-2" : "text-ink-2";
  const input = cx("w-full rounded-lg border px-3 py-2 text-sm focus:outline-none", dark ? "border-white/10 bg-field-3 text-field-ink placeholder:text-field-ink-2 focus:border-attn-fill" : "border-line-strong bg-surface text-ink focus:border-attn");
  return (
    <div className={cx("space-y-3 text-sm", ink)}>
      <ul className={cx("grid gap-2", !narrow && "sm:grid-cols-3")}>
        {parties.map((p) => {
          const so = signoffs.find((s) => s.party === p);
          const required = state.signoff.required.includes(p);
          return (
            <li key={p} className={cx("rounded-lg border px-3 py-2", so ? (dark ? "border-ok/40 bg-ok/10" : "border-[#bfe3cf] bg-ok-tint") : dark ? "border-white/10" : "border-line")}>
              <p className={cx("text-xs", ink2)}>{label[p]}{required ? "" : " (optional)"}</p>
              {so ? (
                <>
                  <p className="flex items-center gap-1.5 font-medium"><CheckCircle2 className={cx("h-4 w-4", dark ? "text-ok" : "text-ok-ink")} /> {so.name}</p>
                  <p className={cx("text-xs", ink2)}>
                    {so.via === "seed" ? new Date(so.at).toLocaleDateString("en-SG") : timeAgo(so.at)} · {so.snapshot.open ? `${so.snapshot.open} open when signed` : "nothing open when signed"}
                  </p>
                  {so.note && <p className="mt-0.5 text-xs italic">“{so.note}”</p>}
                </>
              ) : (
                <p className={ink2}>Not signed yet</p>
              )}
            </li>
          );
        })}
      </ul>

      {party && !mine && (
        <div className={cx("space-y-2.5 rounded-lg border p-3", dark ? "border-attn-fill/40 bg-attn-fill/10" : "border-[#f1d9a8] bg-attn-tint")}>
          <p className="leading-relaxed">“{state.signoff.statements[party]}”</p>
          <p className={cx("text-xs", ink2)}>
            Right now: {cur.findings} {v.findings.toLowerCase()}, {cur.open} open{cur.openRefs.length ? ` (${cur.openRefs.join(", ")})` : ""}
            {cur.openConcerns ? `, ${cur.openConcerns} open concern${cur.openConcerns === 1 ? "" : "s"}` : ""}. This is saved with your signature.
          </p>
          {askName && <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your full name" aria-label="Your full name" className={input} />}
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={`Note (optional), for example: "Subject to ${cur.openRefs[0] ?? `${v.findingPrefix}-001`} being fixed"`} aria-label="Note" className={input} />
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="h-4 w-4 accent-[#047857]" /> I agree with the statement above
          </label>
          <Button variant={dark ? "warn" : "primary"} size={dark ? "lg" : "md"} loading={busy} disabled={!agree || (askName && !name.trim())} onClick={sign} className={dark ? "w-full" : undefined}>
            {!busy && <PenLine className="h-4 w-4" />} Sign as {label[party]}
          </Button>
          {err && <p className={dark ? "text-sm text-[#fca5a5]" : "text-sm text-crit-ink"}>{err}</p>}
        </div>
      )}
      {insp.status === "completed" && <p className={cx("text-sm", dark ? "text-ok" : "text-ok-ink")}>Inspection complete: signed by the {state.signoff.required.map((p) => label[p].toLowerCase()).join(" and the ")}.</p>}
    </div>
  );
}
