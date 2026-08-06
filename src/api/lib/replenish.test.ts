import { describe, expect, test } from 'bun:test';
import { decideReplenish, type ReplenishState } from './replenish';

const lowStock: ReplenishState = {
  quantity: 0,
  minQuantity: 2,
  targetQuantity: null,
  autoReplenish: true,
  listId: 'list-1',
  alreadyOnList: false,
};

describe('decideReplenish — bails', () => {
  test('auto-replenish off reports disabled', () => {
    expect(decideReplenish({ ...lowStock, autoReplenish: false }))
      .toEqual({ add: false, reason: 'disabled' });
  });

  test('no minimum reports no-minimum', () => {
    expect(decideReplenish({ ...lowStock, minQuantity: null }))
      .toEqual({ add: false, reason: 'no-minimum' });
  });

  test('stock above minimum reports above-minimum', () => {
    expect(decideReplenish({ ...lowStock, quantity: 3, minQuantity: 2 }))
      .toEqual({ add: false, reason: 'above-minimum' });
  });

  test('no nominated list reports no-list', () => {
    expect(decideReplenish({ ...lowStock, listId: null }))
      .toEqual({ add: false, reason: 'no-list' });
  });

  test('unchecked entry already on the list reports already-listed', () => {
    expect(decideReplenish({ ...lowStock, alreadyOnList: true }))
      .toEqual({ add: false, reason: 'already-listed' });
  });
});

describe('decideReplenish — ordering', () => {
  test('disabled wins over above-minimum', () => {
    expect(decideReplenish({ ...lowStock, autoReplenish: false, quantity: 10, minQuantity: 2 }))
      .toEqual({ add: false, reason: 'disabled' });
  });
});

describe('decideReplenish — add', () => {
  test('quantity exactly at the minimum still adds', () => {
    const d = decideReplenish({ ...lowStock, quantity: 2, minQuantity: 2 });
    expect(d.add).toBe(true);
  });

  test('tops up to the target when one is set', () => {
    expect(decideReplenish({ ...lowStock, quantity: 1, minQuantity: 2, targetQuantity: 6 }))
      .toEqual({ add: true, quantity: 5, listId: 'list-1' });
  });

  test('tops up to the minimum when no target is set', () => {
    expect(decideReplenish({ ...lowStock, quantity: 1, minQuantity: 4 }))
      .toEqual({ add: true, quantity: 3, listId: 'list-1' });
  });

  test('never adds less than 1', () => {
    // quantity 1.5, min 2 → gap 0.5, floored up to one item.
    const d = decideReplenish({ ...lowStock, quantity: 1.5, minQuantity: 2 });
    expect(d).toEqual({ add: true, quantity: 1, listId: 'list-1' });
  });

  test('rounds a fractional gap up', () => {
    // 0.5 on hand, target 3 → gap 2.5 rounds to 3.
    expect(decideReplenish({ ...lowStock, quantity: 0.5, minQuantity: 2, targetQuantity: 3 }))
      .toEqual({ add: true, quantity: 3, listId: 'list-1' });
  });
});
