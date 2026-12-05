/**
 * /ws/live, the field worker's earbuds.
 * Browser streams 16kHz PCM (+ 1 FPS JPEG when Live Eyes is on) → this proxy → GEMINI_LIVE_MODEL
 * (proactiveAudio + proactiveVideo). Tools and system prompt are generated from the inspection's template;
 * tool calls run against the same findingEngine as every other surface.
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
import * as engine from "./findingEngine.js";
import type { Inspection } from "../types.js";
import { noDash, NO_DASH_RULE } from "../text.js";

function toolsFor(insp: Inspection): FunctionDeclaration[] {
  const v = insp.template.vocabulary;
  const f = v.finding.toLowerCase();
  return [
    {
      name: "set_active_room",
      description: `Call when the ${v.worker.toLowerCase()} names or enters a room (e.g. 'Entering Kitchen'). Loads that room's checklist items and known pre-existing conditions.`,
      parameters: { type: Type.OBJECT, properties: { room: { type: Type.STRING } }, required: ["room"] },
    },
    {
      name: "log_check",
      description: "Log a PASSING check (item is in acceptable condition / within standard). Reply with one word: 'Logged.'",
      parameters: {
        type: Type.OBJECT,
        properties: { item: { type: Type.STRING }, checklist_code: { type: Type.STRING, nullable: true } },
        required: ["item"],
      },
    },
    {
      name: "report_finding",
      description: `Report a suspected ${f}. The server checks known pre-existing conditions (${v.knownCondition.toLowerCase()}) first. If 'known' is true, say the returned 'say' text and move on. If a new ${f} opens, the HD photo + 5s clip are captured automatically. If a known condition has clearly got worse, do NOT pass known_condition_id — describe the change (e.g. "the chip is bigger now").`,
      parameters: {
        type: Type.OBJECT,
        properties: {
          description: { type: Type.STRING, description: "What is wrong, in plain words, with any measurement or size heard" },
          checklist_code: { type: Type.STRING, nullable: true },
          known_condition_id: { type: Type.STRING, nullable: true },
          seen_on_camera: { type: Type.BOOLEAN, description: "true if you spotted it yourself on the video feed" },
        },
        required: ["description"],
      },
    },
    {
      name: "capture_evidence_frame",
      description: `Capture a high-res still + the last ~5 seconds of video for a ${f}. Use when told 'snap this' / 'look at this', or when you proactively see an issue on camera. Pass finding_id if one is already open, otherwise a description to open one.`,
      parameters: {
        type: Type.OBJECT,
        properties: { finding_id: { type: Type.STRING, nullable: true }, description: { type: Type.STRING, nullable: true }, reason: { type: Type.STRING } },
        required: ["reason"],
      },
    },
    {
      name: "get_progress",
      description: `Room-by-room progress, open ${v.findings.toLowerCase()} and how many await an ops decision. Use when asked 'how are we doing' or 'what's left'.`,
      parameters: { type: Type.OBJECT, properties: {} },
    },
  ];
}

function systemInstruction(insp: Inspection) {
  const t = insp.template;
  const v = t.vocabulary;
  const f = v.finding.toLowerCase();
  return `You are Inspekt, a hands-free inspection co-pilot in the earbuds of ${insp.parties.worker} (${v.worker}), running a "${t.name}" at ${insp.property.name} (${insp.property.address}) for ${v.client.toLowerCase()} ${insp.parties.client}. Operations: ${insp.parties.ops}.
${t.liveBrief} Be terse: 1–2 short sentences, no filler.
Rooms: ${t.rooms.map((r) => r.name).join(", ")}.
Checklist: ${t.checklist.map((c) => `${c.code} ${c.title} (${c.standard})`).join("; ")}.
Known pre-existing conditions (${v.knownCondition}): ${insp.knownConditions.map((k) => `${k.id} [${k.room}] ${k.text}`).join("; ") || "none"}.
${NO_DASH_RULE}
Rules:
- Naming/entering a room → set_active_room.
- A passing item → log_check, then say only "Logged."
- A suspected ${f} → report_finding. If the result says known, say its 'say' text. If a ${f} opened, say the 'say' text briefly.
- Even when it sounds like one of the known pre-existing conditions above, still call report_finding: the server matches it and records the acknowledgement for the audit trail. Never skip the tool call or decide it yourself.
- "Snap this" / "Look at this" → capture_evidence_frame.${insp.baselineInspectionId ? `
- This inspection is compared against an earlier one. Never say who is liable; the comparison and decision happen on the Ops side.` : ""}
- You may receive 1 FPS camera frames. If you clearly see a ${f} (gap, chip, crack, dent, scratch, stain, peeling, leak, missing part), speak up proactively ("Hold on, I see …") and call report_finding with seen_on_camera=true. Do not comment on ordinary frames.
- Never mention or estimate costs or prices.
- Ignore background chatter that is not addressed to you.
- Never claim something was logged unless the tool result says ok.
- Messages beginning "[OPS SIDEBAND]" come from ${v.ops}. Announce them immediately in one sentence, starting with "Ops:".`;
}

/* --------------------------- local intent fallback --------------------------- */

const DEFECT = /\b(gap|crack|cracked|hollow|chip|chipped|peel|peeling|lifting|scratch|scratched|scuff|scuffed|dent|dented|leak|leaking|stain|stained|uneven|lippage|loose|missing|capped|not working|defect|damage|damaged|broken|torn|misalign|gaps|rust|mould|mold|seal|hole|holes)\b/i;
const PASS = /\b(pass|ok|okay|flush|tested|good|fine|no issue|working|aligned|clean|intact|all good|looks good)\b/i;
const SNAP = /\b(snap( this)?|look at this|capture|take (a )?photo)\b/i;
const ROOM = /\b(entering|enter|in the|now in|moving to|going to|into)\b/i;

export async function localIntent(inspectionId: string, text: string) {
  const insp = await engine.mustInspection(inspectionId);
  const t = text.trim();
  if (/\b(progress|how are we doing|what'?s left|status)\b/i.test(t)) {
    const p = await engine.inspectionProgress(inspectionId);
    return { tool: "get_progress", result: p, say: `${p.totals.checks} checks passed, ${p.totals.findings} ${insp.template.vocabulary.findings.toLowerCase()}, ${p.totals.undecided} awaiting Ops.` };
  }
  const room = engine.matchRoom(insp, t);
  if (room && (ROOM.test(t) || t.split(/\s+/).length <= 4) && !DEFECT.test(t)) {
    const r = await engine.setActiveRoom(inspectionId, room.name);
    return { tool: "set_active_room", result: r, say: r.ok ? `${room.name}. ${r.checklist?.length ?? 0} checklist items loaded.` : r.error };
  }
  if (SNAP.test(t) && !DEFECT.test(t)) {
    const findings = await ctx.data.listFindings(inspectionId);
    const open = [...findings].reverse().find((f) => !f.photoKey);
    if (open) {
      engine.requestCapture(inspectionId, open.id, t);
      return { tool: "capture_evidence_frame", result: { finding_id: open.id }, say: "Capturing." };
    }
    const r = await engine.reportFinding(inspectionId, { description: `Flagged: ${insp.activeRoom ?? "unit"} item`, source: "quick_snap" });
    return { tool: "capture_evidence_frame", result: r, say: "Capturing." };
  }
  if (DEFECT.test(t)) {
    const r = await engine.reportFinding(inspectionId, { description: t, source: "live_voice" });
    return { tool: "report_finding", result: r, say: r.say };
  }
  if (PASS.test(t)) {
    const r = await engine.logCheck(inspectionId, { item: t });
    return { tool: "log_check", result: r, say: r.ok ? "Logged." : r.error };
  }
  await engine.logEvent(inspectionId, "utterance_unparsed", "worker", insp.activeRoom, { text: t }, "needs_review");
  return { tool: null, result: null, say: "Didn't catch a check or an issue. Noted for review." };
}

/* ------------------------------ live session ------------------------------ */

export class LiveInspectorSession implements SidebandTarget {
  private session: Session | null = null;
  private closed = false;
  private reconnects = 0;
  mode: "connecting" | "gemini-live" | "local-intent" = "connecting";
  private openFindingForCapture: string | null = null;

  constructor(private ws: WebSocket, readonly inspectionId: string) {}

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
    if (!ai) return this.degrade("GEMINI_API_KEY not configured, local intent engine + browser speech");
    const insp = await engine.mustInspection(this.inspectionId);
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
            systemInstruction: systemInstruction(insp),
            tools: [{ functionDeclarations: toolsFor(insp) }],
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
        "gemini live connect",
      );
      this.mode = "gemini-live";
      this.reconnects = 0;
      this.send({ type: "status", mode: "gemini-live", model: config.liveModel, proactiveVideo: true });
      await engine.logEvent(this.inspectionId, "live_session_started", "system", insp.activeRoom, { model: config.liveModel });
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
      this.send({ type: "status", mode: "connecting", reason: `live session closed (${reason || "timeout"}), reconnecting` });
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
    if (sc?.outputTranscription?.text) this.send({ type: "transcript", role: "model", text: noDash(sc.outputTranscription.text) });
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
        await engine.logEvent(this.inspectionId, "tool_failed", "gemini-live", null, { tool: fc.name, args: fc.args ?? {}, error: result.error }, "needs_review");
      }
      const ms = elapsed();
      telemetry.record(this.inspectionId, "liveTool", ms, fc.name ?? "");
      this.send({ type: "tool", name: fc.name, args: fc.args, result, ms: Math.round(ms) });
      responses.push({ id: fc.id, name: fc.name, response: { output: result } });
    }
    this.session?.sendToolResponse({ functionResponses: responses });
  }

  private async runTool(name: string, args: Record<string, any>) {
    switch (name) {
      case "set_active_room":
        return engine.setActiveRoom(this.inspectionId, String(args.room ?? ""));
      case "log_check":
        return engine.logCheck(this.inspectionId, { item: String(args.item ?? ""), checklist_code: args.checklist_code ?? null });
      case "report_finding": {
        const r = await engine.reportFinding(this.inspectionId, {
          description: String(args.description ?? ""), checklist_code: args.checklist_code ?? null, known_condition_id: args.known_condition_id ?? null,
          source: args.seen_on_camera ? "live_proactive_video" : "live_voice",
        });
        if (!r.known) this.openFindingForCapture = r.finding_id ?? null;
        return r;
      }
      case "capture_evidence_frame": {
        // An explicit finding_id may collect more evidence; an implicit "last opened" one only if it has no photo yet.
        let findingId: string | null = null;
        if (args.finding_id) findingId = (await ctx.data.getFinding(this.inspectionId, String(args.finding_id))) ? String(args.finding_id) : null;
        else if (this.openFindingForCapture) {
          const open = await ctx.data.getFinding(this.inspectionId, this.openFindingForCapture);
          if (open && !open.photoKey) findingId = open.id;
        }
        if (!findingId) {
          const r = await engine.reportFinding(this.inspectionId, { description: String(args.description ?? args.reason ?? "Issue flagged on camera"), source: "live_proactive_video" });
          if (r.known) return r;
          return { ok: true, status: "capturing", finding_id: r.finding_id, ref: r.ref };
        }
        engine.requestCapture(this.inspectionId, findingId, String(args.reason ?? "capture"));
        return { ok: true, status: "capturing", finding_id: findingId };
      }
      case "get_progress":
        return engine.inspectionProgress(this.inspectionId);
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
            const r = await localIntent(this.inspectionId, text);
            const ms = elapsed();
            if (r.tool) {
              telemetry.record(this.inspectionId, "liveTool", ms, `${r.tool} · local`);
              this.send({ type: "tool", name: r.tool, args: { text }, result: r.result, ms: Math.round(ms) });
            }
            this.send({ type: "speak", text: r.say });
            this.send({ type: "transcript", role: "model", text: r.say });
          } catch (e: any) {
            await engine.logEvent(this.inspectionId, "tool_failed", "local-intent", null, { text, error: String(e?.message ?? e) }, "needs_review");
            this.send({ type: "speak", text: "That didn't save. Flagged for review." });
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
