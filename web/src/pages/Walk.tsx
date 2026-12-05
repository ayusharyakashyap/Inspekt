import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { Mic, MicOff, Eye, EyeOff, Camera, Radio, Headphones, Loader2, Send, CheckCircle2, AlertTriangle } from "lucide-react";
import { useInspection } from "../lib/useInspection";
import { wsUrl, isEmbed } from "../lib/api";
import { MicStreamer, PcmPlayer, speak, startRecognition } from "../lib/audio";
import { LiveEyes } from "../lib/camera";
import { Logo, cx } from "../components/ui";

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
  const opsName = useRef("Ops");
  const convo = useRef<HTMLDivElement>(null);
  useEffect(() => {
    convo.current?.scrollTo({ top: convo.current.scrollHeight });
  }, [lines]);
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
      setUploading("Saving photo…");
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
        push("sys", j.known ? `${j.known_condition_id} is already on record` : `${clip ? "Photo and clip" : "Photo"} saved to ${j.finding?.ref ?? "the finding"}`);
        if (j.known && j.say) void speak(j.say);
      } catch (e: any) {
        push("sys", "The photo didn't upload. Tap Quick Snap to try again.");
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
      push("sys", `Photo needed: ${reason}`);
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
      push("sys", `From ${opsName.current}: ${m.text}`);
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
        if (!rec.current) push("sys", "Voice isn't available in this browser. Type what you see instead.");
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
          if (m.mode === "gemini-live") push("sys", "Connected. Talk normally and name each room as you enter it.");
          else if (m.mode === "local-intent") push("sys", "Ready. Speak or type what you see.");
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
          { const c = confirmation(m.name, m.result); if (c) push("tool", c); }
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
        push("sys", "Camera on");
      } catch (e: any) {
        setEyes(false);
        eyesRef.current = false;
        push("sys", "Couldn't open the camera. Check the camera permission and try again.");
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

  opsName.current = v?.ops ?? "Ops";
  const nFindings = state?.findings.length ?? 0;

  /* -------------------------------- UI ---------------------------------- */

  return (
    <div className="field relative flex h-full min-h-dvh flex-col overflow-hidden bg-field text-field-ink">
      <input ref={fileInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />

      {/* header */}
      <header className={cx("flex items-center justify-between gap-2 border-b border-white/10 px-4", embed ? "py-2.5" : "py-3")}>
        <Logo dark small />
        <StatusPill mode={mode} muted={muted} started={started} connected={connected} reason={modeReason} />
      </header>

      <div className="px-4 pt-3">
        <p className="truncate text-xs text-field-ink-2">{insp ? insp.property.name : "Loading…"}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className={cx("rounded-full px-3 py-1 text-sm font-semibold", activeRoom ? "bg-attn-fill text-ink" : "bg-field-3 text-field-ink-2")}>
            {activeRoom ?? `Say “Entering ${insp?.template.rooms[0]?.name ?? "Kitchen"}” to start`}
          </span>
          {roomProg && (
            <span className="num text-xs text-field-ink-2">
              {roomProg.passed} passed · {roomProg.findings} {roomProg.findings === 1 ? v?.finding.toLowerCase() : v?.findings.toLowerCase()}
            </span>
          )}
        </div>
        <div className="no-scrollbar mt-2.5 flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="Rooms">
          {insp?.template.rooms.map((r) => (
            <button
              key={r.id}
              disabled={!started}
              onClick={() => {
                liveWs.current?.send(JSON.stringify({ type: "text", text: `Entering ${r.name}` }));
                if (modeRef.current === "gemini-live") push("user", `Entering ${r.name}`);
              }}
              aria-pressed={r.name === activeRoom}
              className={cx(
                "shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors disabled:opacity-40",
                r.name === activeRoom ? "border-attn-fill text-attn-fill" : "border-white/10 text-field-ink-2 hover:border-white/25 hover:text-field-ink",
              )}
            >
              {r.name}
            </button>
          ))}
        </div>
      </div>

      {/* Ops message */}
      {steer && (
        <div role="status" className="enter mx-4 mt-2 flex items-start gap-3 rounded-2xl border border-attn-fill/40 bg-attn-fill/12 px-4 py-3">
          <Headphones className="mt-0.5 h-5 w-5 shrink-0 text-attn-fill" />
          <div>
            <p className="text-xs font-medium text-attn-fill">From {v?.ops ?? "Site Ops"}</p>
            <p className="text-[15px] font-semibold leading-snug text-field-ink">{steer.text}</p>
          </div>
        </div>
      )}

      {/* capture request that needs a tap */}
      {captureFor && !uploading && (
        <button onClick={quickSnap} className="enter mx-4 mt-2 flex items-center gap-3 rounded-2xl bg-crit px-4 py-3 text-left text-white">
          <Camera className="h-6 w-6 shrink-0" />
          <span>
            <span className="block text-[15px] font-semibold">Tap to take the photo</span>
            <span className="block text-xs text-white/90">{captureFor.reason}</span>
          </span>
        </button>
      )}
      {uploading && (
        <div className="mx-4 mt-2 flex items-center gap-2 rounded-xl bg-field-2 px-4 py-2.5 text-sm text-field-ink-2">
          <Loader2 className="h-4 w-4 animate-spin" /> {uploading}
        </div>
      )}

      {/* camera / listening */}
      <div className="relative mx-4 mt-3 overflow-hidden rounded-2xl border border-white/10 bg-field-2" style={{ minHeight: embed ? 150 : 190 }}>
        <video ref={video} className={cx("h-full w-full object-cover", !eyes && "hidden")} style={{ maxHeight: embed ? 220 : 300 }} />
        {eyes ? (
          <span className="absolute left-2 top-2 flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-xs font-medium text-white">
            <span className="h-2 w-2 animate-pulse rounded-full bg-crit" /> Live camera
          </span>
        ) : (
          <div className="grid h-full place-items-center py-6">
            <div className="relative grid h-24 w-24 place-items-center">
              {started && !muted && mode !== "offline" && <span className="pulse-ring absolute inset-0 rounded-full bg-attn-fill/30" />}
              <div className="relative grid h-20 w-20 place-items-center rounded-full bg-field-3" style={{ boxShadow: `0 0 0 ${Math.min(14, level * 60)}px rgba(245,158,11,0.14)` }}>
                {muted ? <MicOff className="h-8 w-8 text-field-ink-2" /> : <Radio className="h-8 w-8 text-attn-fill" />}
              </div>
            </div>
            <p className="mt-2 text-center text-sm text-field-ink-2">
              {!started ? "Tap Start, then talk as you walk" : muted ? "Paused. Tap Resume when you're ready." : mode === "offline" || mode === "connecting" ? "Connecting…" : "Listening"}
            </p>
            {interim && <p className="mt-1 max-w-[90%] truncate text-center text-sm text-field-ink-2">“{interim}”</p>}
          </div>
        )}
        {lastShot && <img src={lastShot} alt="Last photo taken" className="absolute bottom-2 right-2 h-14 w-20 rounded-md border border-white/30 object-cover" />}
      </div>

      {/* conversation */}
      <div ref={convo} className="no-scrollbar mx-4 mt-3 flex-1 space-y-1.5 overflow-y-auto scroll-smooth pb-2" aria-live="polite">
        {lines.slice(-14).map((l) => (
          <div key={l.id} className={cx("flex", l.role === "user" ? "justify-end" : "justify-start")}>
            <div
              className={cx(
                "max-w-[88%] rounded-2xl px-3 py-1.5 text-sm leading-snug",
                l.role === "user" && "bg-field-3 text-field-ink",
                l.role === "model" && "bg-attn-fill/15 text-field-ink",
                l.role === "tool" && "flex items-center gap-1.5 bg-transparent px-0 text-xs font-medium text-[#6ee7b7]",
                l.role === "sys" && "bg-transparent px-0 text-xs text-field-ink-2",
              )}
            >
              {l.role === "tool" && <CheckCircle2 className="h-3.5 w-3.5" />}
              {l.text}
            </div>
          </div>
        ))}
      </div>

      {/* type instead of speaking */}
      {started && (
        <form onSubmit={(e) => (e.preventDefault(), sendCmd())} className="mx-4 mb-2 flex gap-2">
          <input
            value={cmd}
            onChange={(e) => setCmd(e.target.value)}
            placeholder={`Type instead, e.g. “chip on the ${insp?.template.rooms[1]?.name.toLowerCase() ?? "kitchen"} tile”`}
            aria-label="Type a command"
            className="h-10 min-w-0 flex-1 rounded-xl border border-white/10 bg-field-2 px-3 text-sm text-field-ink placeholder:text-field-ink-2 focus:border-attn-fill focus:outline-none"
          />
          <button aria-label="Send" className="grid h-10 w-10 place-items-center rounded-xl bg-field-3 text-field-ink hover:bg-white/15">
            <Send className="h-4 w-4" />
          </button>
        </form>
      )}

      {/* thumb controls */}
      <div className="grid grid-cols-3 gap-2 border-t border-white/10 bg-field-2 px-4 pb-[max(env(safe-area-inset-bottom),12px)] pt-3">
        {!started ? (
          <button onClick={start} className="col-span-3 flex h-16 items-center justify-center gap-2 rounded-2xl bg-attn-fill text-lg font-semibold text-ink transition-transform active:scale-[0.98]">
            <Mic className="h-6 w-6" /> Start walkthrough
          </button>
        ) : (
          <>
            <BigBtn on={!muted} onClick={toggleMute} icon={muted ? MicOff : Mic} label={muted ? "Resume" : "Hold on"} tone="attn" />
            <BigBtn on={eyes} onClick={() => void toggleEyes()} icon={eyes ? Eye : EyeOff} label={eyes ? "Camera on" : "Camera off"} tone="light" />
            <BigBtn on onClick={quickSnap} icon={Camera} label="Quick Snap" tone="crit" />
          </>
        )}
      </div>
      {started && (
        <div className="num flex justify-between bg-field-2 px-4 pb-2.5 text-xs text-field-ink-2">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {p?.totals.checks ?? 0} passed · {p?.totals.known ?? 0} on record
          </span>
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5" />
            {nFindings} {(nFindings === 1 ? v?.finding : v?.findings)?.toLowerCase() ?? "findings"} · {undecided} awaiting {v?.ops ?? "Ops"}
          </span>
        </div>
      )}
    </div>
  );
}

/** Turn a tool result into a short spoken-style confirmation, or nothing. */
function confirmation(name: string, r: any): string | null {
  if (!r || r.ok === false) return r?.error ? "That didn't save. Please say it again." : null;
  switch (name) {
    case "set_active_room":
      return r.room ? `${r.room} selected` : null;
    case "log_check":
      return "Check logged";
    case "report_finding":
      return r.known ? `${r.known_condition_id} is already on record` : r.ref ? `${r.ref} raised` : null;
    case "capture_evidence_frame":
      return "Taking a photo";
    default:
      return null;
  }
}

function StatusPill({ mode, muted, started, connected, reason }: { mode: Mode; muted: boolean; started: boolean; connected: boolean; reason: string }) {
  const [label, cls] =
    !connected || (started && mode === "offline")
      ? ["Offline", "bg-white/5 text-field-ink-2"]
      : !started || mode === "connecting" || mode === "offline"
        ? ["Ready", "bg-white/5 text-field-ink"]
        : muted
          ? ["Paused", "bg-white/5 text-field-ink-2"]
          : ["Listening", "bg-ok/20 text-[#6ee7b7]"];
  return (
    <span title={reason || undefined} className={cx("flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium", cls)}>
      <span className={cx("h-1.5 w-1.5 rounded-full", label === "Listening" ? "bg-[#34d399]" : label === "Offline" ? "bg-crit" : "bg-field-ink-2")} />
      {label}
    </span>
  );
}

function BigBtn({ on, onClick, icon: Icon, label, tone }: { on: boolean; onClick: () => void; icon: any; label: string; tone: "attn" | "light" | "crit" }) {
  const t = { attn: "bg-attn-fill text-ink", light: "bg-field-ink text-ink", crit: "bg-crit text-white" }[tone];
  return (
    <button onClick={onClick} aria-pressed={on} className={cx("flex h-[68px] flex-col items-center justify-center gap-1 rounded-2xl text-xs font-semibold transition-transform active:scale-[0.96]", on ? t : "bg-field-3 text-field-ink")}>
      <Icon className="h-6 w-6" />
      {label}
    </button>
  );
}
