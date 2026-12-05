import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { Mic, MicOff, Eye, EyeOff, Camera, Radio, Headphones, Loader2, Send, Wrench, CheckCircle2, AlertTriangle, PenLine, X } from "lucide-react";
import { useInspection } from "../lib/useInspection";
import { wsUrl, isEmbed } from "../lib/api";
import { MicStreamer, PcmPlayer, speak, startRecognition } from "../lib/audio";
import { LiveEyes } from "../lib/camera";
import { Logo, cx } from "../components/ui";
import { SignOffPanel } from "../components/SignOff";

type Line = { id: number; role: "user" | "model" | "tool" | "sys"; text: string; open?: boolean };
type Mode = "offline" | "connecting" | "gemini-live" | "local-intent";

let lineId = 0;

export default function Walk() {
  const { token = "" } = useParams();
  const embed = isEmbed();
  const [started, setStarted] = useState(false);
  const [mode, setMode] = useState<Mode>("offline");
  const [modeReason, setModeReason] = useState("");
  const [muted, setMuted] = useState(false);
  const [eyes, setEyes] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [steer, setSteer] = useState<{ text: string; at: number } | null>(null);
  const [captureFor, setCaptureFor] = useState<{ findingId: string; reason: string } | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [lastShot, setLastShot] = useState<string | null>(null);
  const [cmd, setCmd] = useState("");
  const [signing, setSigning] = useState(false);
  const [level, setLevel] = useState(0);
  const [interim, setInterim] = useState("");

  const liveWs = useRef<WebSocket | null>(null);
  const mic = useRef<MicStreamer | null>(null);
  const rec = useRef<ReturnType<typeof startRecognition>>(null);
  const player = useRef<PcmPlayer | null>(null);
  const cam = useRef<LiveEyes | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const modeRef = useRef<Mode>("offline");
  const mutedRef = useRef(false);
  const eyesRef = useRef(false);
  const pendingSteerAck = useRef<string | null>(null);
  const lastUserText = useRef("");
  modeRef.current = mode;
  mutedRef.current = muted;
  eyesRef.current = eyes;

  const push = useCallback((role: Line["role"], text: string, merge = false) => {
    setLines((ls) => {
      const last = ls[ls.length - 1];
      if (merge && last && last.role === role && last.open) return [...ls.slice(0, -1), { ...last, text: last.text + text }];
      return [...ls.slice(-40), { id: ++lineId, role, text, open: merge }];
    });
  }, []);
  const closeLines = () => setLines((ls) => ls.map((l) => (l.open ? { ...l, open: false } : l)));

  /* ------------------------------ capture ------------------------------- */

  const upload = useCallback(
    async (findingId: string | null, photo: Blob, clip: Blob | null) => {
      setUploading(findingId ? "Uploading photo + clip…" : "Quick Snap uploading…");
      setLastShot(URL.createObjectURL(photo));
      const fd = new FormData();
      fd.append("photo", photo, "photo.jpg");
      if (clip) fd.append("clip", clip, clip.type.includes("mp4") ? "clip.mp4" : "clip.webm");
      try {
        let url = `/api/t/${token}/findings/${findingId}/evidence`;
        if (!findingId) {
          url = `/api/t/${token}/quick-snap`;
          fd.append("transcript", lastUserText.current || "Quick Snap — flagged by worker");
        }
        const r = await fetch(url, { method: "POST", body: fd });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error);
        const ev = j.finding?.evidence?.at(-1);
        push("sys", j.known ? `Pre-existing: ${j.known_condition_id}` : `Evidence → ${j.finding?.ref ?? ""} stored${clip ? " (photo + 5s clip)" : ""}${ev ? ` · sha256 ${ev.sha256.slice(0, 10)}…` : ""}`);
        if (j.known && j.say) void speak(j.say);
      } catch (e: any) {
        push("sys", `Upload failed: ${e.message} — retry Quick Snap`);
        void speak("Upload failed. Please snap again.");
      } finally {
        setUploading(null);
        setCaptureFor(null);
      }
    },
    [token, push],
  );

  const captureFromCamera = useCallback(
    async (findingId: string | null) => {
      if (!cam.current?.stream || !video.current) return false;
      const [still, clip] = await Promise.all([cam.current.hdStill(video.current), cam.current.ring?.grab() ?? Promise.resolve(null)]);
      if (!still) return false;
      await upload(findingId, still, clip);
      return true;
    },
    [upload],
  );

  const onCaptureRequest = useCallback(
    async (findingId: string, reason: string) => {
      push("sys", `📸 Capture requested: ${reason}`);
      if (eyesRef.current && (await captureFromCamera(findingId))) return;
      setCaptureFor({ findingId, reason }); // needs a user tap on mobile to open the camera
    },
    [captureFromCamera, push],
  );

  /* ------------------------------ hub feed ------------------------------ */

  const { state, connected } = useInspection(`/api/t/${token}/state`, `token=${encodeURIComponent(token)}`, (m, send) => {
    if (m.type === "capture_request") void onCaptureRequest(m.findingId, m.reason);
    if (m.type === "steer") {
      setSteer({ text: m.text, at: Date.now() });
      push("sys", `OPS → ${m.text}`);
      const live = m.viaLive && modeRef.current === "gemini-live" && !mutedRef.current;
      if (live) {
        pendingSteerAck.current = m.id;
        setTimeout(() => {
          if (pendingSteerAck.current === m.id) {
            pendingSteerAck.current = null;
            void speak(m.text).then(() => send({ type: "steer_ack", id: m.id, kind: "heard" }));
          }
        }, 3500);
      } else {
        void speak(m.text).then((ok) => send({ type: "steer_ack", id: m.id, kind: ok ? "heard" : "received" }));
      }
      ackRef.current = (id: string) => send({ type: "steer_ack", id, kind: "heard" });
    }
    if (m.type === "sim_utterance") {
      push(m.role === "user" ? "user" : "model", m.text);
      if (m.role === "model" && modeRef.current !== "gemini-live") void speak(m.text);
    }
  });
  const ackRef = useRef<(id: string) => void>(() => undefined);

  /* ----------------------------- live socket ---------------------------- */

  const startMicFor = useCallback(
    async (m: Mode) => {
      mic.current?.stop();
      mic.current = null;
      rec.current?.stop();
      rec.current = null;
      if (m === "gemini-live") {
        mic.current = new MicStreamer((b64) => liveWs.current?.readyState === 1 && liveWs.current.send(JSON.stringify({ type: "audio", data: b64 })));
        mic.current.muted = mutedRef.current;
        await mic.current.start();
      } else if (m === "local-intent" && !mutedRef.current) {
        rec.current = startRecognition(
          (t) => {
            setInterim("");
            if (!t) return;
            lastUserText.current = t;
            if (/look at this/i.test(t)) void toggleEyes(true);
            liveWs.current?.send(JSON.stringify({ type: "text", text: t }));
          },
          (t) => setInterim(t),
        );
        if (!rec.current) push("sys", "Browser speech recognition unavailable — use the command bar or simulation.");
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [push],
  );

  const connectLive = useCallback(() => {
    const ws = new WebSocket(wsUrl(`/ws/live?token=${encodeURIComponent(token)}`));
    liveWs.current = ws;
    setMode("connecting");
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      switch (m.type) {
        case "status":
          setMode(m.mode);
          setModeReason(m.reason ?? m.model ?? "");
          if (m.mode !== "connecting") void startMicFor(m.mode);
          push("sys", m.mode === "gemini-live" ? `Connected · ${m.model} · proactive audio + video` : m.mode === "local-intent" ? `Fallback: ${m.reason}` : m.reason ?? "Connecting…");
          break;
        case "audio":
          player.current?.play(m.data, m.mimeType);
          if (pendingSteerAck.current) {
            ackRef.current(pendingSteerAck.current);
            pendingSteerAck.current = null;
          }
          break;
        case "interrupted":
          player.current?.interrupt();
          break;
        case "transcript":
          if (m.role === "user") lastUserText.current = (lastUserText.current + " " + m.text).slice(-200);
          if (m.role === "user" && /look at this/i.test(m.text)) void toggleEyes(true);
          push(m.role, m.text, modeRef.current === "gemini-live");
          break;
        case "turn_complete":
          closeLines();
          if (modeRef.current === "gemini-live") lastUserText.current = lastUserText.current.trim();
          break;
        case "tool":
          push("tool", `${m.name} · ${m.ms}ms${m.result?.known ? ` · pre-existing ${m.result.known_condition_id}` : m.result?.ref ? ` · ${m.result.ref}` : ""}`);
          break;
        case "speak":
          void speak(m.text);
          break;
      }
    };
    ws.onclose = () => {
      setMode("offline");
      setTimeout(() => started && liveWs.current === ws && connectLive(), 1500);
    };
  }, [token, push, startMicFor, started]);

  const start = async () => {
    player.current = new PcmPlayer();
    await player.current.unlock();
    void speak(" "); // unlock Web Speech on iOS/Chrome
    setStarted(true);
  };
  useEffect(() => {
    if (!started) return;
    connectLive();
    const lv = setInterval(() => setLevel(mic.current?.level ?? 0), 120);
    return () => {
      clearInterval(lv);
      const ws = liveWs.current;
      liveWs.current = null;
      ws?.close();
      mic.current?.stop();
      rec.current?.stop();
      cam.current?.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [started]);

  /* ------------------------------ controls ------------------------------ */

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    mutedRef.current = next;
    if (mic.current) mic.current.muted = next;
    if (next) liveWs.current?.send(JSON.stringify({ type: "audio_end" }));
    if (mode === "local-intent") void startMicFor(mode);
  };

  async function toggleEyes(force?: boolean) {
    const next = force ?? !eyesRef.current;
    if (next === eyesRef.current) return;
    if (next) {
      try {
        cam.current = new LiveEyes();
        setEyes(true);
        eyesRef.current = true;
        await new Promise((r) => setTimeout(r, 30));
        await cam.current.start(video.current!);
        cam.current.streamFrames(video.current!, (b64) => {
          if (modeRef.current === "gemini-live") liveWs.current?.send(JSON.stringify({ type: "frame", data: b64 }));
        });
        push("sys", modeRef.current === "gemini-live" ? "Live Eyes on · 1 FPS → Gemini Live · 5s clip buffer" : "Live Eyes on · 5s clip buffer (frames need Gemini Live)");
      } catch (e: any) {
        setEyes(false);
        eyesRef.current = false;
        push("sys", `Camera unavailable: ${e.message}`);
      }
    } else {
      cam.current?.stop();
      cam.current = null;
      setEyes(false);
      eyesRef.current = false;
    }
  }

  const quickSnap = async () => {
    if (eyesRef.current && (await captureFromCamera(captureFor?.findingId ?? null))) return;
    fileInput.current?.click();
  };
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    await upload(captureFor?.findingId ?? null, f, null);
  };

  const sendCmd = () => {
    const t = cmd.trim();
    if (!t) return;
    lastUserText.current = t;
    liveWs.current?.send(JSON.stringify({ type: "text", text: t }));
    if (modeRef.current === "gemini-live") push("user", t);
    setCmd("");
  };

  useEffect(() => {
    if (!steer) return;
    const t = setTimeout(() => setSteer(null), 7000);
    return () => clearTimeout(t);
  }, [steer]);

  const insp = state?.inspection;
  const v = insp?.template.vocabulary;
  const p = state?.progress;
  const activeRoom = insp?.activeRoom;
  const roomProg = p?.rooms.find((r) => r.room === activeRoom);
  const undecided = state?.findings.filter((f) => !f.decision).length ?? 0;

  /* -------------------------------- UI ---------------------------------- */

  return (
    <div className="relative flex h-full min-h-dvh flex-col overflow-hidden bg-[#0B0F17] text-slate-100">
      <input ref={fileInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />

      {/* header */}
      <header className={cx("flex items-center justify-between gap-2 border-b border-white/10 px-4", embed ? "py-2" : "py-3")}>
        <Logo dark small />
        <ModePill mode={mode} reason={modeReason} connected={connected} />
      </header>

      <div className="px-4 pt-3">
        <div className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-slate-500">{insp ? `${insp.template.name} · ${insp.property.name}` : "…"}</div>
        <div className="mt-1.5 flex items-center gap-2">
          <span className={cx("rounded-full px-3 py-1 text-sm font-bold", activeRoom ? "bg-amber-500 text-slate-950" : "bg-white/10 text-slate-400")}>{activeRoom ?? `No room yet — say “Entering ${insp?.template.rooms[0]?.name ?? "Kitchen"}”`}</span>
          {roomProg && <span className="font-mono text-[11px] text-slate-400">{roomProg.passed}✓ · {roomProg.findings} {v?.finding.toLowerCase()} · {roomProg.pct}%</span>}
        </div>
        <div className="no-scrollbar mt-2 flex gap-1.5 overflow-x-auto pb-1">
          {insp?.template.rooms.map((r) => (
            <button
              key={r.id}
              disabled={!started}
              onClick={() => {
                liveWs.current?.send(JSON.stringify({ type: "text", text: `Entering ${r.name}` }));
                if (modeRef.current === "gemini-live") push("user", `Entering ${r.name}`);
              }}
              className={cx("shrink-0 rounded-full border px-2.5 py-1 font-mono text-[10.5px]", r.name === activeRoom ? "border-amber-400 text-amber-300" : "border-white/10 text-slate-400", !started && "opacity-40")}
            >
              {r.name}
            </button>
          ))}
        </div>
      </div>

      {/* Ops steering banner */}
      {steer && (
        <div className="enter mx-4 mt-2 flex items-start gap-3 rounded-2xl border border-amber-400/40 bg-amber-500/15 px-4 py-3">
          <Headphones className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
          <div>
            <div className="font-mono text-[10px] uppercase tracking-widest text-amber-400">Ops · in your earbuds</div>
            <div className="text-[15px] font-semibold leading-snug text-amber-50">{steer.text}</div>
          </div>
        </div>
      )}

      {/* capture request needing a tap */}
      {captureFor && !uploading && (
        <button onClick={quickSnap} className="enter mx-4 mt-2 flex items-center gap-3 rounded-2xl bg-red-500 px-4 py-3 text-left text-white shadow-lg shadow-red-500/20">
          <Camera className="h-6 w-6 shrink-0" />
          <div>
            <div className="text-[15px] font-bold">Tap to capture evidence</div>
            <div className="text-[12px] opacity-90">{captureFor.reason}</div>
          </div>
        </button>
      )}
      {uploading && (
        <div className="mx-4 mt-2 flex items-center gap-2 rounded-xl bg-white/5 px-4 py-2.5 font-mono text-[12px] text-slate-300">
          <Loader2 className="h-4 w-4 animate-spin" /> {uploading}
        </div>
      )}

      {/* camera / HUD */}
      <div className="relative mx-4 mt-3 overflow-hidden rounded-2xl border border-white/10 bg-black/40" style={{ minHeight: embed ? 150 : 190 }}>
        <video ref={video} className={cx("h-full w-full object-cover", !eyes && "hidden")} style={{ maxHeight: embed ? 220 : 300 }} />
        {eyes ? (
          <>
            <div className="absolute left-2 top-2 flex items-center gap-1.5 rounded-full bg-black/60 px-2 py-1 font-mono text-[10px]">
              <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" /> REC 5s ring
            </div>
            <div className="absolute right-2 top-2 rounded-full bg-black/60 px-2 py-1 font-mono text-[10px] text-amber-300">{mode === "gemini-live" ? "1 FPS → Gemini Live" : "frames paused (no Live)"}</div>
            <div className="pointer-events-none absolute inset-6 rounded-lg border border-amber-400/30" />
          </>
        ) : (
          <div className="grid h-full place-items-center py-6">
            <div className="relative grid h-24 w-24 place-items-center">
              {started && !muted && mode !== "offline" && <span className="pulse-ring absolute inset-0 rounded-full bg-amber-500/30" />}
              <div className="relative grid h-20 w-20 place-items-center rounded-full bg-white/5" style={{ boxShadow: `0 0 0 ${Math.min(14, level * 60)}px rgba(245,158,11,0.15)` }}>
                {muted ? <MicOff className="h-8 w-8 text-slate-500" /> : <Radio className="h-8 w-8 text-amber-400" />}
              </div>
            </div>
            <div className="mt-2 text-center font-mono text-[11px] text-slate-400">
              {!started ? "Tap Start to begin hands-free" : muted ? "Muted — hold on" : mode === "gemini-live" ? "Listening · proactive audio" : mode === "local-intent" ? "Listening · browser speech" : "Connecting…"}
            </div>
            {interim && <div className="mt-1 max-w-[90%] truncate text-center text-[12px] text-slate-500">“{interim}”</div>}
          </div>
        )}
        {lastShot && <img src={lastShot} className="absolute bottom-2 right-2 h-14 w-20 rounded-md border border-white/30 object-cover" />}
      </div>

      {/* transcript */}
      <div className="no-scrollbar mx-4 mt-3 flex-1 space-y-1.5 overflow-y-auto pb-2">
        {lines.slice(-14).map((l) => (
          <div key={l.id} className={cx("flex", l.role === "user" ? "justify-end" : "justify-start")}>
            <div
              className={cx(
                "max-w-[88%] rounded-2xl px-3 py-1.5 text-[13px] leading-snug",
                l.role === "user" && "bg-white/10 text-white",
                l.role === "model" && "bg-amber-500/15 text-amber-50",
                l.role === "tool" && "flex items-center gap-1.5 bg-transparent px-0 font-mono text-[10.5px] text-emerald-400",
                l.role === "sys" && "bg-transparent px-0 font-mono text-[10.5px] text-slate-500",
              )}
            >
              {l.role === "tool" && <Wrench className="h-3 w-3" />}
              {l.text}
            </div>
          </div>
        ))}
      </div>

      {/* command bar */}
      {started && (
        <form onSubmit={(e) => (e.preventDefault(), sendCmd())} className="mx-4 mb-2 flex gap-2">
          <input value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="Type a command: “Entering Kitchen”, “chip on the tile”" className="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-[13px] text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none" />
          <button className="rounded-xl bg-white/10 px-3 text-white">
            <Send className="h-4 w-4" />
          </button>
        </form>
      )}

      {/* big thumb controls */}
      <div className="grid grid-cols-3 gap-2 border-t border-white/10 bg-[#0d1220] px-4 pb-[max(env(safe-area-inset-bottom),12px)] pt-3">
        {!started ? (
          <button onClick={start} className="col-span-3 flex h-16 items-center justify-center gap-2 rounded-2xl bg-amber-500 text-lg font-extrabold text-slate-950 active:scale-[0.98]">
            <Mic className="h-6 w-6" /> Start walkthrough
          </button>
        ) : (
          <>
            <BigBtn on={!muted} onClick={toggleMute} icon={muted ? MicOff : Mic} label={muted ? "Muted" : "Hold on"} tone="amber" />
            <BigBtn on={eyes} onClick={() => void toggleEyes()} icon={eyes ? Eye : EyeOff} label={eyes ? "Live Eyes" : "Eyes off"} tone="sky" />
            <BigBtn on onClick={quickSnap} icon={Camera} label="Quick Snap" tone="red" />
          </>
        )}
      </div>
      {started && (
        <div className="flex justify-between bg-[#0d1220] px-4 pb-2 font-mono text-[10px] text-slate-500">
          <span className="flex items-center gap-1"><CheckCircle2 className="h-3 w-3" />{p?.totals.checks ?? 0} pass · {p?.totals.known ?? 0} pre-existing</span>
          <span className="flex items-center gap-1"><AlertTriangle className="h-3 w-3" />{state?.findings.length ?? 0} {v?.findings.toLowerCase() ?? "findings"} · {undecided} awaiting Ops</span>
        </div>
      )}
      <button onClick={() => setSigning(true)} className="flex items-center justify-center gap-1.5 bg-[#0d1220] pb-3 font-mono text-[11px] text-amber-300">
        <PenLine className="h-3.5 w-3.5" /> {insp?.signoffs?.some((s) => s.party === "worker") ? "Signed · view sign-off" : "Finish & sign off"}
      </button>
      {signing && state && (
        <div className="absolute inset-0 z-20 overflow-y-auto bg-[#0B0F17]/95 p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="font-bold">Sign-off</div>
            <button onClick={() => setSigning(false)} className="rounded-full bg-white/10 p-1.5"><X className="h-4 w-4" /></button>
          </div>
          <SignOffPanel state={state} party="worker" endpoint={`/api/t/${token}/signoff`} askName dark />
        </div>
      )}
    </div>
  );
}

function ModePill({ mode, reason, connected }: { mode: Mode; reason: string; connected: boolean }) {
  const map: Record<Mode, [string, string]> = {
    offline: ["bg-slate-700 text-slate-300", "Offline"],
    connecting: ["bg-sky-500/20 text-sky-300", "Connecting"],
    "gemini-live": ["bg-emerald-500/20 text-emerald-300", "Gemini Live"],
    "local-intent": ["bg-amber-500/20 text-amber-300", "Local fallback"],
  };
  const [cls, label] = map[mode];
  return (
    <span title={reason} className={cx("flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[10.5px]", cls)}>
      <span className={cx("h-1.5 w-1.5 rounded-full", connected ? "bg-current" : "bg-red-500")} />
      {label}
    </span>
  );
}

function BigBtn({ on, onClick, icon: Icon, label, tone }: { on: boolean; onClick: () => void; icon: any; label: string; tone: "amber" | "sky" | "red" }) {
  const t = { amber: "bg-amber-500 text-slate-950", sky: "bg-sky-400 text-slate-950", red: "bg-red-500 text-white" }[tone];
  return (
    <button onClick={onClick} className={cx("flex h-[68px] flex-col items-center justify-center gap-1 rounded-2xl text-[12px] font-bold transition active:scale-[0.96]", on ? t : "bg-white/5 text-slate-300")}>
      <Icon className="h-6 w-6" />
      {label}
    </button>
  );
}
