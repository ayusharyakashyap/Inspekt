import { useState } from "react";
import { Camera } from "lucide-react";
import type { Finding } from "../lib/types";
import { mediaUrl } from "../lib/api";
import { cx } from "./ui";

/** Evidence photo with a drafting-style callout around the defect region (0..1000 normalized box). */
export function BBoxPhoto({ finding, className, waitingFor = "inspector" }: { finding: Finding; className?: string; waitingFor?: string }) {
  const [show, setShow] = useState(true);
  const b = finding.boundingBox;
  if (!finding.photoKey)
    return (
      <div className={cx("grid aspect-[4/3] place-items-center rounded-lg bg-band text-center", className)}>
        <div className="px-4 text-sm text-ink-2">
          <Camera className="mx-auto mb-2 h-5 w-5" />
          Waiting for a photo from the {waitingFor.toLowerCase()}
        </div>
      </div>
    );
  const x = b ? b.xmin / 10 : 0, y = b ? b.ymin / 10 : 0, w = b ? (b.xmax - b.xmin) / 10 : 0, h = b ? (b.ymax - b.ymin) / 10 : 0;
  const tick = 2.4;
  const labelLeft = x + w / 2 > 55;
  return (
    <figure className={cx("group relative aspect-[4/3] overflow-hidden rounded-lg bg-[#2a2a2e]", className)}>
      <img src={mediaUrl(finding.photoKey)} alt={finding.title} className="h-full w-full object-cover" />
      {b && show && (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
          <defs>
            <mask id={`m-${finding.id}`}>
              <rect width="100" height="100" fill="white" />
              <rect x={x} y={y} width={w} height={h} fill="black" />
            </mask>
          </defs>
          <rect width="100" height="100" fill="rgba(24,24,27,0.32)" mask={`url(#m-${finding.id})`} />
          <rect x={x} y={y} width={w} height={h} fill="none" stroke="#DC2626" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 1.5 }} />
          {[
            [x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1],
          ].map(([cx0, cy0, dx, dy], i) => (
            <path key={i} d={`M${cx0} ${cy0 + dy * tick} L${cx0} ${cy0} L${cx0 + dx * tick} ${cy0}`} fill="none" stroke="#F59E0B" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 3 }} />
          ))}
          <line x1={x + w / 2} y1={y + h / 2} x2={labelLeft ? x - 3 : x + w + 3} y2={y + h / 2} stroke="#DC2626" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 1 }} />
        </svg>
      )}
      {b && show && (
        <span
          className="pointer-events-none absolute -translate-y-1/2 rounded bg-crit px-1.5 py-0.5 font-mono text-xs font-medium text-white"
          style={{ top: `${y + h / 2}%`, ...(labelLeft ? { right: `${100 - x + 3}%` } : { left: `${x + w + 3}%` }) }}
        >
          {finding.ref}
          {finding.checklistCode ? ` · ${finding.checklistCode}` : ""}
        </span>
      )}
      {b && (
        <button
          onClick={() => setShow((s) => !s)}
          className="absolute bottom-2 right-2 rounded-md bg-ink/70 px-2 py-1 text-xs font-medium text-white opacity-90 transition-opacity hover:opacity-100"
        >
          {show ? "Hide callout" : "Show callout"}
        </button>
      )}
    </figure>
  );
}
