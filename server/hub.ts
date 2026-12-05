import type { WebSocket } from "ws";

/** Socket audiences. `worker` = field app (/walk), `client` = client portal, `ops`/`studio` = console views. */
export type HubRole = "ops" | "client" | "studio" | "worker";

interface Client {
  ws: WebSocket;
  role: HubRole;
  /** Subscribed to one inspection… */
  inspectionId: string | null;
  /** …or to every inspection of an org (ops portfolio view). */
  orgId: string | null;
}

const clients = new Set<Client>();
/** inspectionId → orgId, so org-level subscribers receive inspection events. */
const orgOf = new Map<string, string>();

export const hub = {
  registerInspection(inspectionId: string, orgId: string) {
    orgOf.set(inspectionId, orgId);
  },
  add(ws: WebSocket, role: HubRole, sub: { inspectionId?: string | null; orgId?: string | null }) {
    const c: Client = { ws, role, inspectionId: sub.inspectionId ?? null, orgId: sub.orgId ?? null };
    clients.add(c);
    ws.on("close", () => clients.delete(c));
    return c;
  },
  /**
   * Broadcast to every surface subscribed to an inspection (or to its org), optionally filtered by role.
   * Every message is stamped with `inspectionId` so org-level subscribers can route it.
   */
  broadcast(inspectionId: string, msg: Record<string, unknown>, roles?: HubRole[]) {
    const data = JSON.stringify({ inspectionId, ...msg });
    const org = orgOf.get(inspectionId);
    let n = 0;
    for (const c of clients) {
      const match = c.inspectionId === inspectionId || (!!org && c.orgId === org && !c.inspectionId);
      if (!match) continue;
      if (roles && !roles.includes(c.role)) continue;
      if (c.ws.readyState === 1) {
        c.ws.send(data);
        n++;
      }
    }
    return n;
  },
  count(inspectionId: string, role?: HubRole) {
    let n = 0;
    for (const c of clients) if (c.inspectionId === inspectionId && (!role || c.role === role) && c.ws.readyState === 1) n++;
    return n;
  },
};
