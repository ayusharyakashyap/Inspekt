/** Product style: no em dashes (or spaced en dashes) in anything a user reads. Applied to all model-written text. */
export function noDash<T>(v: T): T {
  if (typeof v === "string") {
    return v
      .replace(/\s*—\s*/g, ", ")
      .replace(/\s+–\s+/g, ", ")
      .replace(/,\s*,/g, ",")
      .replace(/^,\s*/, "") as T;
  }
  if (Array.isArray(v)) return v.map(noDash) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, noDash(x)])) as T;
  return v;
}

export const NO_DASH_RULE = "Style: never use em dashes or en dashes as punctuation; use commas, colons or full stops instead.";
