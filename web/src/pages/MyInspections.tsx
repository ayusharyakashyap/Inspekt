import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { InspectionSummary } from "../lib/types";
import { Logo, Pill, cx } from "../components/ui";
import { UserMenu } from "../components/UserMenu";

const STATUS: Record<string, { label: string; tone: "attn" | "ok" | "neutral" }> = {
  in_progress: { label: "In progress", tone: "attn" },
  completed: { label: "Completed", tone: "ok" },
  scheduled: { label: "Scheduled", tone: "neutral" },
};

/** Home for field workers (/jobs) and clients (/me): the inspections assigned to them. */
export default function MyInspections() {
  const { me } = useAuth();
  const [list, setList] = useState<InspectionSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<{ inspections: InspectionSummary[] }>("/api/me/inspections")
      .then((r) => setList(r.inspections))
      .catch((e) => setErr(e.message));
  }, []);
  const worker = me?.user?.role === "worker";
  return (
    <div className="min-h-dvh bg-canvas">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex h-14 max-w-[880px] items-center gap-4 px-5">
          <Logo small />
          <div className="ml-auto">
            <UserMenu />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[880px] px-5 py-6">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">{worker ? "My jobs" : "My inspections"}</h1>
        {me?.org && <p className="mt-0.5 text-sm text-ink-2">{me.org.name}</p>}

        <div className="mt-5 overflow-hidden rounded-xl border border-line bg-surface">
          {!list && !err && (
            <div className="space-y-2 p-4">
              <div className="skeleton h-5 w-1/2 rounded" />
              <div className="skeleton h-4 w-3/4 rounded" />
            </div>
          )}
          {err && <p className="p-4 text-sm text-crit-ink">Couldn't load your inspections: {err}</p>}
          {list?.length === 0 && (
            <p className="px-4 py-8 text-center text-sm text-ink-2">
              {worker ? "No jobs are assigned to you yet. New walkthroughs show up here as soon as they're scheduled." : "Nothing here yet. Your inspection will appear once it's scheduled."}
            </p>
          )}
          {list?.map((i, idx) => {
            const st = STATUS[i.status] ?? STATUS.scheduled;
            return (
              <Link key={i.id} to={i.link ?? "#"} className={cx("group flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-[#fbfaf7]", idx > 0 && "border-t border-line")}>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-ink">{i.property.name}</div>
                  <div className="truncate text-sm text-ink-2">
                    {i.templateName} · {i.property.address}
                  </div>
                  <div className="num mt-1 text-xs text-ink-2">
                    {i.totals.checks} passed · {i.totals.findings} {i.vocabulary.findings.toLowerCase()}
                    {i.totals.open ? <span className="text-crit-ink"> · {i.totals.open} open</span> : null}
                  </div>
                </div>
                <Pill tone={st.tone}>{st.label}</Pill>
                <ArrowRight className="h-4 w-4 text-ink-2 transition-transform group-hover:translate-x-0.5" />
              </Link>
            );
          })}
        </div>
      </main>
    </div>
  );
}
