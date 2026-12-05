import { useCallback, useEffect, useRef, useState } from "react";
import { api, wsUrl } from "./api";
import type { UnitState } from "./types";

type Extra = (msg: any, send: (m: unknown) => void) => void;

/**
 * Loads a unit's state over REST, then keeps it live via /ws/hub (auto-reconnect).
 * Messages not about state (steer, capture_request, sim_utterance) go to `onExtra`.
 */
export function useUnit(statePath: string, hubQuery: string, onExtra?: Extra) {
  const [state, setState] = useState<UnitState | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const extraRef = useRef(onExtra);
  extraRef.current = onExtra;

  const refresh = useCallback(async () => {
    try {
      setState(await api<UnitState>(statePath));
      setError(null);
    } catch (e: any) {
      setError(e.message);
    }
  }, [statePath]);

  const send = useCallback((m: unknown) => {
    if (wsRef.current?.readyState === 1) wsRef.current.send(JSON.stringify(m));
  }, []);

  useEffect(() => {
    let stop = false;
    let retry: ReturnType<typeof setTimeout>;
    const connect = () => {
      const ws = new WebSocket(wsUrl(`/ws/hub?${hubQuery}`));
      wsRef.current = ws;
      ws.onopen = () => {
        setConnected(true);
        void refresh();
      };
      ws.onclose = () => {
        setConnected(false);
        if (!stop) retry = setTimeout(connect, 1200);
      };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        switch (m.type) {
          case "snag":
            setState((s) => {
              if (!s) return s;
              const i = s.snags.findIndex((x) => x.id === m.snag.id);
              const snags = i >= 0 ? s.snags.map((x) => (x.id === m.snag.id ? m.snag : x)) : [...s.snags, m.snag];
              return { ...s, snags };
            });
            void refreshProgress();
            break;
          case "check":
            setState((s) => (s ? { ...s, checks: [...s.checks, m.check] } : s));
            void refreshProgress();
            break;
          case "event":
            setState((s) => (s && s.role !== "owner" ? { ...s, events: [...s.events.slice(-150), m.event] } : s));
            break;
          case "unit":
            setState((s) => (s ? { ...s, unit: { ...s.unit, activeRoom: m.unit.activeRoom }, progress: { ...s.progress, activeRoom: m.unit.activeRoom } } : s));
            break;
          case "report":
            setState((s) => {
              if (!s) return s;
              const others = s.reports.filter((r) => r.id !== m.report.id);
              return { ...s, reports: [m.report, ...others].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
            });
            break;
          case "telemetry":
            setState((s) => (s ? { ...s, telemetry: { ...s.telemetry, [m.metric]: { ms: m.ms, at: m.at, note: m.note } } } : s));
            break;
          case "reset":
            void refresh();
            break;
        }
        extraRef.current?.(m, send);
      };
    };
    let progressTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshProgress = () => {
      if (progressTimer) return;
      progressTimer = setTimeout(async () => {
        progressTimer = null;
        try {
          const fresh = await api<UnitState>(statePath);
          setState((s) => (s ? { ...s, progress: fresh.progress } : fresh));
        } catch {}
      }, 250);
    };
    connect();
    return () => {
      stop = true;
      clearTimeout(retry);
      wsRef.current?.close();
    };
  }, [hubQuery, refresh, statePath]);

  return { state, connected, error, refresh, send };
}
