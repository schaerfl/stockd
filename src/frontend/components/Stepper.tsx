import type { ReactNode } from 'react';
import { Minus, Plus } from '../lib/ui-icons';

/**
 * Quantity stepper for item rows. Every button stops propagation because the
 * rows it sits in are themselves pressable (tick on tap).
 */
export default function Stepper({ value, unit, onDec, onInc, decLabel, incLabel, disabled }: {
  value: ReactNode;
  unit?: ReactNode;
  onDec: () => void;
  onInc: () => void;
  decLabel: string;
  incLabel: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center shrink-0">
      <button type="button" aria-label={decLabel} disabled={disabled}
        onClick={(e) => { e.stopPropagation(); onDec(); }}
        className="w-9 h-9 flex items-center justify-center border-none bg-transparent text-[var(--color-label-2)]">
        <Minus size={16} />
      </button>
      <span className="min-w-[44px] text-center text-[15px] font-bold tabular-nums">
        {value}
        {unit && <span className="ml-1 text-[12.5px] font-medium text-[var(--color-label-2)]">{unit}</span>}
      </span>
      <button type="button" aria-label={incLabel} disabled={disabled}
        onClick={(e) => { e.stopPropagation(); onInc(); }}
        className="w-9 h-9 flex items-center justify-center border-none bg-transparent text-[var(--color-tint)]">
        <Plus size={16} />
      </button>
    </div>
  );
}
