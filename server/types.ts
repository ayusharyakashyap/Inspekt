export type Severity = "CRITICAL" | "MAJOR" | "MINOR" | "COSMETIC";
export type Trade = "WET_WORKS_TILING" | "CARPENTRY" | "PLUMBING_SANITARY" | "ELECTRICAL" | "PAINTING_GLAZING";
export type DecisionType = "FIX_ON_SITE" | "ACCEPT_DLP" | "REQUEST_CLOSEUP";

export interface SpecItem {
  code: string;
  room: string;
  title: string;
  tolerance: string;
  conquasRef: string;
  quoteSgd: number;
  trade: Trade;
}

export interface Waiver {
  id: string;
  room: string;
  text: string;
  keywords: string[];
  signedOff: string;
}

export interface Room {
  id: string;
  name: string;
  specCodes: string[];
  plannedChecks: number;
}

export interface Unit {
  id: string;
  name: string;
  address: string;
  contractSgd: number;
  parties: { inspector: string; mainCon: string; homeowners: string };
  rooms: Room[];
  specs: SpecItem[];
  waivers: Waiver[];
  tokens: { inspector: string; owner: string };
  activeRoom: string | null;
  eventSeq: number;
  snagSeq: number;
  createdAt: string;
}

export interface BBox {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export interface Decision {
  type: DecisionType;
  label: string;
  crew?: string;
  note?: string;
  by: string;
  at: string;
  steeredVia?: "live" | "speech_fallback" | "queued";
}

export interface Snag {
  id: string;
  unitId: string;
  seq: number;
  ref: string;
  room: string;
  transcript: string;
  source: "live_voice" | "live_proactive_video" | "quick_snap" | "simulation";
  status: "awaiting_evidence" | "assessing" | "assessed" | "needs_review";
  title: string;
  severity: Severity | null;
  trade: Trade | null;
  spec_code: string | null;
  spec_clause_cited: string | null;
  estimated_rectification_sgd: number | null;
  dlp_claim_sentence: string | null;
  bounding_box: BBox | null;
  rationale?: string | null;
  photoKey: string | null;
  clipKey: string | null;
  assessMode: "gemini-4-neon" | "fast-fallback" | "heuristic" | null;
  assessModel?: string | null;
  assessLatencyMs: number | null;
  decision: Decision | null;
  decisionHistory: Decision[];
  createdAt: string;
  updatedAt: string;
}

export interface Check {
  id: string;
  unitId: string;
  room: string;
  item: string;
  specCode: string | null;
  status: "pass" | "acknowledged_waiver";
  waiverId?: string | null;
  createdAt: string;
}

export interface EventDoc {
  id: string;
  unit_id: string;
  seq: number;
  event_type: string;
  actor: string;
  room: string | null;
  payload: Record<string, unknown>;
  status: "ok" | "needs_review";
  latency_ms: number | null;
  created_at: string;
}

export interface ReportStep {
  id: string;
  kind: "reasoning" | "sandbox" | "math" | "report" | "fallback" | "info";
  title: string;
  detail?: string;
  at: string;
}

export interface Report {
  id: string;
  unitId: string;
  status: "running" | "completed" | "failed";
  mode: "managed-agent" | "neon-synthesis" | "deterministic-template" | null;
  interactionId: string | null;
  steps: ReportStep[];
  htmlKey: string | null;
  summary: Record<string, unknown> | null;
  createdAt: string;
  completedAt: string | null;
  error?: string | null;
}
