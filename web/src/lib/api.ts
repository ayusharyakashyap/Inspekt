import type { Inspection } from "./types";

export async function api<T = any>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(path, {
    ...rest,
    method: rest.method ?? (json !== undefined ? "POST" : "GET"),
    headers: json !== undefined ? { "content-type": "application/json", ...(rest.headers ?? {}) } : rest.headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as any)?.error ?? `HTTP ${res.status}`);
  return data as T;
}

export const wsUrl = (p: string) => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${p}`;
export const mediaUrl = (key: string | null | undefined) => (key ? `/media/${key.split("/").map(encodeURIComponent).join("/")}` : "");
export const money = (currency: string, n: number | null | undefined) => (n == null ? "Not set" : `${currency} ${Math.round(n).toLocaleString("en-SG")}`);
export const isEmbed = () => new URLSearchParams(location.search).has("embed");
export const timeAgo = (iso: string) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return new Date(iso).toLocaleTimeString("en-SG", { hour: "2-digit", minute: "2-digit" });
};
export const hhmmss = (iso: string) => new Date(iso).toLocaleTimeString("en-SG", { hour12: false });

/* Template lookups, labels always come from the inspection's template. */
export const severityOf = (i: Inspection | undefined, id: string | null) => i?.template.severities.find((s) => s.id === id) ?? null;
export const categoryOf = (i: Inspection | undefined, id: string | null) => i?.template.categories.find((c) => c.id === id) ?? null;
export const shortHash = (h: string) => `${h.slice(0, 8)}…${h.slice(-4)}`;
