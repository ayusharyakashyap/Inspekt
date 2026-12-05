import type { Unit, BBox } from "./types.js";

export const DEMO_UNIT_ID = "skyterrace-88b-14-22";
export const DEMO_TOKENS = { inspector: "aryan-88b1422", owner: "weijie-priya-88b1422" };

export function seedUnit(): Unit {
  return {
    id: DEMO_UNIT_ID,
    name: "Blk 88B SkyTerrace @ Dawson, #14-22",
    address: "4-Room HDB BTO · $68,500 ID Renovation",
    contractSgd: 68500,
    parties: {
      inspector: "Aryan (Owner's Rep)",
      mainCon: "Apex Studio & Builders Pte Ltd",
      homeowners: "Wei Jie & Priya",
    },
    rooms: [
      { id: "living-dining", name: "Living & Dining", specCodes: ["EL-01"], plannedChecks: 4 },
      { id: "kitchen", name: "Kitchen", specCodes: ["K-01", "K-02", "K-03", "EL-01"], plannedChecks: 6 },
      { id: "service-yard", name: "Service Yard", specCodes: ["K-03", "EL-01"], plannedChecks: 3 },
      { id: "master-bedroom", name: "Master Bedroom", specCodes: ["MBR-01", "EL-01"], plannedChecks: 4 },
      { id: "master-bathroom", name: "Master Bathroom", specCodes: ["MB-01", "K-03"], plannedChecks: 4 },
      { id: "bedroom-2", name: "Bedroom 2", specCodes: ["EL-01"], plannedChecks: 3 },
      { id: "common-bathroom", name: "Common Bathroom", specCodes: ["K-03"], plannedChecks: 3 },
    ],
    specs: [
      { code: "K-01", room: "Kitchen", title: "Blum soft-close cabinet hinges", tolerance: "Door alignment ≤2.0mm; soft-close engages on every door", conquasRef: "BCA CONQUAS 9th Ed §4.3 Joinery", quoteSgd: 1850, trade: "CARPENTRY" },
      { code: "K-02", room: "Kitchen", title: "Sintered quartz backsplash & countertop", tolerance: "Joint gap ≤1.5mm, 0mm lippage, continuous silicone seal", conquasRef: "BCA CONQUAS 9th Ed §4.1 Internal Finishes – Joints", quoteSgd: 4200, trade: "WET_WORKS_TILING" },
      { code: "K-03", room: "Kitchen / Bathrooms", title: "Homogeneous floor tiles", tolerance: "0 hollow sound on tapping rod; lippage ≤1.0mm", conquasRef: "BCA CONQUAS 9th Ed §4.2 Floor – Hollowness & Lippage", quoteSgd: 6900, trade: "WET_WORKS_TILING" },
      { code: "MB-01", room: "Master Bathroom", title: "Frameless shower screen", tolerance: "Watertight perimeter seal; tempered stamp visible", conquasRef: "BCA CONQUAS 9th Ed §4.5 Water-tightness", quoteSgd: 1450, trade: "PLUMBING_SANITARY" },
      { code: "MBR-01", room: "Master Bedroom", title: "Full-height walnut laminate wardrobe (WLG-402)", tolerance: "Scratch/peel-free at 1.5m daylight check; edge-banding continuous", conquasRef: "BCA CONQUAS 9th Ed §4.3 Joinery – Finishes", quoteSgd: 5600, trade: "CARPENTRY" },
      { code: "EL-01", room: "All rooms", title: "13A switched socket outlets", tolerance: "Polarity & earth loop tested; faceplate flush", conquasRef: "BCA CONQUAS 9th Ed §4.6 M&E Fittings", quoteSgd: 2300, trade: "ELECTRICAL" },
    ],
    waivers: [
      { id: "W-01", room: "Living & Dining", text: "Dining pendant light wire capped — owner's chandelier arriving Dec 12.", keywords: ["pendant", "light", "wire", "capped", "chandelier", "lighting point"], signedOff: "Nov 30" },
      { id: "W-02", room: "Master Bathroom", text: "Natural Carrara vanity veining variation signed off Nov 28.", keywords: ["carrara", "vanity", "vein", "veining", "marble"], signedOff: "Nov 28" },
      { id: "W-03", room: "Bedroom 2", text: "Existing HDB window handle scratch (HDB BSC responsibility, not Main-Con).", keywords: ["window", "handle", "scratch"], signedOff: "Nov 25" },
    ],
    tokens: { ...DEMO_TOKENS },
    activeRoom: null,
    eventSeq: 0,
    snagSeq: 0,
    createdAt: new Date().toISOString(),
  };
}

/** Pre-generated local sample defect photos (web/public/samples/*.jpg) with known defect regions. */
export const SAMPLES: Record<string, { file: string; bbox: BBox; room: string; transcript: string; specCode: string }> = {
  quartz_gap: {
    file: "quartz-gap.jpg",
    bbox: { ymin: 445, xmin: 120, ymax: 545, xmax: 860 },
    room: "Kitchen",
    transcript: "There's a dark gap along the quartz backsplash silicone line, looks like four millimetres.",
    specCode: "K-02",
  },
  hollow_tile: {
    file: "hollow-tile.jpg",
    bbox: { ymin: 300, xmin: 330, ymax: 700, xmax: 690 },
    room: "Master Bathroom",
    transcript: "Tapping rod sounds hollow on this floor tile, corner is chipped, I've marked it with tape.",
    specCode: "K-03",
  },
  laminate_peel: {
    file: "laminate-peel.jpg",
    bbox: { ymin: 360, xmin: 520, ymax: 760, xmax: 660 },
    room: "Master Bedroom",
    transcript: "Walnut laminate edge-banding is peeling near the wardrobe handle.",
    specCode: "MBR-01",
  },
};
