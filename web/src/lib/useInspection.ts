import { useCallback, useEffect, useRef, useState } from "react";
import { api, wsUrl } from "./api";
import type { InspectionState } from "./types";

type Extra = (msg: any, send: (m: unknown) => void) => void;

/**
 * Loads an inspection's state over REST, then keeps it live via /ws/hub (auto-reconnect).
 *   statePath: /api/inspections/:id/state (ops)  or  /api/t/:token/state (worker / client)
 *   hubQuery:  role=ops&inspection=:id           or  token=:token
 * Messages not about state (steer, capture_request, sim_utterance) go to `onExtra`.
 */
export function useInspection(statePath: string | null, hubQuery: string, onExtra?: Extra) {
  const [state, setState] = useState<InspectionState | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const extraRef = useRef(onExtra);
  extraRef.current = onExtra;

  const refresh = useCallback(async () => {
    if (!statePath) return;
    try {
      setState(await api<InspectionState>(statePath));
      setError(null);
    } catch (e: any) {
      setError(e.message);
    }
  }, [statePath]);

  const send = useCallback((m: unknown) => {
    if (wsRef.current?.readyState === 1) wsRef.current.send(JSON.stringify(m));
  }, []);

  useEffect(() => {
    if (!statePath) return;
    setState(null);
    let stop = false;
    let retry: ReturnType<typeof setTimeout>;
    let progressTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshProgress = () => {
      if (progressTimer) return;
      progressTimer = setTimeout(async () => {
        progressTimer = null;
        try {
          const fresh = await api<InspectionState>(statePath);
          setState((s) => (s ? { ...s, progress: fresh.progress, signoff: fresh.signoff, inspection: { ...s.inspection, status: fresh.inspection.status } } : fresh));
        } catch {}
      }, 250);
    };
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
          case "finding":
            setState((s) => {
              if (!s) return s;
              const i = s.findings.findIndex((x) => x.id === m.finding.id);
              const findings = i >= 0 ? s.findings.map((x) => (x.id === m.finding.id ? m.finding : x)) : [...s.findings, m.finding];
              return { ...s, findings };
            });
            refreshProgress();
            break;
          case "concern":
            setState((s) => {
              if (!s) return s;
              const i = s.concerns.findIndex((x) => x.id === m.concern.id);
              const concerns = i >= 0 ? s.concerns.map((x) => (x.id === m.concern.id ? m.concern : x)) : [...s.concerns, m.concern];
              return { ...s, concerns };
            });
            refreshProgress();
            break;
          case "signoff":
            setState((s) => (s ? { ...s, inspection: { ...s.inspection, signoffs: m.signoffs, status: m.status } } : s));
            break;
          case "comment":
            setState((s) => (s && !s.comments.some((x) => x.id === m.comment.id) ? { ...s, comments: [...s.comments, m.comment] } : s));
            break;
          case "check":
            setState((s) => (s ? { ...s, checks: [...s.checks, m.check] } : s));
            refreshProgress();
            break;
          case "event":
            setState((s) => (s && s.role !== "client" ? { ...s, events: [...s.events.slice(-150), m.event] } : s));
            break;
          case "active_room":
            setState((s) => (s ? { ...s, inspection: { ...s.inspection, activeRoom: m.activeRoom }, progress: { ...s.progress, activeRoom: m.activeRoom } } : s));
            refreshProgress();
            break;
          case "inspection_status":
            refreshProgress();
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
    connect();
    return () => {
      stop = true;
      clearTimeout(retry);
      wsRef.current?.close();
    };
  }, [hubQuery, refresh, statePath]);

  return { state, connected, error, refresh, send };
}
