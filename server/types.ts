/**
 * Inspekt domain model.
 *
 *   Org ─┬─ InspectionTemplate (per org × inspection type: rooms, checklist, severities, categories, resolutions)
 *        ├─ Property
 *        └─ Inspection (one visit; freezes a snapshot of its template) ─┬─ Finding (+ evidence with SHA-256)
 *                                                                       ├─ Check
 *                                                                       ├─ EventDoc (append-only)
 *                                                                       └─ Report
 *
 * Nothing in the code knows about BTOs, movers or tenancies — that all lives in template data (server/seed.ts).
 */

/** worker = on-site (inspector, agent, crew lead) · ops = the company's back office · client = homeowner / tenant / customer · admin = demo judge (all orgs). */
export type Role = "worker" | "ops" | "client" | "admin";

export interface User {
  id: string;
  name: string;
  /** Short job title shown on the persona picker, e.g. "Move Coordinator". */
  title: string;
  role: Role;
  /** null only for admin. */
  orgId: string | null;
  email?: string;
}

export type InspectionType =
  | "renovation_handover"
  | "pre_handover"
  | "move_in"
  | "move_out"
  | "pre_pack"
  | "unpack";

export type OrgKind = "renovation_contractor" | "property_agency" | "movers";

export interface Org {
  id: string;
  name: string;
  kind: OrgKind;
  currency: string;
}

export interface Property {
  id: string;
  orgId: string;
  name: string;
  address: string;
  client: string;
}

/* ------------------------------- templates -------------------------------- */

export interface SeverityDef {
  id: string;
  label: string;
  description: string;
  /** Days ops has to resolve a finding of this severity (optional, drives the SLA schedule in reports). */
  slaDays?: number;
  /** UI color hint. */
  tone: "critical" | "major" | "minor" | "cosmetic";
}

export interface CategoryDef {
  id: string;
  label: string;
  /** Crew / assignee suggestions shown as chips when ops picks a resolution with `withCrew`. */
  crews?: string[];
}

export interface ChecklistItem {
  code: string;
  room: string;
  title: string;
  /** The standard / tolerance / expected condition the item is judged against. */
  standard: string;
  /** Optional external reference (e.g. "BCA CONQUAS §4.1", "Tenancy clause 7(b)"). */
  reference?: string;
  category: string;
  /** Words that hint an utterance is about this item (local fallback matching only). */
  keywords?: string[];
  /** Used only when Gemini is unavailable. */
  fallback?: { severity: string; finding: string };
}

export interface RoomDef {
  id: string;
  name: string;
  aliases?: string[];
  checklistCodes: string[];
  plannedChecks: number;
}

export interface ResolutionDef {
  id: string;
  label: string;
  /** What the worker hears. Placeholders: {ref} {title} {crew} {finding}. */
  speak: string;
  tone: "go" | "neutral" | "warn";
  withCrew?: boolean;
  /** Asks the worker's device to capture more evidence. */
  requestsCapture?: boolean;
  /** Counts as resolved/closed for progress. */
  closes?: boolean;
}

export interface Vocabulary {
  worker: string; // "Inspector" | "Packer" | "Agent"
  finding: string; // "Snag" | "Damage" | "Defect"
  findings: string;
  findingPrefix: string; // "SN" → SN-001
  client: string; // "Homeowner" | "Tenant" | "Customer"
  ops: string; // "Main-Con Ops" | "Agency Ops" | "Move Coordinator"
  knownCondition: string; // "Waiver" | "Move-in condition" | "Pre-existing"
  reportTitle: string;
}

export interface InspectionTemplate {
  id: string;
  orgId: string;
  type: InspectionType;
  name: string;
  description: string;
  version: number;
  vocabulary: Vocabulary;
  severities: SeverityDef[];
  categories: CategoryDef[];
  resolutions: ResolutionDef[];
  rooms: RoomDef[];
  checklist: ChecklistItem[];
  /** Domain persona + standard for the Gemini assessor (e.g. "BCA CONQUAS-accredited assessor…"). */
  assessorBrief: string;
  /** Extra guidance appended to the Gemini Live system instruction. */
  liveBrief: string;
  /** This inspection type is compared against an earlier inspection of this type (e.g. move_out ← move_in). */
  baselineType?: InspectionType;
  /** Optional retention holdback for contract-based inspections (applied to ops-entered costs only). */
  commercial?: { retentionPct: number };
}

/* ------------------------------- inspections ------------------------------ */

/** A pre-existing, already-accepted condition (signed waiver, or a finding carried over from a baseline inspection). */
export interface KnownCondition {
  id: string;
  room: string;
  text: string;
  keywords: string[];
  signedOff: string;
  source: "waiver" | "baseline";
  baselineFindingRef?: string;
}

export interface Inspection {
  id: string;
  orgId: string;
  propertyId: string;
  type: InspectionType;
  title: string;
  property: { name: string; address: string };
  parties: { worker: string; ops: string; client: string };
  status: "scheduled" | "in_progress" | "completed";
  scheduledFor: string;
  /** Frozen copy of the template at creation — the record shows exactly which standard was applied. */
  template: InspectionTemplate;
  knownConditions: KnownCondition[];
  contractValue: number | null;
  currency: string;
  baselineInspectionId: string | null;
  /** Magic-link tokens (/walk/:token, /client/:token) — work without login, scoped to this inspection. */
  tokens: { worker: string; client: string };
  /** Users assigned to this inspection. Ops users see every inspection of their org. */
  assigned: { workers: string[]; clients: string[] };
  activeRoom: string | null;
  eventSeq: number;
  findingSeq: number;
  /** Optional for inspections stored before concerns existed. */
  concernSeq?: number;
  /** Who signed, what they agreed to, and what was open at that moment. Optional for older docs. */
  signoffs?: SignOff[];
  createdAt: string;
}

export type SignParty = "worker" | "client" | "ops";

export interface SignOff {
  party: SignParty;
  name: string;
  userId: string | null;
  via: "session" | "magic_link" | "simulation" | "seed";
  /** The exact statement shown when signing. */
  statement: string;
  note: string | null;
  /** State of the record at the moment of signing, so later changes are visible on the record. */
  snapshot: { findings: number; open: number; openRefs: string[]; openConcerns: number; evidenceItems: number; lastEventSeq: number };
  at: string;
}

export interface BBox {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export interface EvidenceItem {
  kind: "photo" | "clip";
  key: string;
  /** SHA-256 of the exact bytes stored, hex. Recorded at upload, before anything else touches the file. */
  sha256: string;
  bytes: number;
  contentType: string;
  uploadedBy: string;
  uploadedAt: string;
}

export interface Decision {
  /** A ResolutionDef id from the inspection's template. */
  type: string;
  label: string;
  crew?: string;
  note?: string;
  by: string;
  at: string;
  steeredVia?: "live" | "speech_fallback" | "queued";
}

/** Set only by ops — the AI never proposes costs. */
export interface CostEntry {
  amount: number;
  currency: string;
  note?: string;
  by: string;
  at: string;
}

/**
 * How a finding compares with the baseline inspection (move-out ← move-in, unpack ← pre-pack).
 * The AI states what the record shows — never who is liable. Without a baseline record it says so.
 */
export interface BaselineComparison {
  verdict: "new" | "pre_existing" | "worsened" | "no_baseline";
  /** What the verdict rests on: a baseline photo, a passing check, a text note, or nothing. */
  basis: "photo" | "checklist_pass" | "text_note" | "none";
  confidence: "high" | "medium" | "low";
  explanation: string;
  /** Only when there is no baseline: age clues read from the photo itself (indicative only). */
  indicativeSigns: string | null;
  baselineInspectionId: string;
  baselineInspectionTitle: string;
  baselineAt: string;
  /** The baseline record relied on: a finding ref (MI-001) or a checklist code of a passing check (MR-01). */
  baselineRef: string | null;
  baselineText: string | null;
  baselinePhotoKey: string | null;
  baselinePhotoSha256: string | null;
  mode: "gemini" | "heuristic";
  model: string | null;
  at: string;
}

export type FindingSource = "live_voice" | "live_proactive_video" | "quick_snap" | "simulation" | "client_concern";

export interface Finding {
  id: string;
  inspectionId: string;
  seq: number;
  ref: string;
  room: string;
  transcript: string;
  source: FindingSource;
  status: "awaiting_evidence" | "assessing" | "assessed" | "needs_review";
  title: string;
  /** SeverityDef id from the template. */
  severity: string | null;
  /** CategoryDef id from the template. */
  category: string | null;
  checklistCode: string | null;
  /** Standard / clause the finding is judged against, with observed vs expected. */
  standardCited: string | null;
  /** One formal sentence suitable for the written record / a notice to the responsible party. */
  recordNote: string | null;
  boundingBox: BBox | null;
  rationale: string | null;
  /** Latest photo / clip (convenience for UI); full history is in `evidence`. */
  photoKey: string | null;
  clipKey: string | null;
  evidence: EvidenceItem[];
  assessMode: "gemini" | "fast-fallback" | "heuristic" | null;
  assessModel: string | null;
  assessLatencyMs: number | null;
  cost: CostEntry | null;
  /** Set when the inspection has a baseline (null otherwise, or until compared). */
  baseline: BaselineComparison | null;
  /** A baseline known condition this finding may be a change to (e.g. "tile chip is worse now"). */
  relatedKnownConditionId: string | null;
  decision: Decision | null;
  decisionHistory: Decision[];
  createdAt: string;
  updatedAt: string;
}

export interface Check {
  id: string;
  inspectionId: string;
  room: string;
  item: string;
  checklistCode: string | null;
  status: "pass" | "known_condition";
  knownConditionId?: string | null;
  createdAt: string;
}

export interface EventDoc {
  id: string;
  inspection_id: string;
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
  inspectionId: string;
  status: "running" | "completed" | "failed";
  mode: "managed-agent" | "gemini-synthesis" | "deterministic-template" | null;
  interactionId: string | null;
  steps: ReportStep[];
  htmlKey: string | null;
  summary: Record<string, unknown> | null;
  createdAt: string;
  completedAt: string | null;
  error?: string | null;
}

/* --------------------------- client concerns + threads --------------------------- */

/** Gemini's read of a client concern. Ops sees all of it; clients never see the triage or the draft. */
export interface ConcernTriage {
  /** duplicate = already recorded as a finding · known_condition = a waiver / baseline condition · new_issue · question = not a defect report */
  kind: "duplicate" | "known_condition" | "new_issue" | "question";
  relatedFindingId: string | null;
  relatedFindingRef: string | null;
  relatedKnownConditionId: string | null;
  severity: string | null;
  category: string | null;
  checklistCode: string | null;
  summary: string;
  /** Draft for Ops to edit and send. Never promises outcomes, liability or costs. */
  suggestedReply: string;
  confidence: "high" | "medium" | "low";
  mode: "gemini" | "heuristic";
  model: string | null;
  at: string;
}

export interface Concern {
  id: string;
  inspectionId: string;
  seq: number;
  ref: string; // CC-001
  raisedBy: { userId: string | null; name: string; via: "session" | "magic_link" | "simulation" };
  room: string | null;
  text: string;
  photoKey: string | null;
  evidence: EvidenceItem[];
  status: "triaging" | "open" | "responded" | "resolved";
  triage: ConcernTriage | null;
  /** Set when Ops converts the concern into a finding. */
  linkedFindingId: string | null;
  linkedFindingRef: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A message on a finding or concern thread (Ops ↔ client ↔ worker). */
export interface Comment {
  id: string;
  inspectionId: string;
  threadType: "finding" | "concern";
  threadId: string;
  author: { userId: string | null; name: string; role: Role | "system" };
  text: string;
  /** Ops sent an AI-drafted reply (edited or not). */
  aiDrafted: boolean;
  createdAt: string;
}
