import type { ReactNode } from 'react';

/**
 * Completion ring. Drawn as a stroked SVG arc via dash-offset rather than a
 * full circle, so a partial value reads as a real arc.
 */
export default function ProgressRing({
  pct, size = 76, stroke = 7, caption,
}: { pct: number; size?: number; stroke?: number; caption?: ReactNode }) {
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const clamped = Math.min(100, Math.max(0, pct));

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke="var(--color-fill)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke="var(--color-tint)" strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - clamped / 100)}
          style={{ transition: 'stroke-dashoffset .4s cubic-bezier(.2,.7,.2,1)' }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-[16px] font-extrabold leading-none tracking-[-0.02em] text-[var(--color-label)] tabular-nums">
          {Math.round(clamped)}%
        </span>
        {caption && <span className="text-[10.5px] font-medium text-[var(--color-label-2)] mt-0.5">{caption}</span>}
      </div>
    </div>
  );
}
