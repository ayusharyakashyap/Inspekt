import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { Mic, MicOff, Eye, EyeOff, Camera, Headphones, Loader2, Send, Keyboard, X, PenLine } from "lucide-react";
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
  const [typing, setTyping] = useState(false);
  const [signing, setSigning] = useState(false);
  const [roomsOpen, setRoomsOpen] = useState(false);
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
          fd.append("transcript", lastUserText.current || "Photo taken by the inspector");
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

  opsName.current = v?.ops ?? "Ops";
  const enterRoom = (name: string) => {
    liveWs.current?.send(JSON.stringify({ type: "text", text: `Entering ${name}` }));
    if (modeRef.current === "gemini-live") push("user", `Entering ${name}`);
    setRoomsOpen(false);
  };
  const recent = lines.filter((l) => l.text.trim()).slice(-3);

  /* -------------------------------- UI ---------------------------------- */

  return (
    <div className="field relative flex h-full min-h-dvh flex-col overflow-hidden bg-field text-field-ink">
      <input ref={fileInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />

      <header className={cx("flex items-center justify-between gap-2 px-4", embed ? "pt-3" : "pt-4")}>
        <Logo dark small />
        <StatusPill mode={mode} muted={muted} started={started} connected={connected} reason={modeReason} />
      </header>

      {/* Where am I */}
      <section className="px-4 pt-4">
        {activeRoom ? (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm text-field-ink-2">You're in</p>
              <h1 className="truncate text-2xl font-semibold tracking-tight">{activeRoom}</h1>
            </div>
            <button onClick={() => setRoomsOpen(true)} disabled={!started} className="h-10 shrink-0 rounded-xl bg-field-3 px-4 text-sm font-medium disabled:opacity-40">
              Change
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold tracking-tight">Which room?</h1>
              <p className="text-sm text-field-ink-2">Say it, or pick from the list.</p>
            </div>
            <button onClick={() => setRoomsOpen(true)} disabled={!started} className="h-10 shrink-0 rounded-xl bg-attn-fill px-4 text-sm font-semibold text-ink disabled:opacity-40">
              Pick room
            </button>
          </div>
        )}
      </section>

      {/* Messages that need attention */}
      {steer && (
        <div role="status" className="enter mx-4 mt-4 flex items-start gap-3 rounded-2xl bg-attn-fill px-4 py-3 text-ink">
          <Headphones className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <p className="text-xs font-semibold">From {v?.ops ?? "Site Ops"}</p>
            <p className="text-base font-semibold leading-snug">{steer.text}</p>
          </div>
        </div>
      )}
      {captureFor && !uploading && (
        <button onClick={quickSnap} className="enter mx-4 mt-4 flex items-center gap-3 rounded-2xl bg-crit px-4 py-4 text-left text-white">
          <Camera className="h-7 w-7 shrink-0" />
          <span className="text-lg font-semibold">Tap to take the photo</span>
        </button>
      )}
      {uploading && (
        <p className="mx-4 mt-4 flex items-center gap-2 text-sm text-field-ink-2">
          <Loader2 className="h-4 w-4 animate-spin" /> {uploading}
        </p>
      )}

      {/* Middle: camera, or how-to before starting, or the listening state */}
      <div className="flex min-h-0 flex-1 flex-col px-4 pt-4">
        <div className={cx("relative overflow-hidden rounded-2xl", eyes ? "bg-black" : "hidden")}>
          <video ref={video} className="w-full object-cover" style={{ maxHeight: embed ? 260 : 360 }} />
          <span className="absolute left-2 top-2 flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-xs font-medium text-white">
            <span className="h-2 w-2 rounded-full bg-crit" /> Camera on
          </span>
        </div>

        {!started ? (
          <ol className="space-y-4 py-2">
            {[
              ["Say the room you're in", `“Entering ${insp?.template.rooms[1]?.name ?? "Kitchen"}”`],
              ["Say what you see", "“Hinges are fine” or “gap at the backsplash”"],
              ["Need a photo? Say “snap this”", "or tap Take photo"],
            ].map(([title, eg], i) => (
              <li key={title} className="flex gap-3">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-field-3 text-sm font-semibold">{i + 1}</span>
                <span>
                  <span className="block text-base font-medium">{title}</span>
                  <span className="block text-sm text-field-ink-2">{eg}</span>
                </span>
              </li>
            ))}
          </ol>
        ) : (
          !eyes && (
            <div className="grid flex-1 place-items-center py-4">
              <div className="relative grid h-28 w-28 place-items-center">
                {!muted && mode !== "offline" && <span className="pulse-ring absolute inset-0 rounded-full bg-attn-fill/30" />}
                <div className="relative grid h-24 w-24 place-items-center rounded-full bg-field-3" style={{ boxShadow: `0 0 0 ${Math.min(16, level * 70)}px rgba(245,158,11,0.14)` }}>
                  {muted ? <MicOff className="h-9 w-9 text-field-ink-2" /> : <Mic className="h-9 w-9 text-attn-fill" />}
                </div>
              </div>
            </div>
          )
        )}

        {/* Last few things said, newest biggest */}
        {started && (
          <div className="mt-auto space-y-1.5 pb-3 pt-3" aria-live="polite">
            {interim && <p className="text-sm italic text-field-ink-2">“{interim}”</p>}
            {recent.map((l, i) => (
              <p
                key={l.id}
                className={cx(
                  "leading-snug",
                  i === recent.length - 1 ? "text-base" : "text-sm text-field-ink-2",
                  i === recent.length - 1 && (l.role === "tool" ? "font-medium text-[#6ee7b7]" : l.role === "user" ? "text-field-ink-2" : "text-field-ink"),
                )}
              >
                {l.role === "user" ? `You: ${l.text}` : l.text}
              </p>
            ))}
            {!recent.length && <p className="text-base text-field-ink-2">{muted ? "Paused" : "Listening. Just talk as you walk."}</p>}
          </div>
        )}

        {started && typing && (
          <form onSubmit={(e) => (e.preventDefault(), sendCmd())} className="mb-3 flex gap-2">
            <input
              autoFocus
              value={cmd}
              onChange={(e) => setCmd(e.target.value)}
              placeholder="Type what you see"
              aria-label="Type what you see"
              className="h-11 min-w-0 flex-1 rounded-xl bg-field-2 px-3 text-base text-field-ink placeholder:text-field-ink-2 ring-1 ring-white/10 focus:outline-none focus:ring-attn-fill"
            />
            <button aria-label="Send" className="grid h-11 w-11 place-items-center rounded-xl bg-field-3">
              <Send className="h-5 w-5" />
            </button>
          </form>
        )}
      </div>

      {/* Controls */}
      <div className="border-t border-white/10 bg-field-2 px-4 pb-[max(env(safe-area-inset-bottom),12px)] pt-3">
        {!started ? (
          <button onClick={start} className="flex h-16 w-full items-center justify-center gap-2 rounded-2xl bg-attn-fill text-lg font-semibold text-ink transition-transform active:scale-[0.98]">
            <Mic className="h-6 w-6" /> Start
          </button>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2">
              <BigBtn on={muted} onClick={toggleMute} icon={muted ? Mic : MicOff} label={muted ? "Resume" : "Pause"} tone="attn" />
              <BigBtn on={eyes} onClick={() => void toggleEyes()} icon={eyes ? EyeOff : Eye} label={eyes ? "Camera off" : "Camera"} tone="light" />
              <BigBtn on onClick={quickSnap} icon={Camera} label="Take photo" tone="crit" />
            </div>
            <button onClick={() => setTyping((t) => !t)} className="mx-auto mt-2 flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-field-ink-2 hover:text-field-ink">
              <Keyboard className="h-4 w-4" /> {typing ? "Hide keyboard" : "Type instead"}
            </button>
          </>
        )}
        <button onClick={() => setSigning(true)} className="mx-auto mt-1 flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-field-ink-2 hover:text-field-ink">
          <PenLine className="h-4 w-4" /> {state?.inspection.signoffs?.some((s) => s.party === "worker") ? "Signed off" : "Finish and sign off"}
        </button>
      </div>

      {/* Sign-off */}
      {signing && state && (
        <div className="fixed inset-0 z-30 flex flex-col justify-end bg-black/50" onClick={() => setSigning(false)}>
          <div role="dialog" aria-label="Sign off" className="enter max-h-[90%] overflow-y-auto rounded-t-3xl bg-field-2 px-4 pb-[max(env(safe-area-inset-bottom),16px)] pt-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-semibold">Sign off</h2>
              <button onClick={() => setSigning(false)} aria-label="Close" className="rounded-lg p-2 text-field-ink-2 hover:text-field-ink">
                <X className="h-5 w-5" />
              </button>
            </div>
            <SignOffPanel state={state} party="worker" endpoint={`/api/t/${token}/signoff`} askName dark narrow />
          </div>
        </div>
      )}

      {/* Room list */}
      {roomsOpen && (
        <div className="fixed inset-0 z-30 flex flex-col justify-end bg-black/50" onClick={() => setRoomsOpen(false)}>
          <div role="dialog" aria-label="Pick a room" className="enter max-h-[75%] overflow-y-auto rounded-t-3xl bg-field-2 px-4 pb-[max(env(safe-area-inset-bottom),16px)] pt-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-lg font-semibold">Pick a room</h2>
              <button onClick={() => setRoomsOpen(false)} aria-label="Close" className="rounded-lg p-2 text-field-ink-2 hover:text-field-ink">
                <X className="h-5 w-5" />
              </button>
            </div>
            <ul className="divide-y divide-white/10">
              {insp?.template.rooms.map((r) => {
                const pr = p?.rooms.find((x) => x.room === r.name);
                const here = r.name === activeRoom;
                return (
                  <li key={r.id}>
                    <button onClick={() => enterRoom(r.name)} className="flex h-14 w-full items-center justify-between gap-3 text-left">
                      <span className={cx("text-base", here ? "font-semibold text-attn-fill" : "text-field-ink")}>{r.name}</span>
                      <span className="text-sm text-field-ink-2">{here ? "You're here" : pr?.pct ? "Started" : ""}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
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
