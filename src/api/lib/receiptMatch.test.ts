import { describe, expect, test } from 'bun:test';
import { normalizeName, scoreLine, matchReceiptLines } from './receiptMatch';

describe('normalizeName', () => {
  test('lowercases and harmonizes umlauts', () => {
    expect(normalizeName('Vollmilch')).toBe('vollmilch');
    expect(normalizeName('Müller')).toBe('muller');
    expect(normalizeName('MUELLER')).toBe('muller');
    expect(normalizeName('Süße')).toBe('susse');
  });

  test('strips pack-size and quantity tokens', () => {
    expect(normalizeName('Tomaten 1kg')).toBe('tomaten');
    expect(normalizeName('VOLLMILCH 3,5%')).toBe('vollmilch');
    expect(normalizeName('Joghurt 500 g')).toBe('joghurt');
  });
});

describe('scoreLine', () => {
  test('exact and quantity-tolerant matches score high', () => {
    expect(scoreLine('Tomaten', 'Tomaten')).toBe(100);
    expect(scoreLine('Tomaten 1kg', 'Tomaten')).toBe(100);
  });

  test('plural / stem variants pass the threshold', () => {
    expect(scoreLine('Tomate', 'Tomaten')).toBeGreaterThanOrEqual(75);
    expect(scoreLine('APFEL', 'Äpfel')).toBeGreaterThanOrEqual(75);
  });

  test('unrelated names score zero', () => {
    expect(scoreLine('Vollmilch', 'Tomaten')).toBe(0);
  });
});

describe('matchReceiptLines', () => {
  const items = [
    { id: '1', name: 'Tomaten' },
    { id: '2', name: 'Vollmilch' },
    { id: '3', name: 'Butter' },
  ];

  test('matches OCR lines against list items', () => {
    const { matched, unmatched } = matchReceiptLines(
      [{ name: 'TOMATEN 1KG' }, { name: 'Vollmilch 3,5%' }, { name: 'Käse' }],
      items,
    );
    expect(matched.map((m) => m.item.id)).toEqual(['1', '2']);
    expect(unmatched).toEqual(['Käse']);
  });

  test('does not match ambiguous lines', () => {
    const { matched, unmatched } = matchReceiptLines(
      [{ name: 'Milch' }],
      [
        { id: '1', name: 'Milch' },
        { id: '2', name: 'Milch' },
      ],
    );
    expect(matched).toEqual([]);
    expect(unmatched).toEqual(['Milch']);
  });

  test('each item is claimed at most once', () => {
    const { matched } = matchReceiptLines(
      [{ name: 'Butter' }, { name: 'Butter' }],
      items,
    );
    expect(matched).toHaveLength(1);
  });
});
