/**
 * Demo tenants. Everything domain-specific (BTO/CONQUAS, tenancy, moving) lives here as template data;
 * the engine, Gemini prompts and reports are generic and read from these templates.
 *
 *   Apex Studio & Builders (renovation contractor) — renovation handover (the original BTO walkthrough)
 *   Keystone Realty (property agency)              — pre-handover (new condo), tenant move-in → move-out
 *   SwiftMove (movers & packers)                   — pre-pack survey → unpack check
 */
import type {
  BBox, CategoryDef, Check, ChecklistItem, Finding, Inspection, InspectionTemplate, KnownCondition,
  Org, Property, RoomDef, SeverityDef, SignOff, User,
} from "./types.js";
import { statements } from "./services/signoffText.js";

const iso = (d: string) => new Date(d).toISOString();
const NOW = () => new Date().toISOString();

/* ================================== orgs =================================== */

export const ORGS: Org[] = [
  { id: "apex-studio", name: "Apex Studio & Builders Pte Ltd", kind: "renovation_contractor", currency: "SGD" },
  { id: "keystone-realty", name: "Keystone Realty", kind: "property_agency", currency: "SGD" },
  { id: "swiftmove", name: "SwiftMove Packers & Movers", kind: "movers", currency: "SGD" },
];

export const PROPERTIES: Property[] = [
  { id: "skyterrace-88b-14-22", orgId: "apex-studio", name: "Blk 88B SkyTerrace @ Dawson, #14-22", address: "4-Room HDB BTO · ID renovation", client: "Wei Jie & Priya" },
  { id: "lentor-hills-12-05", orgId: "keystone-realty", name: "Lentor Hills Residences, #12-05", address: "3-Bedroom new condo · developer handover", client: "Daniel & Mei Lin Ong" },
  { id: "arden-08-11", orgId: "keystone-realty", name: "The Arden, #08-11", address: "2-Bedroom condo rental · 2-year lease", client: "Sarah Koh (tenant)" },
  { id: "tan-family-bukit-timah", orgId: "swiftmove", name: "Tan family · Bukit Timah → Tampines", address: "From 12 Jalan Kembangan to Tampines Greenridges #05-30", client: "Mr & Mrs Tan" },
];

/* ================================== users ================================== */

/** Demo accounts (one-click login on /login). Workers and clients see only inspections they're assigned to. */
export const USERS: User[] = [
  { id: "judge", name: "Demo Judge", title: "Sees every org · judge studio", role: "admin", orgId: null },

  { id: "apex-ops", name: "Mei Ling Goh", title: "Project Ops Manager", role: "ops", orgId: "apex-studio" },
  { id: "apex-aryan", name: "Aryan (Owner's Rep)", title: "Handover Inspector", role: "worker", orgId: "apex-studio" },
  { id: "apex-weijie", name: "Wei Jie & Priya", title: "Homeowners · #14-22", role: "client", orgId: "apex-studio" },

  { id: "keystone-ops", name: "Rachel Tan", title: "Agency Operations Lead", role: "ops", orgId: "keystone-realty" },
  { id: "keystone-farah", name: "Farah (Keystone agent)", title: "Property Agent", role: "worker", orgId: "keystone-realty" },
  { id: "keystone-ong", name: "Daniel & Mei Lin Ong", title: "Buyers · Lentor Hills #12-05", role: "client", orgId: "keystone-realty" },
  { id: "keystone-sarah", name: "Sarah Koh", title: "Tenant · The Arden #08-11", role: "client", orgId: "keystone-realty" },

  { id: "swift-ops", name: "Jason Lim", title: "Move Coordinator", role: "ops", orgId: "swiftmove" },
  { id: "swift-kelvin", name: "Kelvin (SwiftMove crew lead)", title: "Crew Lead", role: "worker", orgId: "swiftmove" },
  { id: "swift-tan", name: "Mr & Mrs Tan", title: "Customers · Bukit Timah → Tampines", role: "client", orgId: "swiftmove" },
];

/* ============================ shared building blocks ============================ */

const BUILD_SEVERITIES: SeverityDef[] = [
  { id: "CRITICAL", label: "Critical", description: "Safety, water ingress or electrical risk", slaDays: 1, tone: "critical" },
  { id: "MAJOR", label: "Major", description: "Out of tolerance — functional or wet-works", slaDays: 3, tone: "major" },
  { id: "MINOR", label: "Minor", description: "Visible workmanship defect", slaDays: 7, tone: "minor" },
  { id: "COSMETIC", label: "Cosmetic", description: "Finish only", slaDays: 14, tone: "cosmetic" },
];

const TRADES: CategoryDef[] = [
  { id: "WET_WORKS_TILING", label: "Wet Works / Tiling", crews: ["Tiler Ah Kow at #14-20 · 10m", "Tiler Muthu at Blk 88A · 25m"] },
  { id: "CARPENTRY", label: "Carpentry", crews: ["Carpenter Rahman at #12-18 · 15m", "Carpenter Jun Hao · tomorrow 9am"] },
  { id: "PLUMBING_SANITARY", label: "Plumbing / Sanitary", crews: ["Plumber Kumar at #09-22 · 20m", "Plumber Lim · 45m"] },
  { id: "ELECTRICAL", label: "Electrical", crews: ["LEW Tan at #15-11 · 25m", "Electrician Hafiz · 40m"] },
  { id: "PAINTING_GLAZING", label: "Painting / Glazing", crews: ["Painter Siva at #14-24 · 10m", "Glazier Wong · 1h"] },
];

const HOME_CATEGORIES: CategoryDef[] = [
  { id: "WALLS_CEILING", label: "Walls & Ceiling", crews: ["Painter Siva · tomorrow", "Handyman Ravi · 2 days"] },
  { id: "FLOORING", label: "Flooring", crews: ["Tiler Muthu · 3 days", "Handyman Ravi · 2 days"] },
  { id: "FIXTURES_JOINERY", label: "Fixtures & Joinery", crews: ["Carpenter Rahman · 2 days", "Handyman Ravi · 2 days"] },
  { id: "PLUMBING", label: "Plumbing", crews: ["Plumber Kumar · tomorrow"] },
  { id: "ELECTRICAL", label: "Electrical & Appliances", crews: ["Electrician Hafiz · tomorrow", "Aircon Servicing Co · 3 days"] },
  { id: "CLEANLINESS", label: "Cleanliness", crews: ["End-of-tenancy cleaners · 1 day"] },
];

const ROOMS_4RM: RoomDef[] = [
  { id: "living-dining", name: "Living & Dining", aliases: ["living", "dining", "hall", "living room"], checklistCodes: ["EL-01"], plannedChecks: 4 },
  { id: "kitchen", name: "Kitchen", aliases: ["kitchen"], checklistCodes: ["K-01", "K-02", "K-03", "EL-01"], plannedChecks: 6 },
  { id: "service-yard", name: "Service Yard", aliases: ["service yard", "yard", "utility"], checklistCodes: ["K-03", "EL-01"], plannedChecks: 3 },
  { id: "master-bedroom", name: "Master Bedroom", aliases: ["master bedroom", "master room", "main bedroom"], checklistCodes: ["MBR-01", "EL-01"], plannedChecks: 4 },
  { id: "master-bathroom", name: "Master Bathroom", aliases: ["master bath", "master bathroom", "ensuite", "en suite", "master toilet"], checklistCodes: ["MB-01", "K-03"], plannedChecks: 4 },
  { id: "bedroom-2", name: "Bedroom 2", aliases: ["bedroom 2", "bedroom two", "second bedroom", "common bedroom", "study"], checklistCodes: ["EL-01"], plannedChecks: 3 },
  { id: "common-bathroom", name: "Common Bathroom", aliases: ["common bath", "common bathroom", "common toilet", "guest toilet"], checklistCodes: ["K-03"], plannedChecks: 3 },
];

const ROOMS_CONDO: RoomDef[] = [
  { id: "living-dining", name: "Living & Dining", aliases: ["living", "dining", "hall", "living room", "balcony"], checklistCodes: ["LD-01", "LD-02", "EL-01"], plannedChecks: 4 },
  { id: "kitchen", name: "Kitchen", aliases: ["kitchen"], checklistCodes: ["KT-01", "KT-02", "EL-01"], plannedChecks: 5 },
  { id: "master-bedroom", name: "Master Bedroom", aliases: ["master bedroom", "master room", "main bedroom"], checklistCodes: ["MR-01", "LD-01", "EL-01"], plannedChecks: 4 },
  { id: "master-bathroom", name: "Master Bathroom", aliases: ["master bath", "master bathroom", "ensuite", "master toilet"], checklistCodes: ["BT-01", "BT-02"], plannedChecks: 4 },
  { id: "bedroom-2", name: "Bedroom 2", aliases: ["bedroom 2", "second bedroom", "common bedroom", "study"], checklistCodes: ["LD-01", "EL-01"], plannedChecks: 3 },
  { id: "common-bathroom", name: "Common Bathroom", aliases: ["common bath", "common bathroom", "common toilet", "guest toilet"], checklistCodes: ["BT-01", "BT-02"], plannedChecks: 3 },
];

const CONDO_CHECKLIST: ChecklistItem[] = [
  { code: "LD-01", room: "All rooms", title: "Walls & ceiling paintwork", standard: "No cracks, stains, holes or scuffs larger than a 10-cent coin", category: "WALLS_CEILING", keywords: ["wall", "ceiling", "paint", "crack", "scuff", "stain", "hole", "nail"], fallback: { severity: "MINOR", finding: "wall finish damaged" } },
  { code: "LD-02", room: "Living & Dining", title: "Timber / vinyl flooring", standard: "No gouges, lifting planks or water marks", category: "FLOORING", keywords: ["floor", "vinyl", "timber", "plank", "gouge"], fallback: { severity: "MINOR", finding: "flooring damaged" } },
  { code: "KT-01", room: "Kitchen", title: "Kitchen cabinets & countertop", standard: "Doors aligned, hinges firm, countertop free of chips and burns", category: "FIXTURES_JOINERY", keywords: ["cabinet", "hinge", "countertop", "drawer", "door"], fallback: { severity: "MINOR", finding: "cabinetry damaged" } },
  { code: "KT-02", room: "Kitchen", title: "Hob, hood & oven", standard: "All burners ignite, hood extracts, oven heats; no grease build-up", category: "ELECTRICAL", keywords: ["hob", "hood", "oven", "burner", "grease"], fallback: { severity: "MAJOR", finding: "appliance not working" } },
  { code: "MR-01", room: "Master Bedroom", title: "Built-in wardrobe", standard: "Laminate & edge-banding intact, doors and sliders run smoothly", category: "FIXTURES_JOINERY", keywords: ["wardrobe", "laminate", "edge banding", "edge-banding", "peel", "slider"], fallback: { severity: "MINOR", finding: "wardrobe laminate peeling" } },
  { code: "BT-01", room: "Bathrooms", title: "Floor & wall tiles", standard: "No cracked, chipped or hollow tiles; grout intact", category: "FLOORING", keywords: ["tile", "grout", "hollow", "chipped", "cracked"], fallback: { severity: "MAJOR", finding: "tile chipped / hollow" } },
  { code: "BT-02", room: "Bathrooms", title: "Sanitary fittings & water heater", standard: "No leaks; WC flushes; heater works; drains clear", category: "PLUMBING", keywords: ["leak", "tap", "basin", "toilet", "wc", "heater", "drain", "shower"], fallback: { severity: "CRITICAL", finding: "leak / sanitary fitting failure" } },
  { code: "EL-01", room: "All rooms", title: "Switches, sockets, lights & aircon", standard: "All points work; aircon cools and drains", category: "ELECTRICAL", keywords: ["socket", "switch", "light", "aircon", "power point", "bulb"], fallback: { severity: "MAJOR", finding: "electrical point not working" } },
];

/* ================================ templates ================================= */

const renovationHandover: InspectionTemplate = {
  id: "apex-renovation-handover",
  orgId: "apex-studio",
  type: "renovation_handover",
  name: "Renovation handover walkthrough",
  description: "Owner's-rep walkthrough of a completed ID renovation against the quotation and BCA CONQUAS tolerances.",
  version: 3,
  vocabulary: {
    worker: "Inspector", finding: "Snag", findings: "Snags", findingPrefix: "SN", client: "Homeowner",
    ops: "Main-Con Ops", knownCondition: "Waiver", reportTitle: "Renovation Handover & Defect Liability Record",
  },
  severities: BUILD_SEVERITIES,
  categories: TRADES,
  resolutions: [
    { id: "FIX_ON_SITE", label: "Fix On-Site Now", speak: "Ops says fix on-site now for {ref}, {title}. {crew}", tone: "go", withCrew: true, closes: true },
    { id: "ACCEPT_DLP", label: "Accept into 7-Day DLP", speak: "Ops accepted {ref}, {title}, into the 7-day DLP list. Carry on.", tone: "neutral" },
    { id: "REQUEST_CLOSEUP", label: "Request Spirit-Level / Close-Up", speak: "Ops needs a spirit-level close-up on {ref}, {title}. Point the camera closer and say snap.", tone: "warn", requestsCapture: true },
  ],
  rooms: ROOMS_4RM,
  checklist: [
    { code: "K-01", room: "Kitchen", title: "Blum soft-close cabinet hinges", standard: "Door alignment ≤2.0mm; soft-close engages on every door", reference: "BCA CONQUAS 9th Ed §4.3 Joinery", category: "CARPENTRY", keywords: ["hinge", "cabinet", "door align", "soft close", "soft-close", "drawer"], fallback: { severity: "MINOR", finding: "door misalignment exceeds ≤2.0mm tolerance" } },
    { code: "K-02", room: "Kitchen", title: "Sintered quartz backsplash & countertop", standard: "Joint gap ≤1.5mm, 0mm lippage, continuous silicone seal", reference: "BCA CONQUAS 9th Ed §4.1 Internal Finishes – Joints", category: "WET_WORKS_TILING", keywords: ["quartz", "backsplash", "countertop", "counter top", "silicone", "sintered", "joint gap"], fallback: { severity: "MAJOR", finding: "joint gap ~4.0mm exceeds 1.5mm max tolerance; silicone seal discontinuous" } },
    { code: "K-03", room: "Kitchen / Bathrooms", title: "Homogeneous floor tiles", standard: "0 hollow sound on tapping rod; lippage ≤1.0mm", reference: "BCA CONQUAS 9th Ed §4.2 Floor – Hollowness & Lippage", category: "WET_WORKS_TILING", keywords: ["tile", "hollow", "lippage", "tapping", "floor"], fallback: { severity: "MAJOR", finding: "hollow sound on tapping rod (0 permitted); chipped arris" } },
    { code: "MB-01", room: "Master Bathroom", title: "Frameless shower screen", standard: "Watertight perimeter seal; tempered stamp visible", reference: "BCA CONQUAS 9th Ed §4.5 Water-tightness", category: "PLUMBING_SANITARY", keywords: ["shower", "screen", "glass", "seal", "leak", "tempered"], fallback: { severity: "CRITICAL", finding: "perimeter seal not watertight" } },
    { code: "MBR-01", room: "Master Bedroom", title: "Full-height walnut laminate wardrobe (WLG-402)", standard: "Scratch/peel-free at 1.5m daylight check; edge-banding continuous", reference: "BCA CONQUAS 9th Ed §4.3 Joinery – Finishes", category: "CARPENTRY", keywords: ["wardrobe", "laminate", "edge banding", "edge-banding", "walnut", "peel"], fallback: { severity: "MINOR", finding: "edge-banding delaminating, visible at 1.5m daylight check" } },
    { code: "EL-01", room: "All rooms", title: "13A switched socket outlets", standard: "Polarity & earth loop tested; faceplate flush", reference: "BCA CONQUAS 9th Ed §4.6 M&E Fittings", category: "ELECTRICAL", keywords: ["socket", "power point", "outlet", "polarity", "earth", "switch", "13a"], fallback: { severity: "CRITICAL", finding: "socket outlet failed polarity / earth loop test" } },
  ],
  assessorBrief: "You are a BCA CONQUAS-accredited defect assessor for a Singapore HDB BTO renovation handover. Judge each defect against the renovation quotation line items and their BCA CONQUAS tolerances.",
  liveBrief: "The inspector's hands are full (tapping rod, spirit level, masking tape). Singapore-English friendly.",
  commercial: { retentionPct: 5 },
};

const preHandover: InspectionTemplate = {
  id: "keystone-pre-handover",
  orgId: "keystone-realty",
  type: "pre_handover",
  name: "New home pre-handover inspection",
  description: "Agent-led defect inspection of a new unit before keys are handed to the buyer; findings go to the developer.",
  version: 1,
  vocabulary: {
    worker: "Agent", finding: "Defect", findings: "Defects", findingPrefix: "DF", client: "Buyer",
    ops: "Agency Ops", knownCondition: "Accepted item", reportTitle: "Pre-Handover Defect Record",
  },
  severities: BUILD_SEVERITIES,
  categories: HOME_CATEGORIES,
  resolutions: [
    { id: "DEVELOPER_RECTIFY", label: "Send to Developer", speak: "Ops is sending {ref}, {title}, to the developer for rectification.", tone: "go", closes: true },
    { id: "ACCEPT_AS_IS", label: "Buyer Accepts As-Is", speak: "Ops noted {ref} as accepted by the buyer. Carry on.", tone: "neutral", closes: true },
    { id: "REQUEST_CLOSEUP", label: "Request Close-Up", speak: "Ops needs a close-up on {ref}, {title}. Point the camera closer and say snap.", tone: "warn", requestsCapture: true },
  ],
  rooms: ROOMS_CONDO,
  checklist: CONDO_CHECKLIST,
  assessorBrief: "You are an experienced Singapore new-home defect inspector acting for the buyer. Judge each defect against the expected new-build finish standard listed in the checklist (and BCA CONQUAS norms where relevant).",
  liveBrief: "Concise, professional, Singapore-English friendly.",
};

const tenancy = (type: "move_in" | "move_out"): InspectionTemplate => ({
  id: `keystone-${type.replace("_", "-")}`,
  orgId: "keystone-realty",
  type,
  name: type === "move_in" ? "Tenant move-in condition report" : "Tenant move-out inspection",
  description:
    type === "move_in"
      ? "Records the condition of the unit when the tenant moves in. Becomes the baseline for move-out."
      : "Compares the unit against the move-in record to separate tenant damage from pre-existing condition and fair wear.",
  version: 2,
  vocabulary: {
    worker: "Agent", finding: type === "move_in" ? "Condition note" : "Damage", findings: type === "move_in" ? "Condition notes" : "Damages",
    findingPrefix: type === "move_in" ? "MI" : "MO", client: "Tenant", ops: "Agency Ops",
    knownCondition: "Move-in record", reportTitle: type === "move_in" ? "Move-In Condition Report" : "Move-Out Condition & Deposit Record",
  },
  severities: [
    { id: "CRITICAL", label: "Critical", description: "Safety risk or water / electrical fault", slaDays: 2, tone: "critical" },
    { id: "MAJOR", label: "Major", description: "Needs professional repair or replacement", slaDays: 7, tone: "major" },
    { id: "MINOR", label: "Minor", description: "Small repair, touch-up or cleaning", slaDays: 14, tone: "minor" },
    { id: "WEAR", label: "Fair wear", description: "Normal wear and tear for the length of tenancy", tone: "cosmetic" },
  ],
  categories: HOME_CATEGORIES,
  resolutions:
    type === "move_in"
      ? [
          { id: "RECORD_BASELINE", label: "Record as Existing", speak: "Ops recorded {ref} as an existing condition. Carry on.", tone: "neutral", closes: true },
          { id: "LANDLORD_FIX", label: "Landlord to Fix", speak: "Ops will get the landlord to fix {ref}, {title}. {crew}", tone: "go", withCrew: true },
          { id: "REQUEST_CLOSEUP", label: "Request Close-Up", speak: "Ops needs a close-up on {ref}. Point the camera closer and say snap.", tone: "warn", requestsCapture: true },
        ]
      : [
          { id: "TENANT_LIABLE", label: "Tenant Liable", speak: "Ops marked {ref}, {title}, as tenant liable.", tone: "go", withCrew: true, closes: true },
          { id: "FAIR_WEAR", label: "Fair Wear & Tear", speak: "Ops marked {ref} as fair wear and tear. Carry on.", tone: "neutral", closes: true },
          { id: "LANDLORD_REPAIR", label: "Landlord Repair", speak: "Ops marked {ref} as a landlord repair.", tone: "neutral", closes: true },
          { id: "REQUEST_CLOSEUP", label: "Request Close-Up", speak: "Ops needs a close-up on {ref}. Point the camera closer and say snap.", tone: "warn", requestsCapture: true },
        ],
  rooms: ROOMS_CONDO,
  checklist: CONDO_CHECKLIST,
  assessorBrief:
    type === "move_in"
      ? "You are a Singapore property agent recording the condition of a rental unit at tenant move-in. Describe each condition precisely so it can be compared at move-out."
      : "You are a Singapore property agent doing a tenant move-out inspection. Judge whether each issue is tenant damage, fair wear and tear for the tenancy length, or a pre-existing condition from the move-in record.",
  liveBrief: "Concise, neutral and factual — the tenant may be present.",
  baselineType: type === "move_out" ? "move_in" : undefined,
});

const MOVER_ROOMS: RoomDef[] = [
  { id: "living", name: "Living Room", aliases: ["living", "living room", "hall"], checklistCodes: ["LV-01", "LV-02", "PR-01"], plannedChecks: 4 },
  { id: "dining", name: "Dining", aliases: ["dining", "dining room"], checklistCodes: ["DN-01", "DN-02"], plannedChecks: 3 },
  { id: "kitchen", name: "Kitchen", aliases: ["kitchen", "pantry"], checklistCodes: ["KT-01"], plannedChecks: 3 },
  { id: "master-bedroom", name: "Master Bedroom", aliases: ["master bedroom", "master room", "main bedroom", "bedroom"], checklistCodes: ["BR-01"], plannedChecks: 3 },
];

const movers = (type: "pre_pack" | "unpack"): InspectionTemplate => ({
  id: `swiftmove-${type.replace("_", "-")}`,
  orgId: "swiftmove",
  type,
  name: type === "pre_pack" ? "Pre-pack condition survey" : "Unpack & delivery check",
  description:
    type === "pre_pack"
      ? "Crew records the condition of high-value items before wrapping. Becomes the baseline for the unpack check."
      : "Crew checks each item as it is unwrapped at the new home, against the pre-pack survey.",
  version: 1,
  vocabulary: {
    worker: "Crew lead", finding: type === "pre_pack" ? "Pre-existing mark" : "Damage", findings: type === "pre_pack" ? "Pre-existing marks" : "Damages",
    findingPrefix: type === "pre_pack" ? "PP" : "UD", client: "Customer", ops: "Move Coordinator",
    knownCondition: "Pre-pack record", reportTitle: type === "pre_pack" ? "Pre-Pack Condition Survey" : "Delivery Condition & Claims Record",
  },
  severities: [
    { id: "SEVERE", label: "Severe", description: "Item broken or unusable", slaDays: 3, tone: "critical" },
    { id: "MODERATE", label: "Moderate", description: "Repairable structural or functional damage", slaDays: 7, tone: "major" },
    { id: "MINOR", label: "Minor", description: "Scratch, scuff, dent or chip", slaDays: 14, tone: "minor" },
  ],
  categories: [
    { id: "FURNITURE", label: "Furniture", crews: ["Furniture repair · Lim Bros · 2 days"] },
    { id: "ELECTRONICS", label: "Electronics", crews: ["AV technician · 1 day"] },
    { id: "FRAGILE", label: "Fragile / Glass", crews: ["Glass supplier · 3 days"] },
    { id: "BOXED_GOODS", label: "Boxed goods" },
    { id: "PROPERTY", label: "Property (walls, lift, floors)", crews: ["Handyman Ravi · 1 day"] },
  ],
  resolutions:
    type === "pre_pack"
      ? [
          { id: "NOTE_PRE_EXISTING", label: "Note as Pre-Existing", speak: "Coordinator recorded {ref} as pre-existing. Carry on.", tone: "neutral", closes: true },
          { id: "EXTRA_PROTECTION", label: "Pack with Extra Protection", speak: "Coordinator says pack {title} with extra protection — double wrap and corner guards.", tone: "go", closes: true },
          { id: "REQUEST_CLOSEUP", label: "Request Close-Up", speak: "Coordinator needs a close-up on {ref}. Point the camera closer and say snap.", tone: "warn", requestsCapture: true },
        ]
      : [
          { id: "OPEN_CLAIM", label: "Open Damage Claim", speak: "Coordinator opened a damage claim for {ref}, {title}.", tone: "go", closes: true },
          { id: "REPAIR_ON_SITE", label: "Repair On-Site", speak: "Coordinator says repair {ref} on site. {crew}", tone: "go", withCrew: true, closes: true },
          { id: "CUSTOMER_ACCEPTS", label: "Customer Accepts", speak: "Coordinator noted the customer accepts {ref}. Carry on.", tone: "neutral", closes: true },
          { id: "REQUEST_CLOSEUP", label: "Request Close-Up", speak: "Coordinator needs a close-up on {ref}. Point the camera closer and say snap.", tone: "warn", requestsCapture: true },
        ],
  rooms: MOVER_ROOMS,
  checklist: [
    { code: "LV-01", room: "Living Room", title: "Walnut sideboard (1.8m)", standard: "Veneer and edge-banding intact; doors and drawers run", category: "FURNITURE", keywords: ["sideboard", "walnut", "veneer", "edge", "banding", "cabinet"], fallback: { severity: "MINOR", finding: "veneer / edge damage" } },
    { code: "LV-02", room: "Living Room", title: "65\" OLED TV", standard: "Screen free of cracks and pressure marks; powers on", category: "ELECTRONICS", keywords: ["tv", "television", "screen", "oled"], fallback: { severity: "SEVERE", finding: "screen damage" } },
    { code: "DN-01", room: "Dining", title: "Tempered-glass dining table", standard: "No chips on glass edge; legs firm", category: "FRAGILE", keywords: ["glass", "table", "dining table", "chip"], fallback: { severity: "MODERATE", finding: "glass edge chipped" } },
    { code: "DN-02", room: "Dining", title: "Dining chairs × 6", standard: "Upholstery clean and untorn; frames firm", category: "FURNITURE", keywords: ["chair", "chairs", "upholstery"], fallback: { severity: "MINOR", finding: "chair damage" } },
    { code: "KT-01", room: "Kitchen", title: "Kitchenware boxes K1–K14", standard: "Boxes sealed and dry; contents intact", category: "BOXED_GOODS", keywords: ["box", "boxes", "kitchenware", "plates", "crockery", "carton"], fallback: { severity: "MINOR", finding: "box crushed / contents damaged" } },
    { code: "BR-01", room: "Master Bedroom", title: "King bed frame & wardrobe", standard: "Frame joints intact; laminate unscratched", category: "FURNITURE", keywords: ["bed", "frame", "wardrobe", "laminate", "headboard"], fallback: { severity: "MINOR", finding: "laminate / frame damage" } },
    { code: "PR-01", room: "Living Room", title: "Property: walls, door frames, lift lobby", standard: "No new scuffs or dents caused by the move", category: "PROPERTY", keywords: ["wall", "door frame", "lift", "scuff", "dent", "floor"], fallback: { severity: "MINOR", finding: "property scuffed during move" } },
  ],
  assessorBrief:
    type === "pre_pack"
      ? "You are a senior move surveyor recording the condition of household items before packing, so any later damage claim can be settled fairly. Describe marks precisely (location on the item, size)."
      : "You are a senior move surveyor checking items as they are unpacked at the destination. Decide if damage is new (caused in transit) or matches the pre-pack survey.",
  liveBrief: "The crew lead is wrapping or unwrapping furniture. Refer to items by name (e.g. 'walnut sideboard'). Be brief.",
  baselineType: type === "unpack" ? "pre_pack" : undefined,
});

export const TEMPLATES: InspectionTemplate[] = [
  renovationHandover,
  preHandover,
  tenancy("move_in"),
  tenancy("move_out"),
  movers("pre_pack"),
  movers("unpack"),
];

/* =============================== inspections ================================ */

export const DEFAULT_INSPECTION_ID = "skyterrace-88b-14-22";

interface SeedInspection {
  id: string;
  propertyId: string;
  templateId: string;
  title: string;
  worker: string;
  status: Inspection["status"];
  scheduledFor: string;
  contractValue?: number;
  baselineInspectionId?: string;
  tokens: { worker: string; client: string };
  assigned: { workers: string[]; clients: string[] };
  waivers?: Omit<KnownCondition, "source">[];
}

const SEED_INSPECTIONS: SeedInspection[] = [
  {
    id: "skyterrace-88b-14-22", propertyId: "skyterrace-88b-14-22", templateId: "apex-renovation-handover",
    title: "Renovation handover · #14-22", worker: "Aryan (Owner's Rep)", status: "in_progress", scheduledFor: NOW(),
    contractValue: 68500, tokens: { worker: "aryan-88b1422", client: "weijie-priya-88b1422" }, assigned: { workers: ["apex-aryan"], clients: ["apex-weijie"] },
    waivers: [
      { id: "W-01", room: "Living & Dining", text: "Dining pendant light wire capped — owner's chandelier arriving Dec 12.", keywords: ["pendant", "light", "wire", "capped", "chandelier", "lighting point"], signedOff: "Nov 30" },
      { id: "W-02", room: "Master Bathroom", text: "Natural Carrara vanity veining variation signed off Nov 28.", keywords: ["carrara", "vanity", "vein", "veining", "marble"], signedOff: "Nov 28" },
      { id: "W-03", room: "Bedroom 2", text: "Existing HDB window handle scratch (HDB BSC responsibility, not Main-Con).", keywords: ["window", "handle", "scratch"], signedOff: "Nov 25" },
    ],
  },
  {
    id: "lentor-12-05-pre-handover", propertyId: "lentor-hills-12-05", templateId: "keystone-pre-handover",
    title: "Pre-handover · Lentor Hills #12-05", worker: "Farah (Keystone agent)", status: "scheduled", scheduledFor: NOW(),
    tokens: { worker: "farah-lentor1205", client: "ong-lentor1205" }, assigned: { workers: ["keystone-farah"], clients: ["keystone-ong"] },
  },
  {
    id: "arden-08-11-move-in", propertyId: "arden-08-11", templateId: "keystone-move-in",
    title: "Move-in · The Arden #08-11", worker: "Farah (Keystone agent)", status: "completed", scheduledFor: iso("2024-12-02T10:00:00+08:00"),
    tokens: { worker: "farah-arden-in", client: "sarah-arden-in" }, assigned: { workers: ["keystone-farah"], clients: ["keystone-sarah"] },
  },
  {
    id: "arden-08-11-move-out", propertyId: "arden-08-11", templateId: "keystone-move-out",
    title: "Move-out · The Arden #08-11", worker: "Farah (Keystone agent)", status: "scheduled", scheduledFor: NOW(),
    baselineInspectionId: "arden-08-11-move-in", tokens: { worker: "farah-arden-out", client: "sarah-arden-out" }, assigned: { workers: ["keystone-farah"], clients: ["keystone-sarah"] },
  },
  {
    id: "tan-pre-pack", propertyId: "tan-family-bukit-timah", templateId: "swiftmove-pre-pack",
    title: "Pre-pack survey · Tan family", worker: "Kelvin (SwiftMove crew lead)", status: "completed", scheduledFor: iso("2026-12-03T09:00:00+08:00"),
    tokens: { worker: "kelvin-tan-pack", client: "tan-pack" }, assigned: { workers: ["swift-kelvin"], clients: ["swift-tan"] },
  },
  {
    id: "tan-unpack", propertyId: "tan-family-bukit-timah", templateId: "swiftmove-unpack",
    title: "Unpack check · Tan family", worker: "Kelvin (SwiftMove crew lead)", status: "scheduled", scheduledFor: NOW(),
    baselineInspectionId: "tan-pre-pack", tokens: { worker: "kelvin-tan-unpack", client: "tan-unpack" }, assigned: { workers: ["swift-kelvin"], clients: ["swift-tan"] },
  },
];

/** Findings + checks already recorded in completed baseline inspections. `samplePhoto` is attached (and hashed) at seed time. */
export interface SeedFinding {
  inspectionId: string;
  room: string;
  title: string;
  transcript: string;
  severity: string;
  category: string;
  checklistCode: string;
  standardCited: string;
  recordNote: string;
  decision: string;
  keywords: string[];
  samplePhoto?: { file: string; bbox: BBox };
}

export const SEED_FINDINGS: SeedFinding[] = [
  {
    inspectionId: "arden-08-11-move-in", room: "Master Bathroom", title: "Chipped corner on floor tile by shower",
    transcript: "Master bathroom floor tile next to the shower has a chipped corner, about 2cm.", severity: "MINOR", category: "FLOORING",
    checklistCode: "BT-01", standardCited: "BT-01 Floor & wall tiles: one tile with ~2cm chipped corner (no cracked/chipped tiles expected)",
    recordNote: "At move-in, one master bathroom floor tile beside the shower has a ~2cm chipped corner; recorded as an existing condition.",
    decision: "RECORD_BASELINE", keywords: ["tile", "chipped", "chip", "floor", "shower", "corner", "hollow"],
    samplePhoto: { file: "hollow-tile.jpg", bbox: { ymin: 300, xmin: 330, ymax: 700, xmax: 690 } },
  },
  {
    inspectionId: "arden-08-11-move-in", room: "Living & Dining", title: "Small nail holes above sofa wall",
    transcript: "Three small nail holes on the living room wall above the sofa from the previous tenant's frame.", severity: "WEAR", category: "WALLS_CEILING",
    checklistCode: "LD-01", standardCited: "LD-01 Walls & ceiling paintwork: 3 nail holes <3mm",
    recordNote: "At move-in, three nail holes (<3mm) are present on the living room wall above the sofa.",
    decision: "RECORD_BASELINE", keywords: ["nail", "hole", "holes", "wall", "sofa", "picture"],
  },
  {
    inspectionId: "tan-pre-pack", room: "Dining", title: "Scratch on dining chair #4 leg",
    transcript: "Dining chair number four has a scratch on the back left leg, about 5cm.", severity: "MINOR", category: "FURNITURE",
    checklistCode: "DN-02", standardCited: "DN-02 Dining chairs: ~5cm scratch, back-left leg of chair #4",
    recordNote: "Before packing, dining chair #4 has a ~5cm scratch on the back-left leg.",
    decision: "NOTE_PRE_EXISTING", keywords: ["chair", "scratch", "leg", "dining chair"],
  },
];

export const SEED_CHECKS: Omit<Check, "id" | "createdAt">[] = [
  { inspectionId: "arden-08-11-move-in", room: "Kitchen", item: "Hob, hood and oven all working, no grease", checklistCode: "KT-02", status: "pass" },
  { inspectionId: "arden-08-11-move-in", room: "Master Bedroom", item: "Wardrobe laminate and sliders in good condition", checklistCode: "MR-01", status: "pass" },
  { inspectionId: "arden-08-11-move-in", room: "Living & Dining", item: "Vinyl flooring free of gouges", checklistCode: "LD-02", status: "pass" },
  { inspectionId: "tan-pre-pack", room: "Living Room", item: "Walnut sideboard veneer and edge-banding intact", checklistCode: "LV-01", status: "pass" },
  { inspectionId: "tan-pre-pack", room: "Living Room", item: "OLED TV screen clean, powers on", checklistCode: "LV-02", status: "pass" },
  { inspectionId: "tan-pre-pack", room: "Dining", item: "Glass table edges intact", checklistCode: "DN-01", status: "pass" },
];

const templateById = (id: string) => {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) throw new Error(`template ${id} missing`);
  return t;
};

/** Known conditions an inspection inherits from its baseline (findings recorded there). */
export function baselineConditions(baselineId: string): KnownCondition[] {
  const prefix = templateById(SEED_INSPECTIONS.find((s) => s.id === baselineId)!.templateId).vocabulary.findingPrefix;
  return SEED_FINDINGS.filter((f) => f.inspectionId === baselineId).map((f, i) => {
    const ref = `${prefix}-${String(i + 1).padStart(3, "0")}`;
    return { id: ref, room: f.room, text: f.recordNote, keywords: f.keywords, signedOff: "baseline", source: "baseline", baselineFindingRef: ref };
  });
}

export function buildInspection(id: string): Inspection {
  const s = SEED_INSPECTIONS.find((x) => x.id === id);
  if (!s) throw new Error(`no seed inspection ${id}`);
  const template = structuredClone(templateById(s.templateId));
  const property = PROPERTIES.find((p) => p.id === s.propertyId)!;
  const org = ORGS.find((o) => o.id === template.orgId)!;
  const insp: Inspection = {
    id: s.id,
    orgId: org.id,
    propertyId: property.id,
    type: template.type,
    title: s.title,
    property: { name: property.name, address: property.address },
    parties: { worker: s.worker, ops: org.name, client: property.client },
    status: s.status,
    scheduledFor: s.scheduledFor,
    template,
    knownConditions: [
      ...(s.waivers ?? []).map((w) => ({ ...w, source: "waiver" as const })),
      ...(s.baselineInspectionId ? baselineConditions(s.baselineInspectionId) : []),
    ],
    contractValue: s.contractValue ?? null,
    currency: org.currency,
    baselineInspectionId: s.baselineInspectionId ?? null,
    tokens: { ...s.tokens },
    assigned: structuredClone(s.assigned),
    activeRoom: null,
    eventSeq: 0,
    findingSeq: 0,
    signoffs: [],
    createdAt: NOW(),
  };
  // Completed baseline inspections come already signed by the worker and the client.
  if (s.status === "completed") insp.signoffs = seedSignoffs(insp);
  return insp;
}

function seedSignoffs(insp: Inspection): SignOff[] {
  const seeds = SEED_FINDINGS.filter((f) => f.inspectionId === insp.id);
  const closing = new Set(insp.template.resolutions.filter((r) => r.closes).map((r) => r.id));
  const prefix = insp.template.vocabulary.findingPrefix;
  const openRefs = seeds.map((f, i) => ({ f, ref: `${prefix}-${String(i + 1).padStart(3, "0")}` })).filter((x) => !closing.has(x.f.decision)).map((x) => x.ref);
  const st = statements(insp);
  const at = (h: number) => new Date(new Date(insp.scheduledFor).getTime() + h * 3_600_000).toISOString();
  const snapshot = { findings: seeds.length, open: openRefs.length, openRefs, openConcerns: 0, evidenceItems: seeds.filter((f) => f.samplePhoto).length, lastEventSeq: 0 };
  return (["worker", "client"] as const).map((party, i) => ({
    party, name: insp.parties[party], userId: null, via: "seed" as const, statement: st[party], note: null, snapshot, at: at(1 + i),
  }));
}

export const SEED_INSPECTION_IDS = SEED_INSPECTIONS.map((s) => s.id);

/** Convert a seed finding into a stored Finding (evidence is attached separately by the seeding routine). */
export function seedFindingDoc(f: SeedFinding, seq: number, prefix: string, by: string, at: string): Finding {
  return {
    id: `${f.inspectionId}-seed-${seq}`, inspectionId: f.inspectionId, seq, ref: `${prefix}-${String(seq).padStart(3, "0")}`,
    room: f.room, transcript: f.transcript, source: "live_voice", status: "assessed", title: f.title,
    severity: f.severity, category: f.category, checklistCode: f.checklistCode, standardCited: f.standardCited,
    recordNote: f.recordNote, boundingBox: f.samplePhoto?.bbox ?? null, rationale: null,
    photoKey: null, clipKey: null, evidence: [], assessMode: "gemini", assessModel: "seed", assessLatencyMs: null,
    cost: null, baseline: null, relatedKnownConditionId: null, decision: { type: f.decision, label: f.decision.replace(/_/g, " ").toLowerCase(), by, at }, decisionHistory: [],
    createdAt: at, updatedAt: at,
  };
}

/* ============================ demo simulations ============================== */

export interface DemoScenario {
  id: string;
  label: string;
  tone: "pass" | "known" | "finding" | "concern";
  room: string;
  say: string;
  /** pass → log these checks; concern → the client raises `say` as a concern; otherwise report a finding from `say`. */
  checks?: { item: string; code: string }[];
  checklistCode?: string;
  sample?: { file: string; bbox: BBox };
}

export const DEMO_SCENARIOS: Record<string, DemoScenario[]> = {
  "skyterrace-88b-14-22": [
    { id: "pass_kitchen", label: "Pass: Kitchen hinges & sockets", tone: "pass", room: "Kitchen", say: "Soft-close cabinet hinges flush, power sockets tested okay.", checks: [{ item: "Soft-close cabinet hinges flush, door alignment within 2mm", code: "K-01" }, { item: "13A power sockets tested — polarity & earth loop OK", code: "EL-01" }] },
    { id: "waived_pendant", label: "Waived: capped pendant light", tone: "known", room: "Living & Dining", say: "Dining pendant light wire is just capped, no fitting." },
    { id: "quartz_gap", label: "Snag: 4mm quartz gap + photo", tone: "finding", room: "Kitchen", say: "There's a dark gap along the quartz backsplash silicone line, looks like four millimetres.", checklistCode: "K-02", sample: { file: "quartz-gap.jpg", bbox: { ymin: 445, xmin: 120, ymax: 545, xmax: 860 } } },
    { id: "hollow_tile", label: "Snag: hollow bathroom tile + photo", tone: "finding", room: "Master Bathroom", say: "Tapping rod sounds hollow on this floor tile, corner is chipped, I've marked it with tape.", checklistCode: "K-03", sample: { file: "hollow-tile.jpg", bbox: { ymin: 300, xmin: 330, ymax: 700, xmax: 690 } } },
    { id: "laminate_peel", label: "Snag: wardrobe laminate peel + photo", tone: "finding", room: "Master Bedroom", say: "Walnut laminate edge-banding is peeling near the wardrobe handle.", checklistCode: "MBR-01", sample: { file: "laminate-peel.jpg", bbox: { ymin: 360, xmin: 520, ymax: 760, xmax: 660 } } },
    { id: "concern_tap", label: "Client: kitchen tap drips (new issue)", tone: "concern", room: "Kitchen", say: "The kitchen sink tap keeps dripping even when fully closed, started about a week after we moved in." },
    { id: "concern_gap", label: "Client: backsplash gap (run quartz gap first → duplicate)", tone: "concern", room: "Kitchen", say: "There is a dark gap along the quartz backsplash silicone line in the kitchen." },
  ],
  "lentor-12-05-pre-handover": [
    { id: "pass_kitchen", label: "Pass: kitchen appliances", tone: "pass", room: "Kitchen", say: "Hob ignites on all burners, hood and oven working.", checks: [{ item: "Hob, hood and oven all working", code: "KT-02" }] },
    { id: "quartz_gap", label: "Defect: countertop joint gap + photo", tone: "finding", room: "Kitchen", say: "Countertop to backsplash joint has a gap, silicone is missing along the line.", checklistCode: "KT-01", sample: { file: "quartz-gap.jpg", bbox: { ymin: 445, xmin: 120, ymax: 545, xmax: 860 } } },
    { id: "hollow_tile", label: "Defect: chipped bathroom tile + photo", tone: "finding", room: "Master Bathroom", say: "Floor tile in the master bathroom is chipped at the corner and sounds hollow.", checklistCode: "BT-01", sample: { file: "hollow-tile.jpg", bbox: { ymin: 300, xmin: 330, ymax: 700, xmax: 690 } } },
  ],
  "arden-08-11-move-out": [
    { id: "pass_kitchen", label: "Pass: kitchen appliances clean", tone: "pass", room: "Kitchen", say: "Hob, hood and oven working and cleaned.", checks: [{ item: "Hob, hood and oven working and clean", code: "KT-02" }] },
    { id: "known_tile", label: "Pre-existing: chipped tile (on move-in record)", tone: "known", room: "Master Bathroom", say: "Master bathroom floor tile by the shower is chipped at the corner." },
    { id: "laminate_peel", label: "New damage: wardrobe peel (move-in said OK)", tone: "finding", room: "Master Bedroom", say: "Wardrobe laminate edge is peeling off near the handle.", checklistCode: "MR-01", sample: { file: "laminate-peel.jpg", bbox: { ymin: 360, xmin: 520, ymax: 760, xmax: 660 } } },
    { id: "worse_tile", label: "Claimed worse: tile chip vs move-in photo", tone: "finding", room: "Master Bathroom", say: "The chipped tile by the shower looks bigger now.", checklistCode: "BT-01", sample: { file: "hollow-tile.jpg", bbox: { ymin: 300, xmin: 330, ymax: 700, xmax: 690 } } },
    { id: "wall_scuff", label: "No baseline: bedroom 2 wall scuffs", tone: "finding", room: "Bedroom 2", say: "Scuff marks and a dent on the bedroom two wall.", checklistCode: "LD-01", sample: { file: "wall-scuff.jpg", bbox: { ymin: 450, xmin: 230, ymax: 650, xmax: 680 } } },
    { id: "concern_tile", label: "Tenant: \"tile chip was there at move-in\"", tone: "concern", room: "Master Bathroom", say: "The chipped bathroom floor tile was already there when I moved in, it's on the move-in report." },
  ],
  "tan-unpack": [
    { id: "pass_tv", label: "Pass: TV unwrapped OK", tone: "pass", room: "Living Room", say: "TV unwrapped, screen clean, powers on.", checks: [{ item: "OLED TV unwrapped — screen intact, powers on", code: "LV-02" }] },
    { id: "known_chair", label: "Pre-existing: chair #4 scratch", tone: "known", room: "Dining", say: "Dining chair four has a scratch on the back leg." },
    { id: "sideboard_peel", label: "New damage: sideboard peel (pre-pack said OK)", tone: "finding", room: "Living Room", say: "Walnut sideboard edge-banding is lifting near the handle, wasn't like that before.", checklistCode: "LV-01", sample: { file: "laminate-peel.jpg", bbox: { ymin: 360, xmin: 520, ymax: 760, xmax: 660 } } },
    { id: "lobby_scuff", label: "No baseline: wall scuffed during move", tone: "finding", room: "Living Room", say: "Scuff marks and a dent on the wall by the entrance door.", checklistCode: "PR-01", sample: { file: "wall-scuff.jpg", bbox: { ymin: 450, xmin: 230, ymax: 650, xmax: 680 } } },
  ],
};
