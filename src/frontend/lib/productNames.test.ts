import { expect, test } from 'bun:test';
import { suggestNames } from './productNames';

const known = ['Milch', 'Butter', 'Salzbutter', 'Rote Zwiebeln', 'Zwiebel', 'Schokolade', ''];
const of = (name: string, brand = '', generic = '') => suggestNames({ name, brand, generic }, known);

test('the household\'s own names come first', () => {
  expect(of('Butter mild gesäuert', 'Kerrygold')).toEqual(['Butter', 'Butter mild gesäuert', 'Kerrygold Butter mild gesäuert']);
  expect(of('Zwiebeln, rote')).toEqual(['Rote Zwiebeln', 'Zwiebel', 'Zwiebeln, rote']);
});
test('parts of words do not count', () => expect(of('Buttermilch')).toEqual(['Buttermilch']));
test('what the product is counts as well', () => {
  expect(of('Nutella', 'Ferrero', 'Nuss-Nougat-Creme')).toEqual(['Nutella', 'Nuss-Nougat-Creme', 'Ferrero Nutella']);
  expect(of('Marzipan', 'Ritter Sport', 'Gefüllte Schokolade')).toEqual(['Schokolade', 'Marzipan', 'Gefüllte Schokolade', 'Ritter Sport Marzipan']);
});
test('no doubles, no brand twice, no essays', () => {
  expect(of('Haribo Goldbären', 'Haribo', 'haribo goldbären')).toEqual(['Haribo Goldbären']);
  expect(of('Milch', '', 'x'.repeat(61))).toEqual(['Milch']);
});
