import { randomUUID } from "node:crypto";
import { hub } from "../hub.js";
import { telemetry } from "../telemetry.js";

/** Anything that can inject a sideband message into an inspector's live Gemini session. */
export interface SidebandTarget {
  readonly inspectionId: string;
  readonly isLive: boolean;
  inject(text: string): boolean;
}

const sessions = new Map<string, Set<SidebandTarget>>();
const pending = new Map<string, { inspectionId: string; t0: number; via: string }>();

export const steering = {
  register(t: SidebandTarget) {
    (sessions.get(t.inspectionId) ?? sessions.set(t.inspectionId, new Set()).get(t.inspectionId)!).add(t);
  },
  unregister(t: SidebandTarget) {
    sessions.get(t.inspectionId)?.delete(t);
  },
  hasLive(inspectionId: string) {
    return [...(sessions.get(inspectionId) ?? [])].some((s) => s.isLive);
  },

  /**
   * steerInspectorVoice — push an Ops decision straight into the inspector's earbuds.
   * 1) inject into the active gemini-4-live session (model speaks it), and
   * 2) always fan out a `steer` message to /walk so it can play Web Speech TTS when no live voice is available.
   * Latency is measured until /walk acks playback/receipt.
   */
  steerInspectorVoice(inspectionId: string, text: string, t0 = performance.now()) {
    const id = randomUUID();
    let viaLive = false;
    for (const s of sessions.get(inspectionId) ?? []) {
      if (s.isLive && s.inject(text)) viaLive = true;
    }
    const delivered = hub.broadcast(inspectionId, { type: "steer", id, text, viaLive }, ["worker"]);
    const via = viaLive ? "live" : delivered > 0 ? "speech_fallback" : "queued";
    pending.set(id, { inspectionId, t0, via });
    setTimeout(() => pending.delete(id), 30_000);
    return { id, via: via as "live" | "speech_fallback" | "queued", walkClients: delivered };
  },

  ack(id: string, kind: "heard" | "received") {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    telemetry.record(p.inspectionId, "earbudSteering", performance.now() - p.t0, `${p.via} · ${kind}`);
  },
};
