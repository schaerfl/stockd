import type { ReactNode } from 'react';
import { ChevronLeft } from '../lib/ui-icons';

interface PageHeaderProps {
  /** Large title (h1). Accepts markup for e.g. a leading emoji. */
  title: ReactNode;
  /** Short count/status tag rendered next to the title. */
  tag?: ReactNode;
  /** Tag colour: green tint (default) or amber for "running low". */
  tagTone?: 'green' | 'amber';
  /** Detail-screen variant: back chevron on the left of the title row. */
  back?: { label: string; onClick: () => void };
  /** Buttons on the title row, right-aligned. */
  actions?: ReactNode;
}

/**
 * Unified screen header: one row holding the optional back chevron, the large
 * title with an optional count tag, and the action buttons. The same height
 * and title position on every screen is the point.
 */
export default function PageHeader({ title, tag, tagTone, back, actions }: PageHeaderProps) {
  return (
    // The inset only clears the status bar; padding has to be added on top of
    // it, or the title lands flush against the clock — and on iOS the
    // translucent status bar blurs whatever sits directly under it.
    <div className="px-5 pb-1.5 shrink-0" style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 14px)' }}>
      <div className="flex items-center gap-1 h-11">
        {back && (
          <button onClick={back.onClick} aria-label={back.label}
            className="w-8 h-11 -ml-2 flex items-center justify-center shrink-0 text-[var(--color-label)]">
            <ChevronLeft size={22} />
          </button>
        )}
        <div className="flex-1 min-w-0 flex items-center gap-2.5 mr-2">
          <h1 className="m-0 min-w-0 truncate text-[26px] font-extrabold leading-[1.1] tracking-[-0.04em] text-[var(--color-label)]">{title}</h1>
          {tag != null && tag !== '' && <span className={`tag ${tagTone === 'amber' ? 'amber' : ''}`}>{tag}</span>}
        </div>
        {actions && <div className="flex items-center gap-1.5 shrink-0">{actions}</div>}
      </div>
    </div>
  );
}
