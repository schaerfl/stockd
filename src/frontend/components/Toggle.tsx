/**
 * iOS-style switch on the shared .toggle-track classes. Stops propagation so
 * it can sit inside a pressable settings row.
 */
export default function Toggle({ on, onChange, label }: {
  on: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label}
      onClick={(e) => { e.stopPropagation(); onChange(!on); }}
      className={`toggle-track ${on ? 'active' : ''}`}>
      <span className="toggle-knob" />
    </button>
  );
}
