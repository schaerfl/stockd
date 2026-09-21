import { Plus } from '../lib/ui-icons';

// The one "add" button of a screen. Convention: adding to the collection a
// screen shows is always this round button, bottom-right — header buttons are
// for secondary actions only (edit, delete, scan, start…). The parent must be
// `relative`, and its scroll area needs the `pb-tabbar` padding so the last
// row can scroll clear of the button and the floating tab bar.
export default function Fab({ onClick, label, aboveTabBar = true }: {
  onClick: () => void;
  label: string;
  /** False on screens without the bottom tab bar. */
  aboveTabBar?: boolean;
}) {
  return (
    <button onClick={onClick} aria-label={label} title={label}
      className="fab absolute right-[18px] z-20"
      style={{
        bottom: aboveTabBar
          ? 'calc(104px + env(safe-area-inset-bottom))'
          : 'calc(env(safe-area-inset-bottom) + 24px)',
      }}>
      <Plus size={24} />
    </button>
  );
}
