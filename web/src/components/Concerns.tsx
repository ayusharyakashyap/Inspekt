import { useState } from "react";
import { Camera, CheckCheck, FilePlus2, MessageSquare, Send, Sparkles } from "lucide-react";
import { api, mediaUrl, shortHash, timeAgo } from "../lib/api";
import type { Comment, Concern, Inspection } from "../lib/types";
import { Button, Pill, cx } from "./ui";

/** Concern + comment-thread components, styled with the design tokens. Data contract: docs/FRONTEND_HANDOFF.md. */

const ROLE_CLS: Record<string, string> = {
  ops: "bg-ink text-white",
  admin: "bg-ink text-white",
  client: "bg-band text-ink",
  worker: "bg-attn-tint text-attn-ink",
  system: "bg-band text-ink-2",
};
const ROLE_LABEL: Record<string, string> = { ops: "Ops", admin: "Ops", client: "Client", worker: "Field", system: "Note" };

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
      <button onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-2 hover:text-ink">
        <MessageSquare className="h-3.5 w-3.5" /> Comment
      </button>
    );
  return (
    <div className="space-y-2">
      {comments.map((c) => (
        <div key={c.id} className="flex gap-2 text-sm">
          <span className={cx("h-fit shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium", ROLE_CLS[c.author.role])}>{ROLE_LABEL[c.author.role] ?? c.author.role}</span>
          <div className="min-w-0">
            <span className="font-medium text-ink">{c.author.name}</span>
            <span className="ml-1.5 text-xs text-ink-2">{timeAgo(c.createdAt)}</span>
            <p className="whitespace-pre-wrap leading-snug text-ink">{c.text}</p>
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
            className="h-8 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-2.5 text-sm focus:border-attn focus:outline-none"
          />
          <Button size="sm" variant="primary" onClick={submit} loading={busy} disabled={!text.trim()} aria-label="Send">
            {!busy && <Send className="h-3.5 w-3.5" />}
          </Button>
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
    <div className="space-y-2.5 p-4">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder={`Spotted something? For example: "The kitchen tap drips even when it's closed."`}
        className="w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm focus:border-attn focus:outline-none"
      />
      <div className="flex flex-wrap items-center gap-2">
        <select value={room} onChange={(e) => setRoom(e.target.value)} className="h-9 rounded-lg border border-line-strong bg-surface px-2 text-sm text-ink">
          <option value="">Room (optional)</option>
          {inspection.template.rooms.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
        </select>
        <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium text-ink hover:border-ink-3">
          <Camera className="h-4 w-4" /> {photo ? photo.name.slice(0, 24) : "Add photo"}
          <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
        </label>
        <Button variant="primary" onClick={submit} loading={busy} disabled={text.trim().length < 2} className="ml-auto">
          {!busy && <Send className="h-4 w-4" />} Send to {v.ops}
        </Button>
      </div>
      {msg && <p role="status" className="text-sm text-ok-ink">{msg}</p>}
    </div>
  );
}

const STATUS: Record<Concern["status"], { label: string; tone: "neutral" | "attn" | "ok" }> = {
  triaging: { label: "Received", tone: "neutral" },
  open: { label: "Awaiting reply", tone: "attn" },
  responded: { label: "Replied", tone: "neutral" },
  resolved: { label: "Resolved", tone: "ok" },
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
      <span className="font-mono text-sm font-medium text-ink">{c.ref}</span>
      <Pill tone={s.tone}>{s.label}</Pill>
      {c.room && <Pill>{c.room}</Pill>}
      {c.linkedFindingRef && <Pill tone="crit">Logged as {c.linkedFindingRef}</Pill>}
      <span className="ml-auto text-xs text-ink-2">{c.raisedBy.name} · {timeAgo(c.createdAt)}</span>
    </div>
  );
}

function ConcernBody({ c }: { c: Concern }) {
  const photo = c.evidence.find((e) => e.kind === "photo");
  return (
    <div className="flex gap-3">
      {photo && <img src={mediaUrl(photo.key)} alt="Client photo" title={`Fingerprint ${photo.sha256}`} className="h-16 w-20 shrink-0 rounded-lg object-cover" />}
      <div className="min-w-0 text-sm leading-snug text-ink">
        {c.text}
        {photo && <p className="mt-0.5 text-xs text-ink-2">Photo fingerprint <span className="font-mono text-ink">{shortHash(photo.sha256)}</span></p>}
      </div>
    </div>
  );
}

/** Client view of a concern: their text, status and the reply thread. */
export function ClientConcernCard({ c, comments, post }: { c: Concern; comments: Comment[]; post: (text: string) => Promise<unknown> }) {
  return (
    <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <ConcernHeader c={c} />
      <ConcernBody c={c} />
      <div className="border-t border-line pt-3">
        <CommentThread comments={comments} post={post} placeholder="Reply" />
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
    <div className={cx("space-y-3 rounded-xl border bg-surface p-4", c.status === "open" ? "border-[#f1d9a8]" : "border-line")}>
      <ConcernHeader c={c} />
      <ConcernBody c={c} />
      {c.status === "triaging" && <div className="skeleton h-10 rounded-lg" aria-label="Checking against the record" />}
      {t && (
        <div className="rounded-lg border border-line bg-band px-3 py-2 text-sm" title={t.mode === "gemini" ? `Suggested by ${t.model}` : "Suggested by local rules"}>
          <p className="flex flex-wrap items-center gap-1.5 font-medium text-ink">
            <Sparkles className="h-4 w-4 text-attn" /> Looks like: {KIND[t.kind].toLowerCase()}
            {(t.relatedFindingRef || t.relatedKnownConditionId) && <span className="font-mono">{t.relatedFindingRef ?? t.relatedKnownConditionId}</span>}
            <span className="text-xs font-normal text-ink-2">· {t.confidence} confidence · only you see this</span>
          </p>
          <p className="mt-0.5 text-ink-2">{t.summary}</p>
        </div>
      )}
      <CommentThread comments={comments} compact />
      {!done && (
        <div className="space-y-2 border-t border-line pt-3">
          <textarea value={text} onChange={(e) => setDraft(e.target.value)} rows={2} placeholder={`Reply to the ${v.client.toLowerCase()}`} className="w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm focus:border-attn focus:outline-none" />
          {aiDrafted && text && <p className="text-xs text-attn-ink">Suggested reply. Check and edit it before sending.</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" loading={busy === "send"} disabled={!!busy || !text.trim()} onClick={() => respond(false)}>
              {busy !== "send" && <Send className="h-3.5 w-3.5" />} Send
            </Button>
            <Button size="sm" variant="go" loading={busy === "resolve"} disabled={!!busy || !text.trim()} onClick={() => respond(true)}>
              {busy !== "resolve" && <CheckCheck className="h-3.5 w-3.5" />} Send and resolve
            </Button>
            {!c.linkedFindingId && (
              <Button size="sm" variant="secondary" loading={busy === "convert"} disabled={!!busy} onClick={() => run("convert", () => api(`${base}/convert`, { method: "POST" }))}>
                {busy !== "convert" && <FilePlus2 className="h-3.5 w-3.5" />} Log as {v.finding.toLowerCase()}
              </Button>
            )}
          </div>
          {err && <p className="text-sm text-crit-ink">{err}</p>}
        </div>
      )}
    </div>
  );
}
