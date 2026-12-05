/**
 * Generates realistic local sample defect photos (1280x960 JPEG) so the demo never depends on external URLs.
 * Defect regions match SAMPLES[*].bbox in server/seed.ts (normalized 0..1000, [ymin,xmin,ymax,xmax]).
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const W = 1280, H = 960;
const out = path.resolve("web/public/samples");
fs.mkdirSync(out, { recursive: true });

const noise = (id: string, freq: number, oct: number, seed: number, op: number, color = "0 0 0") => `
  <filter id="${id}" x="0" y="0" width="100%" height="100%">
    <feTurbulence type="fractalNoise" baseFrequency="${freq}" numOctaves="${oct}" seed="${seed}" result="n"/>
    <feColorMatrix in="n" type="matrix" values="0 0 0 0 ${color.split(" ")[0]}  0 0 0 0 ${color.split(" ")[1]}  0 0 0 0 ${color.split(" ")[2]}  0 0 0 ${op} 0"/>
  </filter>`;

const vignette = `
  <radialGradient id="vig" cx="50%" cy="48%" r="85%">
    <stop offset="55%" stop-color="#000" stop-opacity="0"/>
    <stop offset="100%" stop-color="#000" stop-opacity="0.28"/>
  </radialGradient>`;

// 1. Quartz countertop + backsplash with a ~4mm dark gap along the silicone line.
const quartz = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<defs>
  ${noise("stone", 0.012, 4, 7, 0.22, "0.35 0.33 0.30")}
  ${noise("speck", 0.9, 1, 3, 0.18)}
  ${noise("veins", 0.004, 3, 11, 0.35, "0.55 0.52 0.48")}
  ${noise("grime", 0.35, 2, 5, 0.6)}
  <linearGradient id="splash" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e9e6e0"/><stop offset="1" stop-color="#dcd8d0"/></linearGradient>
  <linearGradient id="top" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d8d4cc"/><stop offset="1" stop-color="#f3f1ec"/></linearGradient>
  <linearGradient id="light" x1="0" y1="0" x2="1" y2="0.3"><stop offset="0" stop-color="#fff" stop-opacity="0.35"/><stop offset="0.6" stop-color="#fff" stop-opacity="0"/></linearGradient>
  ${vignette}
</defs>
<rect width="${W}" height="${H}" fill="url(#splash)"/>
<rect width="${W}" height="${H * 0.5}" filter="url(#veins)"/>
<rect width="${W}" height="${H * 0.5}" filter="url(#stone)" opacity="0.6"/>
<polygon points="0,${H * 0.505} ${W},${H * 0.47} ${W},${H} 0,${H}" fill="url(#top)"/>
<polygon points="0,${H * 0.505} ${W},${H * 0.47} ${W},${H} 0,${H}" filter="url(#stone)" opacity="0.55"/>
<polygon points="0,${H * 0.505} ${W},${H * 0.47} ${W},${H} 0,${H}" filter="url(#speck)"/>
<!-- good silicone bead on left/right, broken in the middle with a dark gap -->
<path d="M0 ${H * 0.503} L ${W * 0.09} ${H * 0.501}" stroke="#f4f2ee" stroke-width="9" stroke-linecap="round"/>
<path d="M${W * 0.9} ${H * 0.474} L ${W} ${H * 0.471}" stroke="#f4f2ee" stroke-width="9" stroke-linecap="round"/>
<path d="M${W * 0.09} ${H * 0.501} C ${W * 0.3} ${H * 0.497}, ${W * 0.6} ${H * 0.486}, ${W * 0.9} ${H * 0.474}" stroke="#1d1a17" stroke-width="15" fill="none"/>
<path d="M${W * 0.09} ${H * 0.501} C ${W * 0.3} ${H * 0.497}, ${W * 0.6} ${H * 0.486}, ${W * 0.9} ${H * 0.474}" stroke="#3b342c" stroke-width="7" fill="none" filter="url(#grime)"/>
<path d="M${W * 0.2} ${H * 0.507} C ${W * 0.4} ${H * 0.503}, ${W * 0.6} ${H * 0.495}, ${W * 0.85} ${H * 0.484}" stroke="#bcb6ab" stroke-width="3" fill="none" opacity="0.8"/>
<!-- torn silicone flecks -->
<path d="M${W * 0.31} ${H * 0.512} q 14 6 30 2" stroke="#eeebe5" stroke-width="5" fill="none"/>
<path d="M${W * 0.62} ${H * 0.499} q 10 8 26 3" stroke="#eeebe5" stroke-width="4" fill="none"/>
<!-- masking tape label -->
<g transform="translate(${W * 0.66} ${H * 0.62}) rotate(-6)">
  <rect width="210" height="54" fill="#e8d9a8" opacity="0.94"/>
  <text x="16" y="37" font-family="Marker Felt, Comic Sans MS, sans-serif" font-size="28" fill="#1e3a8a">GAP 4mm ✗</text>
</g>
<rect width="${W}" height="${H}" fill="url(#light)"/>
<rect width="${W}" height="${H}" fill="url(#vig)"/>
</svg>`;

// 2. Bathroom homogeneous floor tiles, one chipped tile marked with green masking tape "X".
const tiles = () => {
  let g = "";
  const t = 320;
  for (let r = -1; r < 4; r++) for (let c = -1; c < 5; c++) {
    const x = c * t + 40, y = r * t + 0;
    const tone = 205 + ((r * 7 + c * 13) % 9);
    g += `<rect x="${x}" y="${y}" width="${t - 6}" height="${t - 6}" fill="rgb(${tone},${tone - 3},${tone - 8})"/>`;
  }
  return g;
};
const tile = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<defs>
  ${noise("stone", 0.02, 4, 21, 0.18, "0.3 0.3 0.3")}
  ${noise("speck", 0.8, 1, 9, 0.16)}
  <linearGradient id="light" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.28"/><stop offset="0.7" stop-color="#fff" stop-opacity="0"/></linearGradient>
  ${vignette}
</defs>
<rect width="${W}" height="${H}" fill="#7d7a74"/>
<g transform="translate(0 0) skewX(-4)">${tiles()}</g>
<rect width="${W}" height="${H}" filter="url(#stone)"/>
<rect width="${W}" height="${H}" filter="url(#speck)"/>
<!-- chipped corner on target tile (x≈ 0.33..0.69, y≈0.30..0.70) -->
<polygon points="${W * 0.585},${H * 0.315} ${W * 0.672},${H * 0.318} ${W * 0.668},${H * 0.4} ${W * 0.63},${H * 0.37}" fill="#8e8a82"/>
<polygon points="${W * 0.6},${H * 0.322} ${W * 0.66},${H * 0.324} ${W * 0.655},${H * 0.38}" fill="#6f6b64"/>
<!-- hairline crack -->
<path d="M${W * 0.63} ${H * 0.37} l -40 60 l 18 40 l -30 70" stroke="#57534d" stroke-width="2.5" fill="none"/>
<!-- green masking tape X -->
<g opacity="0.93">
  <rect x="${W * 0.37}" y="${H * 0.48}" width="${W * 0.3}" height="46" fill="#4ade80" transform="rotate(32 ${W * 0.52} ${H * 0.505})"/>
  <rect x="${W * 0.37}" y="${H * 0.48}" width="${W * 0.3}" height="46" fill="#4ade80" transform="rotate(-32 ${W * 0.52} ${H * 0.505})"/>
</g>
<!-- tapping rod tip -->
<g transform="rotate(-24 ${W * 0.2} ${H * 0.9})">
  <rect x="${W * 0.02}" y="${H * 0.86}" width="${W * 0.32}" height="20" rx="10" fill="#c0c4c8"/>
  <circle cx="${W * 0.34}" cy="${H * 0.86 + 10}" r="22" fill="#9aa0a6"/>
</g>
<rect width="${W}" height="${H}" fill="url(#light)"/>
<rect width="${W}" height="${H}" fill="url(#vig)"/>
</svg>`;

// 3. Walnut laminate wardrobe, edge-banding peeling near handle.
const grain = `<filter id="grain" x="0" y="0" width="100%" height="100%">
  <feTurbulence type="fractalNoise" baseFrequency="0.004 0.09" numOctaves="4" seed="4" result="n"/>
  <feColorMatrix in="n" type="matrix" values="0 0 0 0 0.16  0 0 0 0 0.09  0 0 0 0 0.04  0 0 0 0.85 0"/>
</filter>`;
const lam = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<defs>
  ${grain}
  ${noise("speck", 0.9, 1, 2, 0.12)}
  <linearGradient id="door" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#6b4630"/><stop offset="1" stop-color="#5a3925"/></linearGradient>
  <linearGradient id="light" x1="0" y1="0" x2="1" y2="0.4"><stop offset="0" stop-color="#fff" stop-opacity="0.22"/><stop offset="0.6" stop-color="#fff" stop-opacity="0"/></linearGradient>
  <linearGradient id="handle" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2a2a2a"/><stop offset="0.5" stop-color="#5b5b5b"/><stop offset="1" stop-color="#1f1f1f"/></linearGradient>
  ${vignette}
</defs>
<rect width="${W}" height="${H}" fill="url(#door)"/>
<rect width="${W}" height="${H}" filter="url(#grain)"/>
<!-- door gap between two leaves -->
<rect x="${W * 0.585}" y="0" width="10" height="${H}" fill="#1a110b"/>
<rect x="${W * 0.575}" y="0" width="8" height="${H}" fill="#8a6247"/>
<!-- long bar handle -->
<rect x="${W * 0.52}" y="${H * 0.25}" width="22" height="${H * 0.5}" rx="6" fill="url(#handle)"/>
<!-- peeled edge-banding curling off near handle (bbox ~ y .36-.76, x .52-.66) -->
<path d="M${W * 0.575} ${H * 0.4} C ${W * 0.62} ${H * 0.43}, ${W * 0.66} ${H * 0.52}, ${W * 0.63} ${H * 0.62} L ${W * 0.588} ${H * 0.72} L ${W * 0.583} ${H * 0.4} Z" fill="#a07656"/>
<path d="M${W * 0.575} ${H * 0.4} C ${W * 0.62} ${H * 0.43}, ${W * 0.66} ${H * 0.52}, ${W * 0.63} ${H * 0.62}" stroke="#3a2315" stroke-width="3" fill="none"/>
<rect x="${W * 0.576}" y="${H * 0.4}" width="8" height="${H * 0.33}" fill="#d9c7a6"/>
<rect x="${W * 0.576}" y="${H * 0.4}" width="8" height="${H * 0.33}" filter="url(#speck)"/>
<!-- glue residue -->
<path d="M${W * 0.578} ${H * 0.45} q 4 30 -1 60 q 3 40 0 70" stroke="#efe6cf" stroke-width="2" fill="none" opacity="0.8"/>
<rect width="${W}" height="${H}" fill="url(#light)"/>
<rect width="${W}" height="${H}" fill="url(#vig)"/>
</svg>`;

// 4. Painted wall above skirting with dark scuff marks and a small dent (bbox ≈ [380,300,640,720]).
const scuff = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<defs>
  ${noise("paint", 0.03, 3, 31, 0.08, "0.4 0.38 0.35")}
  ${noise("speck", 0.9, 1, 17, 0.08)}
  <filter id="smudge" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="6"/></filter>
  <filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.2"/></filter>
  <linearGradient id="wall" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#efebe4"/><stop offset="1" stop-color="#e2ddd4"/></linearGradient>
  <linearGradient id="skirt" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbfaf7"/><stop offset="1" stop-color="#dcd8d0"/></linearGradient>
  <radialGradient id="dent" cx="45%" cy="40%" r="60%"><stop offset="0" stop-color="#8c857a" stop-opacity="0.55"/><stop offset="0.7" stop-color="#b8b1a5" stop-opacity="0.25"/><stop offset="1" stop-color="#e5e0d8" stop-opacity="0"/></radialGradient>
  <linearGradient id="light" x1="0" y1="0" x2="1" y2="0.3"><stop offset="0" stop-color="#fff" stop-opacity="0.25"/><stop offset="0.6" stop-color="#fff" stop-opacity="0"/></linearGradient>
  ${vignette}
</defs>
<rect width="${W}" height="${H}" fill="url(#wall)"/>
<rect width="${W}" height="${H}" filter="url(#paint)"/>
<rect width="${W}" height="${H}" filter="url(#speck)"/>
<!-- skirting board -->
<rect x="0" y="${H * 0.82}" width="${W}" height="${H * 0.18}" fill="url(#skirt)"/>
<rect x="0" y="${H * 0.82}" width="${W}" height="4" fill="#cfc9bf"/>
<!-- scuff marks: dragged furniture -->
<g filter="url(#smudge)" opacity="0.75">
  <path d="M${W * 0.25} ${H * 0.5} C ${W * 0.35} ${H * 0.47}, ${W * 0.45} ${H * 0.49}, ${W * 0.56} ${H * 0.46}" stroke="#4a443d" stroke-width="16" fill="none" stroke-linecap="round"/>
  <path d="M${W * 0.3} ${H * 0.56} C ${W * 0.4} ${H * 0.55}, ${W * 0.48} ${H * 0.57}, ${W * 0.53} ${H * 0.55}" stroke="#5b544b" stroke-width="10" fill="none" stroke-linecap="round"/>
</g>
<g filter="url(#soft)" opacity="0.8">
  <path d="M${W * 0.27} ${H * 0.495} L ${W * 0.52} ${H * 0.468}" stroke="#2f2a25" stroke-width="3" fill="none"/>
  <path d="M${W * 0.33} ${H * 0.552} L ${W * 0.5} ${H * 0.548}" stroke="#2f2a25" stroke-width="2" fill="none"/>
</g>
<!-- dent with chipped paint -->
<ellipse cx="${W * 0.63}" cy="${H * 0.6}" rx="46" ry="34" fill="url(#dent)"/>
<path d="M${W * 0.61} ${H * 0.585} q 18 -10 34 4 q -6 16 -28 14 z" fill="#cfc6b8" stroke="#9b9284" stroke-width="2"/>
<path d="M${W * 0.62} ${H * 0.62} q 16 6 30 -2" stroke="#fbfaf7" stroke-width="3" fill="none" opacity="0.8"/>
<rect width="${W}" height="${H}" fill="url(#light)"/>
<rect width="${W}" height="${H}" fill="url(#vig)"/>
</svg>`;

const jobs: [string, string][] = [["quartz-gap.jpg", quartz], ["hollow-tile.jpg", tile], ["laminate-peel.jpg", lam], ["wall-scuff.jpg", scuff]];
for (const [name, svg] of jobs) {
  const file = path.join(out, name);
  await sharp(Buffer.from(svg)).blur(0.6).modulate({ saturation: 1.05 }).jpeg({ quality: 86, mozjpeg: true }).toFile(file);
  console.log("sample →", path.relative(process.cwd(), file));
}
