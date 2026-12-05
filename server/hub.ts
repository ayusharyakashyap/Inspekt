import type { WebSocket } from "ws";

export type Role = "ops" | "unit" | "studio" | "walk";

interface Client {
  ws: WebSocket;
  role: Role;
  unitId: string;
}

const clients = new Set<Client>();

export const hub = {
  add(ws: WebSocket, role: Role, unitId: string) {
    const c: Client = { ws, role, unitId };
    clients.add(c);
    ws.on("close", () => clients.delete(c));
    return c;
  },
  /** Broadcast to every surface subscribed to a unit (optionally filtered by role). */
  broadcast(unitId: string, msg: Record<string, unknown>, roles?: Role[]) {
    const data = JSON.stringify(msg);
    let n = 0;
    for (const c of clients) {
      if (c.unitId !== unitId) continue;
      if (roles && !roles.includes(c.role)) continue;
      if (c.ws.readyState === 1) {
        c.ws.send(data);
        n++;
      }
    }
    return n;
  },
  count(unitId: string, role?: Role) {
    let n = 0;
    for (const c of clients) if (c.unitId === unitId && (!role || c.role === role) && c.ws.readyState === 1) n++;
    return n;
  },
};
