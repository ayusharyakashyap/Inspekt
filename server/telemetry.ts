import { hub } from "./hub.js";

export type Metric = "liveTool" | "vision" | "earbudSteering" | "opsAssistant" | "decisionTx";

const last: Record<string, Partial<Record<Metric, { ms: number; at: string; note?: string }>>> = {};

export const telemetry = {
  record(inspectionId: string, metric: Metric, ms: number, note?: string) {
    const v = { ms: Math.round(ms), at: new Date().toISOString(), note };
    (last[inspectionId] ??= {})[metric] = v;
    hub.broadcast(inspectionId, { type: "telemetry", metric, ...v });
  },
  snapshot(inspectionId: string) {
    return last[inspectionId] ?? {};
  },
  reset(inspectionId: string) {
    delete last[inspectionId];
  },
};

export const timer = () => {
  const t = performance.now();
  return () => performance.now() - t;
};
