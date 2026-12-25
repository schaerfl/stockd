import { expect, test } from 'bun:test';
import { guessCategory } from './foodCategory';

test.each([
  ['Zwiebeln', 'Produce'], ['Rote Zwiebeln', 'Produce'], ['Kirschtomaten', 'Produce'], ['Äpfel', 'Produce'], ['Lean ground beef', 'Meat & Fish'],
  ['Hackfleisch', 'Meat & Fish'], ['Eier', 'Dairy & Eggs'], ['Vollmilch', 'Dairy & Eggs'], ['Butter', 'Dairy & Eggs'], ['Schlagsahne', 'Dairy & Eggs'],
  ['Rotwein', 'Beverages'], ['Vollkornbrot', 'Bakery'], ['Carrots', 'Produce'],
  ['Champignons', 'Produce'], ['Champignon', 'Produce'], ['Ananas', 'Produce'], ['Raclettekäse', 'Dairy & Eggs'], ['Vegane Käsescheiben', 'Dairy & Eggs'], ['Leberkäse', 'Meat & Fish'],
])('%s is in %s', (name, cat) => expect(guessCategory(name)).toBe(cat));

test.each(['Kokosmilch', 'Tomatenmark', 'Mehl', 'Zucker', 'Muskatnuss', 'Olivenöl', 'Reis', 'Peanut butter', 'Black pepper', 'Salz', 'Gemüsebrühe', 'Nudeln', 'Kichererbsen', 'Eiswürfel', 'Backpulver', 'Holzkohle'])(
  'no guess for %s', (name) => expect(guessCategory(name)).toBeUndefined());
