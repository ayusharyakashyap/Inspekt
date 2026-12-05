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
export const sgd = (n: number | null | undefined) => (n == null ? "—" : `S$${Math.round(n).toLocaleString("en-SG")}`);
export const isEmbed = () => new URLSearchParams(location.search).has("embed");
export const timeAgo = (iso: string) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return new Date(iso).toLocaleTimeString("en-SG", { hour: "2-digit", minute: "2-digit" });
};
export const hhmmss = (iso: string) => new Date(iso).toLocaleTimeString("en-SG", { hour12: false });

export const TRADE_LABEL: Record<string, string> = {
  WET_WORKS_TILING: "Wet Works / Tiling",
  CARPENTRY: "Carpentry",
  PLUMBING_SANITARY: "Plumbing / Sanitary",
  ELECTRICAL: "Electrical",
  PAINTING_GLAZING: "Painting / Glazing",
};

export const CREW: Record<string, string[]> = {
  WET_WORKS_TILING: ["Tiler Ah Kow at #14-20 · 10m", "Tiler Muthu at Blk 88A · 25m"],
  CARPENTRY: ["Carpenter Rahman at #12-18 · 15m", "Carpenter Jun Hao · tomorrow 9am"],
  PLUMBING_SANITARY: ["Plumber Kumar at #09-22 · 20m", "Plumber Lim · 45m"],
  ELECTRICAL: ["LEW Tan at #15-11 · 25m", "Electrician Hafiz · 40m"],
  PAINTING_GLAZING: ["Painter Siva at #14-24 · 10m", "Glazier Wong · 1h"],
};
