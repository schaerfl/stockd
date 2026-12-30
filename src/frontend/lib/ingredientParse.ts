// Turns recipe lines ("2 EL Olivenöl", "1 1/2 cups flour, sifted") into
// things to buy. Pure functions without DOM or network, German and English.
//
// A recipe says what goes into the pot, a shopping list what goes into the
// basket. So grams and litres carry over, packs and cans become the app's own
// units, and kitchen measures (spoons, cloves, a pinch) become one piece with
// the recipe's amount kept as a note: nobody buys two spoons of oil.

export type Ingredient = {
  name: string;
  /** Amount to buy; null when the recipe names none ("Salz"). */
  quantity: number | null;
  /** One of the app's UNITS. */
  unit: string;
  /** The recipe's own measure when it is not something to buy ("EL"). */
  measure: string | null;
  /** The rest of the line: "fein gehackt", "à 400 g". */
  note: string;
};

type Unit = { unit: string; factor: number } | 'measure';

const UNITS: Record<string, Unit> = {};
const define = (words: string, u: Unit) => { for (const w of words.split(' ')) UNITS[w] = u; };
define('g gr gramm gram grams', { unit: 'g', factor: 1 });
define('kg kilo kilogramm kilogram kilograms', { unit: 'kg', factor: 1 });
define('pfund', { unit: 'g', factor: 500 });
define('oz ounce ounces', { unit: 'g', factor: 28.35 });
define('lb lbs pound pounds', { unit: 'g', factor: 453.6 });
define('ml milliliter millilitre milliliters millilitres', { unit: 'ml', factor: 1 });
define('cl', { unit: 'ml', factor: 10 });
define('dl', { unit: 'ml', factor: 100 });
define('l liter litre liters litres', { unit: 'L', factor: 1 });
define('packung packungen pck pkg pkt päckchen paket pakete beutel tüte tüten pack packs packet packets package packages bag bags', { unit: 'pack', factor: 1 });
define('dose dosen can cans tin tins', { unit: 'can', factor: 1 });
define('flasche flaschen bottle bottles', { unit: 'bottle', factor: 1 });
define('stück stücke stk st piece pieces pcs', { unit: 'pcs', factor: 1 });
define('el esslöffel tl teelöffel tbsp tablespoon tablespoons tbs tsp teaspoon teaspoons tasse tassen cup cups', 'measure');
define('prise prisen pinch pinches msp messerspitze messerspitzen spritzer schuss splash dash dashes etwas handvoll handful handfuls tropfen drops', 'measure');
define('zehe zehen knoblauchzehe knoblauchzehen clove cloves scheibe scheiben slice slices blatt blätter leaves zweig zweige stiel stiele sprig sprigs stange stangen stalk stalks stick sticks', 'measure');
define('bund bunch bunches kopf köpfe head heads würfel cube cubes glas gläser jar jars becher tub tubs rolle rollen knolle knollen', 'measure');

/** Measures that are sold as they are: "2 Bund" means buying two. */
const COUNTED = new Set('bund bunch bunches kopf köpfe head heads würfel cube cubes glas gläser jar jars becher tub tubs rolle rollen knolle knollen'.split(' '));
/** These words are the ingredient themselves when nothing follows. */
const IS_NAME: Record<string, string> = { knoblauchzehe: 'Knoblauch', knoblauchzehen: 'Knoblauch' };

const FRACTIONS: Record<string, number> = {
  '½': 1 / 2, '⅓': 1 / 3, '⅔': 2 / 3, '¼': 1 / 4, '¾': 3 / 4, '⅛': 1 / 8, '⅜': 3 / 8, '⅝': 5 / 8, '⅞': 7 / 8, '⅕': 1 / 5,
};
const FRACTION_CHARS = Object.keys(FRACTIONS).join('');
// 1 1/2 · 1/2 · 1 ½ · ½ · 1.000 · 1,000 · 1,5 · 2
const NUM = `(?:\\d+\\s+\\d+\\s*/\\s*\\d+|\\d+\\s*/\\s*\\d+|\\d*\\s?[${FRACTION_CHARS}]|\\d{1,3}(?:\\.\\d{3})+(?!\\d)|\\d{1,3}(?:,\\d{3})+(?!\\d)|\\d+(?:[.,]\\d+)?)`;
const AMOUNT = new RegExp(`^(${NUM})(?:\\s*(?:-|–|—|bis|to|or|oder)\\s*(${NUM}))?\\s*(?:x\\s+|×\\s*)?`, 'i');
const LEAD = /^(?:[-–•*·▢☐]+\s*|(?:ca|etwa|circa|ungefähr|about|approx|approximately|evtl|optional)\b\.?:?\s*)+/i;

/** "1 and 1/4 cups" */
const ONE_AND_A_HALF = new RegExp(`^(\\d+)\\s+(?:and|und|&)\\s+(?=\\d+\\s*/|[${FRACTION_CHARS}])`, 'i');
/** "2 x 400g tins": the size of each, not another amount. */
const SIZE = /^(\d+(?:[.,]\d+)?\s?(?:g|kg|ml|cl|dl|l|oz))\b\s+(?=\p{L})/iu;
/** English recipes describe the cutting without a comma: "onions finely chopped". */
const PREPARED = /\s+((?:(?:very|finely|roughly|coarsely|thinly|thickly|freshly|lightly|and|or)\s+)*(?:chopped|sliced|diced|grated|minced|crushed|trimmed|peeled|deseeded|drained|rinsed|halved|quartered|beaten|softened|melted|leaves picked|to serve|to taste|for (?:serving|garnish|dusting|greasing))\b.*)$/i;

/** Bought or measured in such small numbers that "1.250 kg" cannot mean thousands. */
const isLarge = (u?: Unit) => u !== undefined && (u === 'measure' || u.unit === 'kg' || u.unit === 'L' || u.factor > 1);

/**
 * One number as recipes write it. Three digits after a dot or comma are
 * ambiguous: "1.000 g" and "1,000 g" are thousands, "1.250 kg" and "0.125 l"
 * are not.
 */
export function parseNumber(raw: string, unit?: Unit): number {
  const s = raw.trim();
  const frac = s.match(/^(?:(\d+)\s+)?(\d+)\s*\/\s*(\d+)$/);
  if (frac) return Number(frac[1] ?? 0) + (Number(frac[3]) ? Number(frac[2]) / Number(frac[3]) : 0);
  const last = s.slice(-1);
  if (FRACTIONS[last] !== undefined) return Number(s.slice(0, -1).trim() || 0) + FRACTIONS[last];
  const groups = s.split(/[.,]/).length;
  if (/^[1-9]\d{0,2}(?:(?:\.\d{3})+|(?:,\d{3})+)$/.test(s) && (groups > 2 || !isLarge(unit))) return Number(s.replace(/[.,]/g, ''));
  return Number(s.replace(',', '.'));
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,;:.–-]+|[\s,;:–-]+$/g, '').trim();

/** Reads one line. Null for blank lines and headings ("Für den Teig:"). */
export function parseIngredient(line: string): Ingredient | null {
  let rest = line.replace(/\u2044/g, '/').replace(/\s+/g, ' ').trim();
  if (!rest || /:$/.test(rest)) return null;
  const notes: string[] = [];

  // "Zwiebel(n)" and "Zwiebel/n" are plurals, "(gehackt)" a remark, which may
  // have brackets of its own.
  rest = rest.replace(/(\p{L})\((?:n|e|en|er|r|s|es)\)/giu, '$1').replace(/(\p{L}{3})\/(?:n|e|en|er|r|s|es)(?=[\s,(]|$)/giu, '$1');
  rest = rest.replace(/\s*\(((?:[^()]|\([^()]*\))*)\)/g, (_, inner: string) => { if (inner.trim()) notes.push(inner.trim()); return ' '; });
  rest = rest.replace(/\s+/g, ' ').trim().replace(LEAD, '');
  rest = rest.replace(ONE_AND_A_HALF, '$1 ');

  let quantity: number | null = null;
  const m = rest.match(AMOUNT);
  if (m) rest = rest.slice(m[0].length);
  else {
    const one = rest.match(/^(?:an?|eine?n?)\s+(?=\S)/i);
    if (one) { quantity = 1; rest = rest.slice(one[0].length); }
  }

  const size = m && /[x×]\s*$/i.test(m[0]) ? rest.match(SIZE) : null;
  if (size) { notes.push(size[1]); rest = rest.slice(size[0].length); }

  let unit = 'pcs';
  let measure: string | null = null;
  const word = rest.match(/^(\p{L}+)\.?(?=[\s/]|$)/u);
  const key = word?.[1].toLowerCase() ?? '';
  const known = Object.hasOwn(UNITS, key) ? UNITS[key] : undefined;
  if (m) {
    // A range is bought at its upper end.
    const n = parseNumber(m[2] ?? m[1], known);
    if (Number.isFinite(n) && n > 0) quantity = n;
  }
  const after = word ? tidy(rest.slice(word[0].length).replace(/^\s*\/\s*[\d.,]+\s*\p{L}+\.?/u, '')) : '';
  // Without an amount only the vague measures count ("etwas Salz"): "Dose
  // Tomaten" is one can, but "Glas" alone would be the thing itself.
  if (known && after) {
    rest = after;
    if (known === 'measure') measure = word![1];
    else {
      unit = known.unit;
      quantity = (quantity ?? 1) * known.factor;
      // "400g can chickpeas": the weight says it all.
      if (/^(g|kg|ml|L)$/.test(unit)) rest = rest.replace(/^(?:can|tin|pack|packet|bag|bottle|jar)s?\s+(?:of\s+)?(?=\p{L})/iu, '');
    }
  } else if (known && known !== 'measure' && /^(g|kg|ml|L)$/.test(known.unit)) {
    return null; // "250 g" of nothing
  } else if (known && IS_NAME[key]) {
    measure = word![1];
    rest = IS_NAME[key];
  }
  rest = rest.replace(/^(?:of|vom|von)\s+/i, '');

  // "Zwiebeln, fein gehackt": what follows the comma is for the cook. A
  // decimal comma was consumed with the amount above.
  const comma = rest.indexOf(',');
  if (comma > 0) {
    notes.unshift(tidy(rest.slice(comma + 1)));
    rest = rest.slice(0, comma);
  }
  const prepared = rest.match(PREPARED);
  if (prepared) {
    notes.unshift(prepared[1]);
    rest = rest.slice(0, prepared.index);
  }
  rest = rest.replace(/^(?:small|medium|medium-sized|large)\s+(?=\p{L})/iu, '');
  const garlic = rest.match(/^garlic (cloves?)$/i);
  if (garlic) { measure = garlic[1]; rest = 'garlic'; }
  const name = tidy(rest);
  if (!/\p{L}/u.test(name)) return null;
  return { name: name[0].toUpperCase() + name.slice(1), quantity, unit, measure, note: notes.filter(Boolean).join(', ') };
}

// Foods the plural rule below would tear apart.
const IRREGULAR: Record<string, string> = { eier: 'ei', lachs: 'lachs', kurbis: 'kurbis', kurbisse: 'kurbis', chicken: 'chicken' };

/** A key that is equal for singular and plural of most German and English nouns. */
export function stem(name: string): string {
  return name.toLowerCase().trim().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .split(/[\s-]+/)
    .map((w) => {
      if (Object.hasOwn(IRREGULAR, w)) return IRREGULAR[w];
      // A lone "n" is a plural only after l or r (Kartoffeln), not in "Champignon";
      // an "s" after another s belongs to the word (Nuss, Nüsse).
      const m = w.match(/^(.{3,}?)(?:ern|er|en|es|e)$/) ?? w.match(/^(.{2,}[^s])s$/) ?? w.match(/^(.{2,}[lr])n$/);
      return m ? m[1] : w;
    })
    .join(' ');
}

const STAPLES = new Set(['wasser', 'water', 'salz', 'salt', 'pfeffer', 'pepper', 'salz und pfeffer', 'salt and pepper', 'salz & pfeffer', 'salt & pepper'].map(stem));

/** Things nearly every kitchen has, so they start out unticked. */
export const isStaple = (name: string): boolean =>
  STAPLES.has(stem(name.replace(/^(?:warmes|lauwarmes|kaltes|heißes|warm|cold|hot|boiling|schwarzer|black|gemahlener|ground)\s+/i, '')));

export type ToBuy = { name: string; quantity: number; unit: string; note: string };

export function formatAmount(n: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n);
}

/** The amount to put on the list when the recipe is cooked `scale` times. */
export function toBuy(ing: Ingredient, scale = 1, locale?: string): ToBuy {
  const amount = ing.quantity === null ? null : ing.quantity * scale;
  const notes: string[] = [];
  let { unit } = ing;
  let quantity = amount ?? 1;
  if (ing.measure) {
    notes.push(amount === null ? ing.measure : `${formatAmount(amount, locale)} ${ing.measure}`);
    if (!COUNTED.has(ing.measure.toLowerCase())) quantity = 1;
  }
  // The list counts from 1 upwards, so less than a kilo or litre is given in
  // the smaller unit.
  if (unit === 'kg' && quantity < 1) { unit = 'g'; quantity *= 1000; }
  if (unit === 'L' && quantity < 1) { unit = 'ml'; quantity *= 1000; }
  if (unit === 'kg' || unit === 'L') quantity = Math.round(quantity * 100) / 100;
  else if (unit === 'g' || unit === 'ml') quantity = Math.max(1, Math.round(quantity));
  else {
    // Nobody sells half an onion.
    quantity = Math.max(1, Math.ceil(quantity - 0.001));
  }
  if (ing.note) notes.push(ing.note);
  return { name: ing.name.slice(0, 200), quantity: Math.min(quantity, 99999), unit, note: notes.join(', ').slice(0, 500) };
}

/**
 * Reads a whole recipe. An ingredient that turns up twice in the same measure
 * (flour for the dough and for the table) becomes one entry.
 */
export function parseIngredients(lines: string[]): Ingredient[] {
  const out: Ingredient[] = [];
  for (const line of lines) {
    const ing = parseIngredient(line);
    if (!ing) continue;
    const same = out.find((o) => stem(o.name) === stem(ing.name) && o.unit === ing.unit
      && o.measure?.toLowerCase() === ing.measure?.toLowerCase() && (o.quantity === null) === (ing.quantity === null));
    if (!same) { out.push(ing); continue; }
    if (same.quantity !== null && ing.quantity !== null) same.quantity += ing.quantity;
    if (ing.note && ing.note !== same.note) same.note = [same.note, ing.note].filter(Boolean).join(', ');
  }
  return out;
}
