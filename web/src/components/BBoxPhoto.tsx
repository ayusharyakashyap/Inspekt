import { useState } from "react";
import { Scan } from "lucide-react";
import type { Finding } from "../lib/types";
import { mediaUrl } from "../lib/api";
import { cx } from "./ui";

/** HD evidence photo with a CAD-style SVG precision callout over Gemini's [ymin,xmin,ymax,xmax] 0..1000 box. */
export function BBoxPhoto({ finding, className }: { finding: Finding; className?: string }) {
  const [show, setShow] = useState(true);
  const b = finding.boundingBox;
  if (!finding.photoKey)
    return (
      <div className={cx("grid aspect-[4/3] place-items-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-center font-mono text-[11px] text-slate-400", className)}>
        <div>
          <Scan className="mx-auto mb-1 h-5 w-5" />
          awaiting evidence capture…
        </div>
      </div>
    );
  const x = b ? b.xmin / 10 : 0, y = b ? b.ymin / 10 : 0, w = b ? (b.xmax - b.xmin) / 10 : 0, h = b ? (b.ymax - b.ymin) / 10 : 0;
  const tick = 2.2;
  const labelLeft = x + w / 2 > 50;
  return (
    <div className={cx("group relative aspect-[4/3] overflow-hidden rounded-lg bg-slate-900", className)}>
      <img src={mediaUrl(finding.photoKey)} alt={finding.title} className="h-full w-full object-cover" />
      {b && show && (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full">
          <defs>
            <mask id={`m-${finding.id}`}>
              <rect width="100" height="100" fill="white" />
              <rect x={x} y={y} width={w} height={h} fill="black" />
            </mask>
          </defs>
          <rect width="100" height="100" fill="rgba(11,15,23,0.38)" mask={`url(#m-${finding.id})`} />
          <rect x={x} y={y} width={w} height={h} fill="none" stroke="#EF4444" strokeWidth="0.45" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 1.5 }} />
          {/* corner ticks */}
          {[
            [x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1],
          ].map(([cx0, cy0, dx, dy], i) => (
            <path key={i} d={`M${cx0} ${cy0 + dy * tick} L${cx0} ${cy0} L${cx0 + dx * tick} ${cy0}`} fill="none" stroke="#F59E0B" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 3 }} />
          ))}
          {/* dimension leader */}
          <line x1={x} y1={Math.max(1.5, y - 3)} x2={x + w} y2={Math.max(1.5, y - 3)} stroke="#F59E0B" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 1 }} strokeDasharray="2 2" />
          <line x1={x + w / 2} y1={y + h / 2} x2={labelLeft ? x - 4 : x + w + 4} y2={y + h / 2} stroke="#EF4444" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 1 }} />
        </svg>
      )}
      {b && show && (
        <div
          className="pointer-events-none absolute -translate-y-1/2 rounded bg-red-500 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white shadow"
          style={{ top: `${y + h / 2}%`, ...(labelLeft ? { right: `${100 - x + 4}%` } : { left: `${x + w + 4}%` }) }}
        >
          {finding.ref}
          {finding.checklistCode ? ` · ${finding.checklistCode}` : ""}
        </div>
      )}
      <div className="absolute left-2 top-2 flex gap-1.5 font-mono text-[10px]">
        <span className="rounded bg-black/60 px-1.5 py-0.5 text-white">{finding.ref}</span>
        {b && <span className="rounded bg-black/60 px-1.5 py-0.5 text-amber-300">[{b.ymin},{b.xmin},{b.ymax},{b.xmax}]</span>}
      </div>
      {b && (
        <button onClick={() => setShow((s) => !s)} className="absolute bottom-2 right-2 rounded bg-black/60 px-2 py-1 font-mono text-[10px] text-white opacity-80 hover:opacity-100">
          {show ? "hide bbox" : "show bbox"}
        </button>
      )}
    </div>
  );
}
