import { LIST_EMOJIS } from '../lib/constants';
import { CategoryGlyph, resolveIcon, resolveTone } from '../lib/icons';

// Stored data stays an emoji; the picker shows one tile per distinct icon, so
// two emoji that draw the same glyph don't appear as identical choices.
function distinct(emojis: string[]) {
  return emojis.filter((e, i, all) =>
    all.findIndex((x) => (resolveIcon(x)?.Icon ?? x) === (resolveIcon(e)?.Icon ?? e)) === i);
}
const LIST_PICKER = distinct(LIST_EMOJIS);

export default function ListIconPicker({ value, onChange, label, emojis }: {
  value: string;
  onChange: (emoji: string) => void;
  label: string;
  /** Palette to offer; defaults to the list palette. */
  emojis?: string[];
}) {
  const picker = emojis ? distinct(emojis) : LIST_PICKER;
  // A value outside the palette (or collapsed into a sibling) stays selectable.
  const options = picker.includes(value) ? picker : [value, ...picker];
  return (
    <div role="group" aria-label={label} className="grid grid-cols-5 gap-2">
      {options.map((e) => {
        const on = e === value;
        const tone = resolveTone(e);
        return (
          <button key={e} type="button" aria-pressed={on} aria-label={e} onClick={() => onChange(e)}
            className="aspect-square rounded-[16px] flex items-center justify-center border"
            style={on
              ? { background: `var(--cat-${tone}-bg)`, color: `var(--cat-${tone}-fg)`, borderColor: `var(--cat-${tone}-fg)` }
              : { background: 'var(--color-warm-100)', color: 'var(--color-label-2)', borderColor: 'var(--color-separator)' }}>
            <CategoryGlyph emoji={e} size={20} />
          </button>
        );
      })}
    </div>
  );
}
