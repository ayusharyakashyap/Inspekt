// Mirrors server/types.ts (kept separate so the SPA bundle has no server imports).
export type Severity = "CRITICAL" | "MAJOR" | "MINOR" | "COSMETIC";
export type Trade = "WET_WORKS_TILING" | "CARPENTRY" | "PLUMBING_SANITARY" | "ELECTRICAL" | "PAINTING_GLAZING";
export type DecisionType = "FIX_ON_SITE" | "ACCEPT_DLP" | "REQUEST_CLOSEUP";

export interface BBox { ymin: number; xmin: number; ymax: number; xmax: number }
export interface Decision { type: DecisionType; label: string; crew?: string; by: string; at: string; steeredVia?: string }
export interface Snag {
  id: string; seq: number; ref: string; room: string; transcript: string; source: string;
  status: "awaiting_evidence" | "assessing" | "assessed" | "needs_review";
  title: string; severity: Severity | null; trade: Trade | null; spec_code: string | null;
  spec_clause_cited: string | null; estimated_rectification_sgd: number | null; dlp_claim_sentence: string | null;
  bounding_box: BBox | null; rationale?: string | null; photoKey: string | null; clipKey: string | null;
  assessMode: string | null; assessModel?: string | null; assessLatencyMs: number | null;
  decision: Decision | null; createdAt: string; updatedAt: string;
}
export interface Check { id: string; room: string; item: string; specCode: string | null; status: "pass" | "acknowledged_waiver"; waiverId?: string | null; createdAt: string }
export interface EventDoc { id: string; seq: number; event_type: string; actor: string; room: string | null; payload: Record<string, any>; status: string; latency_ms: number | null; created_at: string }
export interface Room { id: string; name: string; specCodes: string[]; plannedChecks: number }
export interface Unit {
  id: string; name: string; address: string; contractSgd: number;
  parties: { inspector: string; mainCon: string; homeowners: string };
  rooms: Room[]; specs: { code: string; room: string; title: string; tolerance: string; conquasRef: string; quoteSgd: number; trade: Trade }[];
  waivers: { id: string; room: string; text: string }[]; activeRoom: string | null;
  tokens?: { inspector: string; owner: string };
}
export interface ReportStep { id: string; kind: string; title: string; detail?: string; at: string }
export interface Report { id: string; status: "running" | "completed" | "failed"; mode: string | null; interactionId: string | null; steps: ReportStep[]; htmlKey: string | null; summary: Record<string, any> | null; createdAt: string; error?: string | null }
export interface Progress {
  activeRoom: string | null;
  rooms: { room: string; passed: number; waived: number; snags: number; openSnags: number; pct: number }[];
  totals: { checks: number; waived: number; snags: number; undecided: number; exposureSgd: number };
}
export interface Platform { storage: string; storageMode: "gcp" | "local"; storageReason: string; gemini: boolean; liveModel: string; opsModel: string; managedAgent: string; region: string }
export type Telemetry = Partial<Record<"liveTool" | "neonVision" | "earbudSteering" | "opsAssistant" | "decisionTx", { ms: number; at: string; note?: string }>>;
export interface UnitState {
  role?: string; unit: Unit; snags: Snag[]; checks: Check[]; events: EventDoc[]; reports: Report[];
  progress: Progress; telemetry: Telemetry; platform: Platform;
}
