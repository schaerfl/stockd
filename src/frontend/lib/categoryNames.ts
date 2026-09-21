// Category names are persisted in the DB as the literal translated string the
// user picked at setup time. This map lets us recover the i18n key from any of
// the known seeded names (across all locales) so a later language switch still
// renders the right label.

export const NAME_TO_KEY: Record<string, string> = {
  // English (en.json + seed migration)
  'Produce':       'category.produce',
  'Dairy & Eggs':  'category.dairy',
  'Meat & Fish':   'category.meat',
  'Bakery':        'category.bakery',
  'Frozen':        'category.frozen',
  'Beverages':     'category.beverages',
  'Snacks':        'category.snacks',
  'Personal Care': 'category.personalCare',
  'Cleaning':      'category.cleaning',
  'Other':         'category.other',
  // German (de.json)
  'Obst & Gemüse': 'category.produce',
  'Milch & Eier':  'category.dairy',
  'Fleisch & Fisch': 'category.meat',
  'Backwaren':     'category.bakery',
  'Tiefkühl':      'category.frozen',
  'Getränke':      'category.beverages',
  'Körperpflege':  'category.personalCare',
  'Reinigung':     'category.cleaning',
  'Sonstiges':     'category.other',
};

/** Resolve a (possibly localized) seeded category name to its translated form
 * for the active locale. User-created categories (no key match) pass through. */
export function translateCategoryName(name: string | null | undefined, t: (key: string) => string): string {
  if (!name) return '';
  const key = NAME_TO_KEY[name];
  return key ? t(key) : name;
}
