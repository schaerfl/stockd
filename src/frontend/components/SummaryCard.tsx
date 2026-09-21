import type { ReactNode } from 'react';
import ProgressRing from './ProgressRing';

/**
 * The featured stat card at the top of a screen: a big number with its unit,
 * optional neutral tags, and a completion ring on the right. A <button> when
 * the whole card is an action, a plain <div> otherwise.
 */
export default function SummaryCard({ label, value, unit, tags, pct, caption, onClick }: {
  label: ReactNode;
  value: ReactNode;
  unit: ReactNode;
  tags?: ReactNode[];
  pct: number;
  caption?: ReactNode;
  onClick?: () => void;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      {...(onClick ? { onClick, type: 'button' as const } : {})}
      className={`feat w-full text-left flex items-center gap-4 ${onClick ? 'cursor-pointer' : ''}`}
    >
      <div className="flex-1 min-w-0 flex flex-col gap-1.5">
        <span className="text-[13px] font-semibold text-[var(--color-label-2)]">{label}</span>
        <span className="flex items-baseline gap-1.5">
          <span className="text-[48px] font-extrabold tracking-[-0.05em] leading-[0.9] tabular-nums">{value}</span>
          <span className="text-[15px] font-semibold text-[var(--color-label-2)]">{unit}</span>
        </span>
        {tags && tags.length > 0 && (
          <span className="flex gap-1.5 mt-1 flex-wrap">
            {tags.map((tag, i) => <span key={i} className="tag neutral">{tag}</span>)}
          </span>
        )}
      </div>
      <ProgressRing pct={pct} caption={caption} />
    </Tag>
  );
}
