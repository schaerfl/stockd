import { describe, expect, test } from 'bun:test';
import { fuzzyScore, fuzzyFilter } from './fuzzy';

describe('fuzzyScore', () => {
  test('exact match scores 1.0', () => {
    expect(fuzzyScore('Bananas', 'bananas')).toBe(1.0);
  });

  test('prefix beats substring beats subsequence', () => {
    const prefix = fuzzyScore('mil', 'Milk');
    const substring = fuzzyScore('mil', 'Buttermilk');
    const subsequence = fuzzyScore('mlk', 'Mulled wine keg');
    expect(prefix).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(subsequence);
  });

  test('is insensitive to diacritics', () => {
    expect(fuzzyScore('musli', 'Müsli')).toBe(1.0);
  });

  test('word-boundary prefix scores 0.8', () => {
    expect(fuzzyScore('milk', 'Oat Milk')).toBe(0.8);
  });

  test('a non-match scores 0', () => {
    expect(fuzzyScore('xyz', 'Bananas')).toBe(0);
  });

  test('empty query matches everything', () => {
    expect(fuzzyScore('', 'Bananas')).toBe(1.0);
    expect(fuzzyScore('   ', 'Bananas')).toBe(1.0);
  });
});

describe('fuzzyFilter', () => {
  const items = [
    { name: 'Oat Milk' },
    { name: 'Milk' },
    { name: 'Bananas' },
    { name: 'Buttermilk' },
  ];

  test('sorts by score descending', () => {
    const result = fuzzyFilter(items, 'milk', (i) => i.name);
    expect(result.map((i) => i.name)).toEqual(['Milk', 'Oat Milk', 'Buttermilk']);
  });

  test('returns the input unchanged for an empty query', () => {
    expect(fuzzyFilter(items, '', (i) => i.name)).toBe(items);
    expect(fuzzyFilter(items, '  ', (i) => i.name)).toBe(items);
  });

  test('does not mutate the input array', () => {
    const input = [...items];
    fuzzyFilter(input, 'milk', (i) => i.name);
    expect(input.map((i) => i.name)).toEqual(items.map((i) => i.name));
  });
});
