import { Plus } from 'lucide-react';

// The one "add" button of a screen. Convention: adding to the collection a
// screen shows is always this round button, bottom-right — header buttons are
// for secondary actions only (edit, delete, scan, start…). The parent must be
// `relative`, and its scroll area needs bottom padding (pb-32) so the last row
// can scroll clear of the button.
export default function Fab({ onClick, label, aboveTabBar = true }: {
  onClick: () => void;
  label: string;
  /** False on screens without the bottom tab bar. */
  aboveTabBar?: boolean;
}) {
  return (
    <button onClick={onClick} aria-label={label} title={label}
      className="fab absolute right-4 z-10"
      style={{
        bottom: aboveTabBar
          ? 'calc(74px + env(safe-area-inset-bottom) + 12px)'
          : 'calc(env(safe-area-inset-bottom) + 24px)',
      }}>
      <Plus size={20} strokeWidth={2.2} />
    </button>
  );
}
