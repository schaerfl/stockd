import { describe, expect, test } from 'bun:test';
import { moveBy, sortByAisle } from './aisles';

const same = (id: string) => id;

describe('sortByAisle', () => {
  test('follows the order of the store', () => {
    expect(sortByAisle(['produce', 'dairy', 'bakery'], ['bakery', 'produce', 'dairy'], same)).toEqual(['bakery', 'produce', 'dairy']);
  });
  test('categories the store does not know come last, in their usual order', () => {
    expect(sortByAisle(['new', 'produce', 'uncategorized', 'bakery'], ['bakery', 'gone', 'produce'], same)).toEqual(['bakery', 'produce', 'new', 'uncategorized']);
  });
  test('without an order nothing moves', () => {
    const rows = ['b', 'a'];
    for (const order of [null, undefined, []]) expect(sortByAisle(rows, order, same)).toBe(rows);
  });
  test('the given rows are left alone', () => {
    const rows = ['a', 'b'];
    sortByAisle(rows, ['b', 'a'], same);
    expect(rows).toEqual(['a', 'b']);
  });
});

describe('moveBy', () => {
  test('swaps with the neighbour', () => {
    expect(moveBy(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveBy(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
  });
  test('stops at both ends', () => {
    const rows = ['a', 'b'];
    expect(moveBy(rows, 0, -1)).toBe(rows);
    expect(moveBy(rows, 1, 1)).toBe(rows);
    expect(moveBy(rows, -1, 1)).toBe(rows);
  });
});
