import { useState } from "react";
import { Camera, CheckCheck, FilePlus2, Loader2, MessageSquare, Send, Sparkles } from "lucide-react";
import { api, mediaUrl, shortHash, timeAgo } from "../lib/api";
import type { Comment, Concern, Inspection } from "../lib/types";
import { Pill, cx } from "./ui";

/** Placeholder UI — the redesign can restyle freely; data contract is in docs/FRONTEND_HANDOFF.md. */

const ROLE_CLS: Record<string, string> = {
  ops: "bg-slate-900 text-white",
  admin: "bg-slate-900 text-white",
  client: "bg-sky-100 text-sky-900",
  worker: "bg-amber-100 text-amber-900",
  system: "bg-slate-100 text-slate-500",
};

/** A comment thread on a finding or concern. `post` hides whether we're on a session or a magic link. */
export function CommentThread({ comments, post, placeholder = "Add a comment…", compact }: { comments: Comment[]; post?: (text: string) => Promise<unknown>; placeholder?: string; compact?: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(!compact || comments.length > 0);
  const submit = async () => {
    if (!post || !text.trim()) return;
    setBusy(true);
    try {
      await post(text.trim());
      setText("");
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <button onClick={() => setOpen(true)} className="flex items-center gap-1 font-mono text-[10.5px] text-slate-500 hover:text-slate-800">
        <MessageSquare className="h-3 w-3" /> Comment
      </button>
    );
  return (
    <div className="space-y-1.5">
      {comments.map((c) => (
        <div key={c.id} className="flex gap-2 text-[12px]">
          <span className={cx("h-fit shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase", ROLE_CLS[c.author.role])}>{c.author.role}</span>
          <div className="min-w-0">
            <span className="font-semibold text-slate-800">{c.author.name}</span>
            <span className="ml-1.5 font-mono text-[10px] text-slate-400">{timeAgo(c.createdAt)}</span>
            <div className="whitespace-pre-wrap text-slate-700">{c.text}</div>
          </div>
        </div>
      ))}
      {post && (
        <div className="flex gap-1.5">
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            placeholder={placeholder}
            className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1 text-[12px]"
          />
          <button onClick={submit} disabled={busy || !text.trim()} className="rounded-md bg-slate-900 px-2 py-1 text-white disabled:opacity-40">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
          </button>
        </div>
      )}
    </div>
  );
}

/** Client form: text, optional room and photo. `endpoint` = /api/t/:token/concerns or /api/inspections/:id/concerns. */
export function RaiseConcern({ inspection, endpoint }: { inspection: Inspection; endpoint: string }) {
  const [text, setText] = useState("");
  const [room, setRoom] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const v = inspection.template.vocabulary;
  const submit = async () => {
    if (text.trim().length < 2) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set("text", text.trim());
      if (room) fd.set("room", room);
      if (photo) fd.set("photo", photo);
      const r = await api<{ concern: Concern }>(endpoint, { method: "POST", body: fd });
      setText("");
      setPhoto(null);
      setMsg(`Sent as ${r.concern.ref}. ${v.ops} will reply here.`);
    } catch (e: any) {
      setMsg(`Failed: ${e.message}`);
    } finally {
      setBusy(false);
      setTimeout(() => setMsg(null), 5000);
    }
  };
  return (
    <div className="space-y-2 p-4">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder={`Spotted something? e.g. "The kitchen tap drips even when closed."`}
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px]"
      />
      <div className="flex flex-wrap items-center gap-2">
        <select value={room} onChange={(e) => setRoom(e.target.value)} className="rounded-md border border-slate-300 px-2 py-1.5 text-[12px]">
          <option value="">Room (optional)</option>
          {inspection.template.rooms.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
        </select>
        <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 px-2 py-1.5 text-[12px] text-slate-700">
          <Camera className="h-3.5 w-3.5" /> {photo ? photo.name.slice(0, 24) : "Add photo"}
          <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
        </label>
        <button onClick={submit} disabled={busy || text.trim().length < 2} className="ml-auto flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-40">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Send to {v.ops}
        </button>
      </div>
      {msg && <div className="font-mono text-[11px] text-emerald-700">{msg}</div>}
    </div>
  );
}

const STATUS: Record<Concern["status"], { label: string; tone: "amber" | "sky" | "emerald" | "slate" }> = {
  triaging: { label: "Received", tone: "slate" },
  open: { label: "Awaiting reply", tone: "amber" },
  responded: { label: "Replied", tone: "sky" },
  resolved: { label: "Resolved", tone: "emerald" },
};

const KIND: Record<string, string> = {
  duplicate: "Duplicate",
  known_condition: "Known condition",
  new_issue: "New issue",
  question: "Question",
};

function ConcernHeader({ c }: { c: Concern }) {
  const s = STATUS[c.status];
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="font-mono text-[11px] font-bold text-slate-900">{c.ref}</span>
      <Pill tone={s.tone}>{s.label}</Pill>
      {c.room && <Pill>{c.room}</Pill>}
      {c.linkedFindingRef && <Pill tone="red">Logged as {c.linkedFindingRef}</Pill>}
      <span className="ml-auto font-mono text-[10px] text-slate-400">{c.raisedBy.name} · {timeAgo(c.createdAt)}</span>
    </div>
  );
}

function ConcernBody({ c }: { c: Concern }) {
  const photo = c.evidence.find((e) => e.kind === "photo");
  return (
    <div className="flex gap-3">
      {photo && <img src={mediaUrl(photo.key)} title={`sha256 ${photo.sha256}`} className="h-16 w-20 shrink-0 rounded object-cover" />}
      <div className="min-w-0 text-[13px] text-slate-800">
        {c.text}
        {photo && <div className="font-mono text-[10px] text-slate-400">photo sha256 {shortHash(photo.sha256)}</div>}
      </div>
    </div>
  );
}

/** Client view of a concern: their text, status and the reply thread. */
export function ClientConcernCard({ c, comments, post }: { c: Concern; comments: Comment[]; post: (text: string) => Promise<unknown> }) {
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
      <ConcernHeader c={c} />
      <ConcernBody c={c} />
      <div className="border-t border-slate-100 pt-2">
        <CommentThread comments={comments} post={post} placeholder="Reply…" />
      </div>
    </div>
  );
}

/** Ops view: AI triage draft (editable), Send / Send & resolve / Convert to finding. */
export function OpsConcernCard({ c, comments, inspection }: { c: Concern; comments: Comment[]; inspection: Inspection }) {
  const v = inspection.template.vocabulary;
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const text = draft ?? c.triage?.suggestedReply ?? "";
  const aiDrafted = !!c.triage && (draft === null || draft === c.triage.suggestedReply);
  const base = `/api/inspections/${inspection.id}/concerns/${c.id}`;
  const run = async (key: string, f: () => Promise<unknown>) => {
    setBusy(key);
    setErr(null);
    try {
      await f();
      setDraft("");
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  };
  const respond = (resolve: boolean) => run(resolve ? "resolve" : "send", () => api(`${base}/respond`, { json: { text, aiDrafted, resolve } }));
  const t = c.triage;
  const done = c.status === "resolved";
  return (
    <div className={cx("space-y-2 rounded-xl border bg-white p-3", c.status === "open" ? "border-amber-300" : "border-slate-200")}>
      <ConcernHeader c={c} />
      <ConcernBody c={c} />
      {c.status === "triaging" && (
        <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-500"><Loader2 className="h-3 w-3 animate-spin" /> Triaging…</div>
      )}
      {t && (
        <div className="rounded-md border border-violet-200 bg-violet-50/60 px-2.5 py-1.5 text-[12px] text-violet-950">
          <div className="flex flex-wrap items-center gap-1.5 font-semibold">
            <Sparkles className="h-3.5 w-3.5" /> {KIND[t.kind]}
            {(t.relatedFindingRef || t.relatedKnownConditionId) && <span className="font-mono">→ {t.relatedFindingRef ?? t.relatedKnownConditionId}</span>}
            <span className="font-mono text-[10px] font-normal opacity-70">{t.confidence} · {t.mode === "gemini" ? t.model : "heuristic"} · Ops only</span>
          </div>
          <div>{t.summary}</div>
        </div>
      )}
      <CommentThread comments={comments} compact />
      {!done && (
        <div className="space-y-1.5 border-t border-slate-100 pt-2">
          <textarea value={text} onChange={(e) => setDraft(e.target.value)} rows={2} placeholder={`Reply to the ${v.client.toLowerCase()}…`} className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-[12px]" />
          <div className="flex flex-wrap gap-1.5">
            <button disabled={!!busy || !text.trim()} onClick={() => respond(false)} className="flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-[12px] font-semibold text-white disabled:opacity-40">
              {busy === "send" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Send
            </button>
            <button disabled={!!busy || !text.trim()} onClick={() => respond(true)} className="flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[12px] font-semibold text-emerald-800 disabled:opacity-40">
              {busy === "resolve" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck className="h-3.5 w-3.5" />} Send & resolve
            </button>
            {!c.linkedFindingId && (
              <button disabled={!!busy} onClick={() => run("convert", () => api(`${base}/convert`, { method: "POST" }))} className="flex items-center gap-1 rounded-md border border-red-300 bg-red-50 px-2.5 py-1 text-[12px] font-semibold text-red-800 disabled:opacity-40">
                {busy === "convert" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FilePlus2 className="h-3.5 w-3.5" />} Log as {v.finding.toLowerCase()}
              </button>
            )}
            {aiDrafted && text && <span className="self-center font-mono text-[10px] text-violet-600">AI draft — edit before sending</span>}
          </div>
          {err && <div className="font-mono text-[11px] text-red-600">{err}</div>}
        </div>
      )}
    </div>
  );
}
