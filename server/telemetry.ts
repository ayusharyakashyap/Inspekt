import { hub } from "./hub.js";

export type Metric = "liveTool" | "neonVision" | "earbudSteering" | "opsAssistant" | "decisionTx";

const last: Record<string, Partial<Record<Metric, { ms: number; at: string; note?: string }>>> = {};

export const telemetry = {
  record(unitId: string, metric: Metric, ms: number, note?: string) {
    const v = { ms: Math.round(ms), at: new Date().toISOString(), note };
    (last[unitId] ??= {})[metric] = v;
    hub.broadcast(unitId, { type: "telemetry", metric, ...v });
  },
  snapshot(unitId: string) {
    return last[unitId] ?? {};
  },
  reset(unitId: string) {
    delete last[unitId];
  },
};

export const timer = () => {
  const t = performance.now();
  return () => performance.now() - t;
};
