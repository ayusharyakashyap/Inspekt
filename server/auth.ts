/**
 * Sessions + role-based access.
 *
 * Demo login: pick a persona on /login → HMAC-signed, HttpOnly session cookie (no external IdP needed for the demo).
 * Magic links (/walk/:token, /client/:token) keep working without login, scoped to one inspection.
 *
 * Access rules:
 *   admin  → everything (demo judge)
 *   ops    → every inspection of their org; may decide, set costs, generate records
 *   worker → inspections they're assigned to; may capture evidence; no decisions or costs
 *   client → inspections they're assigned to; read-only + generate record
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context } from "hono";
import { config } from "./config.js";
import { ctx } from "./ctx.js";
import type { Inspection, User } from "./types.js";

const COOKIE = "inspekt_session";
const TTL_S = 7 * 24 * 3600;
const secret = config.sessionSecret || randomBytes(32).toString("hex");
if (!config.sessionSecret) console.warn("[auth] SESSION_SECRET not set — using a per-process secret (sessions end on restart)");

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const sign = (payload: string) => createHmac("sha256", secret).update(payload).digest("base64url");

export function makeSession(userId: string) {
  const payload = b64(JSON.stringify({ uid: userId, exp: Math.floor(Date.now() / 1000) + TTL_S }));
  return `${payload}.${sign(payload)}`;
}

function readSession(value: string | undefined | null): string | null {
  if (!value) return null;
  const [payload, sig] = value.split(".");
  if (!payload || !sig) return null;
  const expected = Buffer.from(sign(payload));
  const got = Buffer.from(sig);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
  try {
    const { uid, exp } = JSON.parse(Buffer.from(payload, "base64url").toString());
    return typeof uid === "string" && exp > Date.now() / 1000 ? uid : null;
  } catch {
    return null;
  }
}

/** Parse the session cookie out of a raw Cookie header (also used for the WebSocket upgrade). */
export function cookieValue(header: string | undefined | null) {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return decodeURIComponent(v.join("="));
  }
  return null;
}

export async function userFromCookieHeader(header: string | undefined | null): Promise<User | null> {
  const uid = readSession(cookieValue(header));
  return uid ? ctx.data.getUser(uid) : null;
}

export const currentUser = (c: Context) => userFromCookieHeader(c.req.header("cookie"));

export function sessionCookie(c: Context, value: string | null) {
  const secure = (c.req.header("x-forwarded-proto") ?? new URL(c.req.url).protocol.replace(":", "")) === "https";
  const attrs = [`${COOKIE}=${value ?? ""}`, "Path=/", "HttpOnly", "SameSite=Lax", value ? `Max-Age=${TTL_S}` : "Max-Age=0", secure ? "Secure" : ""].filter(Boolean);
  c.header("set-cookie", attrs.join("; "));
}

/* ------------------------------- access rules ------------------------------- */

export type Action = "read" | "decide" | "capture" | "record" | "manage" | "concern" | "comment" | "sign";

export function can(user: User, insp: Pick<Inspection, "orgId" | "assigned">, action: Action): boolean {
  if (user.role === "admin") return true;
  if (user.orgId !== insp.orgId) return false;
  switch (user.role) {
    case "ops":
      return true;
    case "worker":
      return insp.assigned.workers.includes(user.id) && (action === "read" || action === "capture" || action === "comment" || action === "sign");
    case "client":
      return insp.assigned.clients.includes(user.id) && (action === "read" || action === "record" || action === "concern" || action === "comment" || action === "sign");
  }
}

/** Which slice of state a user gets for an inspection. */
export const scopeFor = (user: User): "ops" | "worker" | "client" => (user.role === "admin" || user.role === "ops" ? "ops" : user.role);

export class HttpError extends Error {
  constructor(readonly status: 401 | 403 | 404, message: string) {
    super(message);
  }
}

export async function requireUser(c: Context, roles?: User["role"][]) {
  const u = await currentUser(c);
  if (!u) throw new HttpError(401, "login required");
  if (roles && !roles.includes(u.role)) throw new HttpError(403, `requires role ${roles.join(" or ")}`);
  return u;
}

/** Loads the inspection and checks the action, or throws 401/403/404. */
export async function requireInspection(c: Context, inspectionId: string, action: Action) {
  const user = await requireUser(c);
  const insp = await ctx.data.getInspection(inspectionId);
  if (!insp) throw new HttpError(404, "inspection not found");
  if (!can(user, insp, action)) throw new HttpError(403, `${user.role} cannot ${action} this inspection`);
  return { user, insp };
}

/** Where each role lands after login. */
export function homeFor(user: User) {
  return { admin: "/", ops: "/ops", worker: "/jobs", client: "/me" }[user.role];
}
