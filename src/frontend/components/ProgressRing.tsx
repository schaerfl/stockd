/**
 * Completion ring. Drawn as a stroked SVG arc via dash-offset rather than a
 * full circle, so a partial value reads as a real arc.
 */
export default function ProgressRing({
  pct, size = 66, stroke = 8,
}: { pct: number; size?: number; stroke?: number }) {
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const clamped = Math.min(100, Math.max(0, pct));

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke="var(--color-warm-200)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke="var(--color-tint)" strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - clamped / 100)}
          style={{ transition: 'stroke-dashoffset .4s cubic-bezier(.2,.7,.2,1)' }} />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-[14px] font-bold text-forest-500 tabular-nums">
        {Math.round(clamped)}%
      </span>
    </div>
  );
}
