// Mirrors server/types.ts (kept separate so the SPA bundle has no server imports).
// Domain vocabulary (rooms, severities, categories, resolutions, labels) comes from `inspection.template`, never hardcode it.

export type InspectionType = "renovation_handover" | "pre_handover" | "move_in" | "move_out" | "pre_pack" | "unpack";
export type Tone = "critical" | "major" | "minor" | "cosmetic";

export interface SeverityDef { id: string; label: string; description: string; slaDays?: number; tone: Tone }
export interface CategoryDef { id: string; label: string; crews?: string[] }
export interface ChecklistItem { code: string; room: string; title: string; standard: string; reference?: string; category: string }
export interface RoomDef { id: string; name: string; aliases?: string[]; checklistCodes: string[]; plannedChecks: number }
export interface ResolutionDef { id: string; label: string; speak: string; tone: "go" | "neutral" | "warn"; withCrew?: boolean; requestsCapture?: boolean; closes?: boolean }
export interface Vocabulary { worker: string; finding: string; findings: string; findingPrefix: string; client: string; ops: string; knownCondition: string; reportTitle: string }

export interface InspectionTemplate {
  id: string; orgId: string; type: InspectionType; name: string; description: string; version: number;
  vocabulary: Vocabulary; severities: SeverityDef[]; categories: CategoryDef[]; resolutions: ResolutionDef[];
  rooms: RoomDef[]; checklist: ChecklistItem[]; baselineType?: InspectionType; commercial?: { retentionPct: number };
}

export interface KnownCondition { id: string; room: string; text: string; signedOff: string; source: "waiver" | "baseline"; baselineFindingRef?: string }

export interface Inspection {
  id: string; orgId: string; propertyId: string; type: InspectionType; title: string;
  property: { name: string; address: string };
  parties: { worker: string; ops: string; client: string };
  status: "scheduled" | "in_progress" | "completed"; scheduledFor: string;
  template: InspectionTemplate; knownConditions: KnownCondition[];
  contractValue: number | null; currency: string; baselineInspectionId: string | null;
  /** Only present for ops. */
  tokens?: { worker: string; client: string };
  activeRoom: string | null;
  signoffs?: SignOff[];
}

export type SignParty = "worker" | "client" | "ops";
export interface SignSnapshot { findings: number; open: number; openRefs: string[]; openConcerns: number; evidenceItems: number; lastEventSeq: number }
/** One signature: who, the exact statement agreed to, and what was open at that moment. */
export interface SignOff {
  party: SignParty; name: string; userId: string | null; via: "session" | "magic_link" | "simulation" | "seed";
  statement: string; note: string | null; snapshot: SignSnapshot; at: string;
}

export interface BBox { ymin: number; xmin: number; ymax: number; xmax: number }
export interface EvidenceItem { kind: "photo" | "clip"; key: string; sha256: string; bytes: number; contentType: string; uploadedBy: string; uploadedAt: string }
export interface Decision { type: string; label: string; crew?: string; note?: string; by: string; at: string; steeredVia?: string }
export interface CostEntry { amount: number; currency: string; note?: string; by: string; at: string }

/** Comparison with the baseline inspection. States what the earlier record shows — never liability. */
export interface BaselineComparison {
  verdict: "new" | "pre_existing" | "worsened" | "no_baseline";
  basis: "photo" | "checklist_pass" | "text_note" | "none";
  confidence: "high" | "medium" | "low";
  explanation: string; indicativeSigns: string | null;
  baselineInspectionId: string; baselineInspectionTitle: string; baselineAt: string;
  baselineRef: string | null; baselineText: string | null; baselinePhotoKey: string | null; baselinePhotoSha256: string | null;
  mode: "gemini" | "heuristic"; model: string | null; at: string;
}

export interface Finding {
  id: string; inspectionId: string; seq: number; ref: string; room: string; transcript: string; source: string;
  status: "awaiting_evidence" | "assessing" | "assessed" | "needs_review";
  title: string; severity: string | null; category: string | null; checklistCode: string | null;
  standardCited: string | null; recordNote: string | null; boundingBox: BBox | null; rationale: string | null;
  photoKey: string | null; clipKey: string | null; evidence: EvidenceItem[];
  assessMode: "gemini" | "fast-fallback" | "heuristic" | null; assessModel: string | null; assessLatencyMs: number | null;
  cost: CostEntry | null; decision: Decision | null; decisionHistory: Decision[];
  /** null when the inspection has no baseline, or until compared (arrives a moment after assessment). */
  baseline: BaselineComparison | null;
  relatedKnownConditionId: string | null;
  createdAt: string; updatedAt: string;
}
export interface Check { id: string; room: string; item: string; checklistCode: string | null; status: "pass" | "known_condition"; knownConditionId?: string | null; createdAt: string }
export interface EventDoc { id: string; seq: number; event_type: string; actor: string; room: string | null; payload: Record<string, any>; status: string; latency_ms: number | null; created_at: string }
export interface ReportStep { id: string; kind: string; title: string; detail?: string; at: string }
export interface Report { id: string; status: "running" | "completed" | "failed"; mode: string | null; steps: ReportStep[]; htmlKey: string | null; summary: Record<string, any> | null; createdAt: string; error?: string | null }
export interface Progress {
  activeRoom: string | null;
  rooms: { room: string; passed: number; known: number; findings: number; openFindings: number; pct: number }[];
  totals: { checks: number; known: number; findings: number; open: number; undecided: number; costTotal: number; uncosted: number; currency: string };
}
export interface Platform { storage: string; storageMode: "gcp" | "local"; storageReason: string; gemini: boolean; liveModel: string; opsModel: string; fastModel: string; models: Record<"assess" | "compare" | "triage" | "assistant" | "record", string>; region: string }
export type Telemetry = Partial<Record<"liveTool" | "vision" | "earbudSteering" | "opsAssistant" | "decisionTx", { ms: number; at: string; note?: string }>>;

/** AI triage draft of a client concern. Ops-only: null for clients and workers. */
export interface ConcernTriage {
  kind: "duplicate" | "known_condition" | "new_issue" | "question";
  relatedFindingId: string | null; relatedFindingRef: string | null; relatedKnownConditionId: string | null;
  severity: string | null; category: string | null; checklistCode: string | null;
  summary: string; suggestedReply: string; confidence: "high" | "medium" | "low";
  mode: "gemini" | "heuristic"; model: string | null; at: string;
}
export interface Concern {
  id: string; inspectionId: string; seq: number; ref: string;
  raisedBy: { userId: string | null; name: string; via: "session" | "magic_link" | "simulation" };
  room: string | null; text: string; photoKey: string | null; evidence: EvidenceItem[];
  status: "triaging" | "open" | "responded" | "resolved";
  triage: ConcernTriage | null; linkedFindingId: string | null; linkedFindingRef: string | null;
  createdAt: string; updatedAt: string;
}
/** A comment on a finding or concern thread. threadId = finding id or concern id. */
export interface Comment {
  id: string; inspectionId: string; threadType: "finding" | "concern"; threadId: string;
  author: { userId: string | null; name: string; role: Role | "system" };
  text: string; aiDrafted: boolean; createdAt: string;
}

export interface InspectionState {
  role: "ops" | "worker" | "client";
  /** Present when loaded with a session (not via a magic link). */
  user?: User;
  inspection: Inspection;
  baseline: { id: string; title: string; scheduledFor: string; status: string } | null;
  findings: Finding[]; checks: Check[]; events: EventDoc[]; reports: Report[];
  concerns: Concern[]; comments: Comment[];
  /** Statement each party would sign, which parties complete the inspection, and what is open right now. */
  signoff: { statements: Record<SignParty, string>; required: SignParty[]; current: SignSnapshot };
  progress: Progress; telemetry: Telemetry; platform: Platform;
}

export interface InspectionSummary {
  id: string; orgId: string; type: InspectionType; title: string; status: Inspection["status"]; scheduledFor: string;
  property: Inspection["property"]; parties: Inspection["parties"]; templateName: string; vocabulary: Vocabulary;
  baselineInspectionId: string | null; activeRoom: string | null; totals: Progress["totals"]; liveWorker: boolean;
  /** Only from /api/me/inspections: where this user should open it. */
  link?: string;
}
export interface OrgSummary {
  id: string; name: string; kind: string; currency: string;
  templates: { id: string; type: InspectionType; name: string; description: string; version: number }[];
  inspections: InspectionSummary[];
}

/* --------------------------------- auth --------------------------------- */

export type Role = "worker" | "ops" | "client" | "admin";
export interface User { id: string; name: string; title: string; role: Role; orgId: string | null }
export interface Me { user: User | null; org?: { id: string; name: string; kind: string } | null; home?: string; demoMode: boolean }
export interface Personas { admin: User[]; orgs: { id: string; name: string; kind: string; users: User[] }[] }
