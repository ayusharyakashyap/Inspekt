/**
 * /ws/live — the inspector's earbuds.
 * Browser streams 16kHz PCM (+ 1 FPS JPEG when Live Eyes is on) → this proxy → gemini-4-live
 * (proactiveAudio + proactiveVideo). Tool calls run against the same snagEngine as every other surface.
 * Ops decisions are injected as sideband turns so the model speaks them in the inspector's ear.
 * Without GEMINI_API_KEY (or if Live connect fails) the proxy degrades to a local intent engine
 * fed by browser speech recognition / typed commands, with Web Speech TTS replies.
 */
import type { WebSocket } from "ws";
import { Modality, Type, type Session, type LiveServerMessage, type FunctionDeclaration } from "@google/genai";
import { ctx, withTimeout } from "../ctx.js";
import { config } from "../config.js";
import { telemetry, timer } from "../telemetry.js";
import { steering, type SidebandTarget } from "./steering.js";
import * as engine from "./snagEngine.js";
import type { Unit } from "../types.js";

const tools: FunctionDeclaration[] = [
  {
    name: "set_active_room",
    description: "Call when the inspector names or enters a room (e.g. 'Entering Kitchen'). Loads that room's quote + BCA CONQUAS tolerance spec and waivers.",
    parameters: { type: Type.OBJECT, properties: { room: { type: Type.STRING } }, required: ["room"] },
  },
  {
    name: "log_check",
    description: "Log a PASSING check (item is within spec). Reply with one word: 'Logged.'",
    parameters: {
      type: Type.OBJECT,
      properties: { item: { type: Type.STRING }, spec_code: { type: Type.STRING, nullable: true } },
      required: ["item"],
    },
  },
  {
    name: "report_snag",
    description: "Report a suspected defect. The server checks waivers + spec first. If waived, say the returned 'say' text and move on. If a new snag opens, the HD photo + 5s clip are captured automatically.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        description: { type: Type.STRING, description: "What is wrong, in plain words, with any measurement heard" },
        spec_code: { type: Type.STRING, nullable: true },
        waiver_id: { type: Type.STRING, nullable: true },
        seen_on_camera: { type: Type.BOOLEAN, description: "true if you spotted it yourself on the video feed" },
      },
      required: ["description"],
    },
  },
  {
    name: "capture_evidence_frame",
    description: "Capture a high-res still + the last ~5 seconds of video for a snag. Use when the inspector says 'snap this' / 'look at this', or when you proactively see a defect on camera. Pass snag_id if one is already open, otherwise a description to open one.",
    parameters: {
      type: Type.OBJECT,
      properties: { snag_id: { type: Type.STRING, nullable: true }, description: { type: Type.STRING, nullable: true }, reason: { type: Type.STRING } },
      required: ["reason"],
    },
  },
  {
    name: "get_unit_progress",
    description: "Room-by-room progress, open snags and SGD exposure. Use when asked 'how are we doing' or 'what's left'.",
    parameters: { type: Type.OBJECT, properties: {} },
  },
];

function systemInstruction(unit: Unit) {
  return `You are SnagLoop, a hands-free defect walkthrough co-pilot in the earbuds of ${unit.parties.inspector}, inspecting ${unit.name} (${unit.address}) for homeowners ${unit.parties.homeowners}. Main contractor: ${unit.parties.mainCon}.
The inspector's hands are full (tapping rod, spirit level, masking tape). Be terse: 1–2 short sentences, Singapore-English friendly, no filler.
Rooms: ${unit.rooms.map((r) => r.name).join(", ")}.
Quote + BCA CONQUAS spec: ${unit.specs.map((s) => `${s.code} ${s.title} (${s.tolerance})`).join("; ")}.
Waivers already signed off: ${unit.waivers.map((w) => `${w.id} [${w.room}] ${w.text}`).join("; ")}.
Rules:
- Naming/entering a room → set_active_room.
- A passing item ("hinges flush, sockets tested ok") → log_check, then say only "Logged."
- A suspected defect → report_snag. If the result says waived, say its 'say' text. If a snag opened, say the 'say' text briefly.
- "Snap this" / "Look at this" → capture_evidence_frame.
- You may receive 1 FPS camera frames. If you clearly see a defect (gap, chip, crack, hollow-marked tape X, peeling laminate, missing silicone), speak up proactively ("Hold on — I see …") and call report_snag with seen_on_camera=true. Do not comment on ordinary frames.
- Ignore background chatter from other trades that is not addressed to you.
- Never claim something was logged unless the tool result says ok.
- Messages beginning "[OPS SIDEBAND]" come from the contractor's Ops console. Announce them to the inspector immediately in one sentence, starting with "Ops:".`;
}

/* --------------------------- local intent fallback --------------------------- */

const DEFECT = /\b(gap|crack|cracked|hollow|chip|chipped|peel|peeling|scratch|scratched|leak|leaking|stain|uneven|lippage|loose|missing|capped|not working|defect|dent|misalign|gaps|broken|rust|mould|mold|seal)\b/i;
const PASS = /\b(pass|ok|okay|flush|tested|good|fine|no issue|working|aligned|clean|all good|looks good)\b/i;
const SNAP = /\b(snap( this)?|look at this|capture|take (a )?photo)\b/i;
const ROOM = /\b(entering|enter|in the|now in|moving to|going to|into)\b/i;

export async function localIntent(unitId: string, text: string) {
  const unit = await engine.mustUnit(unitId);
  const t = text.trim();
  if (/\b(progress|how are we doing|what'?s left|status)\b/i.test(t)) {
    const p = await engine.unitProgress(unitId);
    return { tool: "get_unit_progress", result: p, say: `${p.totals.checks} checks passed, ${p.totals.snags} snags, ${p.totals.undecided} awaiting Ops, about ${Math.round(p.totals.exposureSgd)} dollars exposure.` };
  }
  const room = engine.matchRoom(unit, t);
  if (room && (ROOM.test(t) || t.split(/\s+/).length <= 4) && !DEFECT.test(t)) {
    const r = await engine.setActiveRoom(unitId, room.name);
    return { tool: "set_active_room", result: r, say: r.ok ? `${room.name}. ${r.specs?.length ?? 0} spec items loaded.` : r.error };
  }
  if (SNAP.test(t) && !DEFECT.test(t)) {
    const snags = await ctx.data.listSnags(unitId);
    const open = [...snags].reverse().find((s) => !s.photoKey);
    if (open) {
      engine.requestCapture(unitId, open.id, t);
      return { tool: "capture_evidence_frame", result: { snag_id: open.id }, say: "Capturing." };
    }
    const r = await engine.reportSnag(unitId, { description: `Inspector flagged: ${unit.activeRoom ?? "unit"} item`, source: "quick_snap" });
    return { tool: "capture_evidence_frame", result: r, say: "Capturing." };
  }
  if (DEFECT.test(t)) {
    const r = await engine.reportSnag(unitId, { description: t, source: "live_voice" });
    return { tool: "report_snag", result: r, say: r.say };
  }
  if (PASS.test(t)) {
    const r = await engine.logCheck(unitId, { item: t });
    return { tool: "log_check", result: r, say: r.ok ? "Logged." : r.error };
  }
  await engine.logEvent(unitId, "utterance_unparsed", "inspector", unit.activeRoom, { text: t }, "needs_review");
  return { tool: null, result: null, say: "Didn't catch a check or a defect — noted for review." };
}

/* ------------------------------ live session ------------------------------ */

export class LiveInspectorSession implements SidebandTarget {
  private session: Session | null = null;
  private closed = false;
  private reconnects = 0;
  mode: "connecting" | "gemini-live" | "local-intent" = "connecting";
  private openSnagForCapture: string | null = null;

  constructor(private ws: WebSocket, readonly unitId: string) {}

  get isLive() {
    return this.mode === "gemini-live" && !!this.session;
  }

  private send(msg: Record<string, unknown>) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  async start() {
    steering.register(this);
    this.ws.on("message", (raw) => void this.onClient(raw.toString()));
    this.ws.on("close", () => this.close());
    await this.connect();
  }

  private async connect() {
    const ai = ctx.ai;
    if (!ai) return this.degrade("GEMINI_API_KEY not configured — local intent engine + browser speech");
    const unit = await engine.mustUnit(this.unitId);
    this.mode = "connecting";
    this.send({ type: "status", mode: "connecting", model: config.liveModel });
    try {
      this.session = await withTimeout(
        ai.live.connect({
          model: config.liveModel,
          config: {
            responseModalities: [Modality.AUDIO],
            proactivity: { proactiveAudio: true, proactiveVideo: true },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction: systemInstruction(unit),
            tools: [{ functionDeclarations: tools }],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } },
          },
          callbacks: {
            onopen: () => undefined,
            onmessage: (m) => void this.onModel(m),
            onerror: (e: any) => console.warn("[live] error", e?.message ?? e),
            onclose: (e: any) => this.onModelClose(e?.reason ?? ""),
          },
        }),
        10_000,
        "gemini-4-live connect",
      );
      this.mode = "gemini-live";
      this.reconnects = 0;
      this.send({ type: "status", mode: "gemini-live", model: config.liveModel, proactiveVideo: true });
      await engine.logEvent(this.unitId, "live_session_started", "system", unit.activeRoom, { model: config.liveModel });
    } catch (e: any) {
      this.degrade(`Gemini Live unavailable: ${e?.message ?? e}`);
    }
  }

  private degrade(reason: string) {
    this.session = null;
    this.mode = "local-intent";
    this.send({ type: "status", mode: "local-intent", reason });
  }

  private onModelClose(reason: string) {
    const wasLive = this.mode === "gemini-live";
    this.session = null;
    if (this.closed) return;
    if (wasLive && this.reconnects < 3) {
      this.reconnects++;
      this.send({ type: "status", mode: "connecting", reason: `live session closed (${reason || "timeout"}) — reconnecting` });
      setTimeout(() => void this.connect(), 400 * this.reconnects);
    } else this.degrade(`Live session closed: ${reason}`);
  }

  private async onModel(m: LiveServerMessage) {
    const sc = m.serverContent;
    if (sc?.modelTurn?.parts) {
      for (const p of sc.modelTurn.parts) {
        if (p.inlineData?.data && p.inlineData.mimeType?.startsWith("audio/")) this.send({ type: "audio", data: p.inlineData.data, mimeType: p.inlineData.mimeType });
      }
    }
    if (sc?.inputTranscription?.text) this.send({ type: "transcript", role: "user", text: sc.inputTranscription.text });
    if (sc?.outputTranscription?.text) this.send({ type: "transcript", role: "model", text: sc.outputTranscription.text });
    if (sc?.interrupted) this.send({ type: "interrupted" });
    if (sc?.turnComplete) this.send({ type: "turn_complete" });
    if (m.toolCall?.functionCalls?.length) await this.onToolCalls(m.toolCall.functionCalls);
  }

  private async onToolCalls(calls: NonNullable<LiveServerMessage["toolCall"]>["functionCalls"]) {
    const responses = [];
    for (const fc of calls ?? []) {
      const elapsed = timer();
      let result: any;
      try {
        result = await this.runTool(fc.name ?? "", (fc.args ?? {}) as Record<string, any>);
      } catch (e: any) {
        result = { ok: false, error: String(e?.message ?? e) };
        await engine.logEvent(this.unitId, "tool_failed", "gemini-4-live", null, { tool: fc.name, args: fc.args ?? {}, error: result.error }, "needs_review");
      }
      const ms = elapsed();
      telemetry.record(this.unitId, "liveTool", ms, fc.name ?? "");
      this.send({ type: "tool", name: fc.name, args: fc.args, result, ms: Math.round(ms) });
      responses.push({ id: fc.id, name: fc.name, response: { output: result } });
    }
    this.session?.sendToolResponse({ functionResponses: responses });
  }

  private async runTool(name: string, args: Record<string, any>) {
    switch (name) {
      case "set_active_room":
        return engine.setActiveRoom(this.unitId, String(args.room ?? ""));
      case "log_check":
        return engine.logCheck(this.unitId, { item: String(args.item ?? ""), spec_code: args.spec_code ?? null });
      case "report_snag": {
        const r = await engine.reportSnag(this.unitId, {
          description: String(args.description ?? ""), spec_code: args.spec_code ?? null, waiver_id: args.waiver_id ?? null,
          source: args.seen_on_camera ? "live_proactive_video" : "live_voice",
        });
        if (!r.waived) this.openSnagForCapture = r.snag_id ?? null;
        return r;
      }
      case "capture_evidence_frame": {
        let snagId: string | null = args.snag_id ?? this.openSnagForCapture;
        const existing = snagId ? await ctx.data.getSnag(this.unitId, snagId) : null;
        if (!existing || existing.photoKey) snagId = null;
        if (!snagId) {
          const r = await engine.reportSnag(this.unitId, { description: String(args.description ?? args.reason ?? "Defect flagged on camera"), source: "live_proactive_video" });
          if (r.waived) return r;
          return { ok: true, status: "capturing", snag_id: r.snag_id, ref: r.ref };
        }
        engine.requestCapture(this.unitId, snagId, String(args.reason ?? "capture"));
        return { ok: true, status: "capturing", snag_id: snagId };
      }
      case "get_unit_progress":
        return engine.unitProgress(this.unitId);
      default:
        return { ok: false, error: `unknown tool ${name}` };
    }
  }

  private async onClient(raw: string) {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    switch (msg.type) {
      case "audio":
        this.session?.sendRealtimeInput({ audio: { data: msg.data, mimeType: "audio/pcm;rate=16000" } });
        break;
      case "audio_end":
        this.session?.sendRealtimeInput({ audioStreamEnd: true });
        break;
      case "frame":
        this.session?.sendRealtimeInput({ video: { data: msg.data, mimeType: "image/jpeg" } });
        break;
      case "text": {
        const text = String(msg.text ?? "").trim();
        if (!text) break;
        if (this.isLive) {
          this.session!.sendClientContent({ turns: [{ role: "user", parts: [{ text }] }], turnComplete: true });
        } else {
          const elapsed = timer();
          this.send({ type: "transcript", role: "user", text });
          try {
            const r = await localIntent(this.unitId, text);
            const ms = elapsed();
            if (r.tool) {
              telemetry.record(this.unitId, "liveTool", ms, `${r.tool} · local`);
              this.send({ type: "tool", name: r.tool, args: { text }, result: r.result, ms: Math.round(ms) });
            }
            this.send({ type: "speak", text: r.say });
            this.send({ type: "transcript", role: "model", text: r.say });
          } catch (e: any) {
            await engine.logEvent(this.unitId, "tool_failed", "local-intent", null, { text, error: String(e?.message ?? e) }, "needs_review");
            this.send({ type: "speak", text: "That didn't save — flagged for review." });
          }
        }
        break;
      }
      case "reconnect":
        if (!this.isLive) await this.connect();
        break;
    }
  }

  inject(text: string) {
    if (!this.session) return false;
    try {
      this.session.sendClientContent({ turns: [{ role: "user", parts: [{ text: `[OPS SIDEBAND] ${text}` }] }], turnComplete: true });
      return true;
    } catch {
      return false;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    steering.unregister(this);
    try {
      this.session?.close();
    } catch {}
    this.session = null;
  }
}
