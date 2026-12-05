import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { InspectionSummary } from "../lib/types";
import { Logo, Panel, Pill } from "../components/ui";
import { UserMenu } from "../components/UserMenu";

/** Home for field workers (/jobs) and clients (/me): the inspections assigned to them. */
export default function MyInspections() {
  const { me } = useAuth();
  const [list, setList] = useState<InspectionSummary[] | null>(null);
  useEffect(() => {
    void api<{ inspections: InspectionSummary[] }>("/api/me/inspections").then((r) => setList(r.inspections));
  }, []);
  const worker = me?.user?.role === "worker";
  return (
    <div className="blueprint min-h-dvh">
      <header className="border-b border-slate-200 bg-white/85 px-5 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-[900px] items-center gap-3">
          <Logo />
          <div className="text-[13px] font-semibold text-slate-900">{worker ? "My jobs" : "My inspections"}</div>
          <div className="ml-auto"><UserMenu /></div>
        </div>
      </header>
      <main className="mx-auto max-w-[900px] p-5">
        <Panel title={me?.org?.name ?? ""}>
          <div className="divide-y divide-slate-100">
            {!list && <div className="p-4 font-mono text-sm text-slate-400">Loading…</div>}
            {list?.length === 0 && <div className="p-4 font-mono text-sm text-slate-400">Nothing assigned to you.</div>}
            {list?.map((i) => (
              <Link key={i.id} to={i.link ?? "#"} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50">
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-semibold text-slate-900">{i.title}</div>
                  <div className="truncate font-mono text-[11px] text-slate-500">{i.templateName} · {i.property.address}</div>
                  <div className="mt-1 font-mono text-[11px] text-slate-500">
                    {i.totals.findings} {i.vocabulary.findings.toLowerCase()} · {i.totals.open} open · {i.totals.checks} checks passed
                  </div>
                </div>
                <Pill tone={i.status === "in_progress" ? "amber" : i.status === "completed" ? "emerald" : "slate"}>{i.status.replace("_", " ")}</Pill>
                <ChevronRight className="h-4 w-4 text-slate-400" />
              </Link>
            ))}
          </div>
        </Panel>
      </main>
    </div>
  );
}
