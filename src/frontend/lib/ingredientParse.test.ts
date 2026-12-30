import { describe, expect, test } from 'bun:test';
import { isStaple, parseIngredient, parseIngredients, parseNumber, stem, toBuy } from './ingredientParse';

/** What ends up on the list, as "quantity unit name (note)". */
const buy = (line: string, scale = 1) => {
  const ing = parseIngredient(line);
  if (!ing) return null;
  const b = toBuy(ing, scale, 'en');
  return `${b.quantity} ${b.unit} ${b.name}${b.note ? ` (${b.note})` : ''}`;
};

describe('parseNumber', () => {
  test.each([
    ['2', 2], ['1,5', 1.5], ['1.5', 1.5], ['1/2', 0.5], ['1 1/2', 1.5], ['½', 0.5], ['1½', 1.5], ['1 ¾', 1.75], ['1.000', 1000], ['1,000', 1000], ['0.125', 0.125], ['0,125', 0.125], ['1/0', 0],
  ])('%s', (raw, n) => expect(parseNumber(raw)).toBeCloseTo(n));
});

describe('three digits after a dot or comma', () => {
  test.each([
    ['0.125 Liter Milch', '125 ml Milch'],
    ['1.250 kg Mehl', '1.25 kg Mehl'],
    ['1,250 kg Mehl', '1.25 kg Mehl'],
    ['1.125 l Milch', '1.13 L Milch'],
    ['1.000 g Mehl', '1000 g Mehl'],
    ['1,000 g beef', '1000 g Beef'],
    ['2,500 ml water', '2500 ml Water'],
    ['1.333 cups milk', '1 pcs Milk (1.33 cups)'],
  ])('%s', (line, want) => expect(buy(line)).toBe(want));
});

describe('lines from German recipes', () => {
  test.each([
    ['2 Zwiebel/n', '2 pcs Zwiebel'],
    ['2 Dosen Tomaten (à 400 g (Abtropfgewicht 240 g))', '2 can Tomaten (à 400 g (Abtropfgewicht 240 g))'],
    ['500 g Mehl', '500 g Mehl'],
    ['500g Mehl', '500 g Mehl'],
    ['0,5 kg Kartoffeln, festkochend', '500 g Kartoffeln (festkochend)'],
    ['1,5 kg Kartoffeln', '1.5 kg Kartoffeln'],
    ['1/4 l Milch', '250 ml Milch'],
    ['1.000 ml Gemüsebrühe', '1000 ml Gemüsebrühe'],
    ['2 EL Olivenöl', '1 pcs Olivenöl (2 EL)'],
    ['1 ½ TL Zimt', '1 pcs Zimt (1.5 TL)'],
    ['2 Zwiebel(n)', '2 pcs Zwiebel'],
    ['1/2 Zitrone (Bio)', '1 pcs Zitrone (Bio)'],
    ['2-3 Zehen Knoblauch', '1 pcs Knoblauch (3 Zehen)'],
    ['2 Knoblauchzehen', '1 pcs Knoblauch (2 Knoblauchzehen)'],
    ['1 Bund Petersilie', '1 pcs Petersilie (1 Bund)'],
    ['2 Bund Radieschen', '2 pcs Radieschen (2 Bund)'],
    ['1 Dose Tomaten (à 400 g)', '1 can Tomaten (à 400 g)'],
    ['1 Pck. Vanillezucker', '1 pack Vanillezucker'],
    ['ca. 200 g Feta', '200 g Feta'],
    ['etwas Salz', '1 pcs Salz (etwas)'],
    ['Salz und Pfeffer', '1 pcs Salz und Pfeffer'],
    ['4 Eier', '4 pcs Eier'],
    ['1 Prise(n) Zucker', '1 pcs Zucker (1 Prise)'],
    ['1 Pfund Hackfleisch', '500 g Hackfleisch'],
    ['3 Lorbeerblätter', '3 pcs Lorbeerblätter'],
    ['800 g Tomaten, geschälte (1 große Dose)', '800 g Tomaten (geschälte, 1 große Dose)'],
    ['1 Msp. Muskatnuss, frisch geriebene', '1 pcs Muskatnuss (1 Msp, frisch geriebene)'],
    ['0.5 Liter Milch', '500 ml Milch'],
    ['300 g Lasagneplatte(n)', '300 g Lasagneplatte'],
    ['eine Handvoll Rucola', '1 pcs Rucola (1 Handvoll)'],
    ['• 2 Stangen Lauch', '1 pcs Lauch (2 Stangen)'],
  ])('%s', (line, want) => expect(buy(line)).toBe(want));
});

describe('lines from English recipes', () => {
  test.each([
    ['1 and 1/4 cups milk', '1 pcs Milk (1.25 cups)'],
    ['1 1\u20442 cups milk', '1 pcs Milk (1.5 cups)'],
    ['800 g / 28 oz can chopped tomatoes', '800 g Chopped tomatoes'],
    ['1 1/2 cups all-purpose flour, sifted', '1 pcs All-purpose flour (1.5 cups, sifted)'],
    ['8 oz cream cheese', '227 g Cream cheese'],
    ['1 lb ground beef', '454 g Ground beef'],
    ['400g/14oz chopped tomatoes', '400 g Chopped tomatoes'],
    ['2 (400 g) cans chickpeas, drained', '2 can Chickpeas (drained, 400 g)'],
    ['3 cloves of garlic', '1 pcs Garlic (3 cloves)'],
    ['2 large eggs', '2 pcs Eggs'],
    // Lines from real pages.
    ['2 medium onions finely chopped', '2 pcs Onions (finely chopped)'],
    ['2 garlic cloves finely chopped', '1 pcs Garlic (2 cloves, finely chopped)'],
    ['2 x 400g tins plum tomatoes', '2 can Plum tomatoes (400g)'],
    ['75g parmesan grated, plus extra to serve', '75 g Parmesan (grated, plus extra to serve)'],
    ['2-3 sprigs rosemary leaves picked and finely chopped', '1 pcs Rosemary (3 sprigs, leaves picked and finely chopped)'],
    ['1 red chilli deseeded and finely chopped (optional)', '1 pcs Red chilli (deseeded and finely chopped, optional)'],
    ['1 (28 ounce) can crushed tomatoes', '1 can Crushed tomatoes (28 ounce)'],
    ['0.75 pound lean ground beef', '340 g Lean ground beef'],
    ['a pinch of salt', '1 pcs Salt (1 pinch)'],
    ['2 to 3 carrots', '3 pcs Carrots'],
  ])('%s', (line, want) => expect(buy(line)).toBe(want));
});

test('headings and blank lines are no ingredients', () => {
  for (const line of ['', '   ', 'Für den Teig:', '---', '250 g', '12']) expect(parseIngredient(line)).toBeNull();
});

test('a unit word on its own is the ingredient', () => {
  expect(buy('Würfel')).toBe('1 pcs Würfel');
});

test('scaling', () => {
  expect(buy('250 g Mehl', 2)).toBe('500 g Mehl');
  expect(buy('1 kg Mehl', 0.5)).toBe('500 g Mehl');
  expect(buy('3 Zwiebeln', 0.5)).toBe('2 pcs Zwiebeln');
  expect(buy('2 EL Öl', 1.5)).toBe('1 pcs Öl (3 EL)');
  expect(buy('Salz', 3)).toBe('1 pcs Salz');
  expect(buy('3 Eier', 1 / 3)).toBe('1 pcs Eier');
});

test('the same ingredient twice becomes one entry, another measure stays apart', () => {
  const list = parseIngredients(['Teig:', '300 g Mehl', '1 Zwiebel', '50 g Mehl, zum Bestäuben', '2 EL Mehl', '2 Zwiebeln']);
  expect(list.map((i) => [i.name, i.quantity, i.unit, i.measure, i.note])).toEqual([
    ['Mehl', 350, 'g', null, 'zum Bestäuben'],
    ['Zwiebel', 3, 'pcs', null, ''],
    ['Mehl', 2, 'pcs', 'EL', ''],
  ]);
});

test('stem joins singular and plural but not different things', () => {
  for (const [a, b] of [['Champignon', 'Champignons'], ['Lachs', 'Lachse'], ['Ei', 'Eier'], ['Walnuss', 'Walnüsse'], ['Kürbis', 'Kürbisse'], ['Huhn', 'Hühner'], ['Onion', 'onions'], ['Lemon', 'lemons'], ['Prawn', 'prawns'], ['Chicken', 'chickens'], ['Kartoffel', 'Kartoffeln'],
    ['Zwiebel', 'Zwiebeln'], ['Tomate', 'Tomaten'], ['Möhre', 'möhren'], ['egg', 'eggs'], ['tomato', 'tomatoes'], ['Rote Zwiebel', 'rote Zwiebeln']]) {
    expect(stem(a)).toBe(stem(b));
  }
  for (const [a, b] of [['Reis', 'Ei'], ['Milch', 'Mehl'], ['Salz', 'Salat'], ['Butter', 'Buttermilch']]) {
    expect(stem(a)).not.toBe(stem(b));
  }
});

test('staples', () => {
  for (const s of ['Salz', 'Pfeffer', 'Wasser', 'lauwarmes Wasser', 'Salt', 'Salz und Pfeffer', 'black pepper']) expect(isStaple(s)).toBe(true);
  for (const s of ['Salzstangen', 'Mineralwasser', 'Paprika', 'Öl']) expect(isStaple(s)).toBe(false);
});
