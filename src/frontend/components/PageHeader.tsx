import type { ReactNode } from 'react';
import { ChevronLeft } from 'lucide-react';

interface PageHeaderProps {
  /** Large title (h1). Accepts markup for e.g. a leading emoji. */
  title: ReactNode;
  /** Optional muted line directly under the title. */
  sub?: ReactNode;
  /** Buttons on the title row, right-aligned and centered to the title line. */
  actions?: ReactNode;
  /** Detail-screen variant: back row above the title. */
  back?: { label: string; onClick: () => void };
  /** Buttons on the right side of the back row. */
  backActions?: ReactNode;
}

/**
 * Unified screen header: optional back row, then a large-title row with the
 * action buttons on the same line as the title. Typography mirrors the old
 * `.lt-block` rules (30px bold, -0.022em tracking, 12.5px muted sub).
 */
export default function PageHeader({ title, sub, actions, back, backActions }: PageHeaderProps) {
  return (
    <div className="px-6 pb-2.5" style={{ paddingTop: 'calc(max(0.5rem, env(safe-area-inset-top)))' }}>
      {back && (
        <div className="flex items-center justify-between min-h-[38px]">
          <button onClick={back.onClick} className="flex items-center gap-0.5 text-forest-500 text-[15px]">
            <ChevronLeft size={18} strokeWidth={2.2} /> {back.label}
          </button>
          {backActions && <div className="flex items-center gap-1.5">{backActions}</div>}
        </div>
      )}
      <div className={`flex items-center justify-between gap-3 ${back ? 'pt-1' : 'pt-2'}`}>
        <h1 className="min-w-0 truncate text-[30px] font-bold leading-[1.1] tracking-[-0.022em] text-[var(--color-label)]">
          {title}
        </h1>
        {actions && <div className="flex items-center gap-1.5 shrink-0">{actions}</div>}
      </div>
      {sub && <div className="mt-[5px] text-[12.5px] text-[var(--color-label-3)]">{sub}</div>}
    </div>
  );
}
