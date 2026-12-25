import { describe, expect, test } from 'bun:test';
import { addRows, type Row } from './recipeAdd';

const row = (name: string, quantity: number, unit: string, note = '', onList?: Row['onList']): Row => ({ name, quantity, unit, note, onList });

async function run(rows: Row[], failAt = Infinity) {
  const calls: unknown[] = [];
  const done: string[] = [];
  const step = () => { if (calls.length >= failAt) throw new Error('offline'); };
  const save = {
    add: async (r: Row) => { step(); calls.push(['add', r.name, r.quantity, r.unit, r.note]); return { id: `new${calls.length}` }; },
    update: async (id: string, change: object) => { step(); calls.push(['update', id, change]); },
  };
  const error = await addRows(rows, save, (r) => done.push(r.note || r.name)).then(() => null, (e: Error) => e.message);
  return { calls, done, error };
}

describe('addRows', () => {
  test('an ingredient named twice keeps both amounts of what is on the list', async () => {
    const oil = { id: 'oil', quantity: 1, unit: 'pcs', note: null };
    const { calls } = await run([row('Öl', 1, 'pcs', '2 EL', oil), row('Öl', 1, 'pcs', '1 TL', oil)]);
    expect(calls).toEqual([
      ['update', 'oil', { quantity: 2, note: '2 EL' }],
      ['update', 'oil', { quantity: 3, note: '2 EL, 1 TL' }],
    ]);
  });

  test('named twice and not on the list, it becomes one entry', async () => {
    const { calls } = await run([row('Zwiebel', 1, 'pcs', 'gehackt'), row('Salz', 1, 'pcs'), row('Zwiebeln', 2, 'pcs')]);
    expect(calls).toEqual([
      ['add', 'Zwiebel', 1, 'pcs', 'gehackt'],
      ['add', 'Salz', 1, 'pcs', ''],
      ['update', 'new1', { quantity: 3 }],
    ]);
  });

  test('another unit stays an entry of its own', async () => {
    const { calls } = await run([row('Mehl', 200, 'g', '', { id: 'flour', quantity: 1, unit: 'kg' }), row('Mehl', 1, 'pcs', '2 EL')]);
    expect(calls).toEqual([['add', 'Mehl', 200, 'g', ''], ['add', 'Mehl', 1, 'pcs', '2 EL']]);
  });

  test('without an id in the answer, nothing is updated', async () => {
    const calls: string[] = [];
    await addRows([row('Ei', 1, 'pcs'), row('Ei', 2, 'pcs')], { add: async () => { calls.push('add'); return {}; }, update: async () => { calls.push('update'); } }, () => {});
    expect(calls).toEqual(['add', 'add']);
  });

  test('stops at an error and says what was done', async () => {
    const { done, error } = await run([row('Ei', 1, 'pcs'), row('Mehl', 1, 'kg'), row('Milch', 1, 'L')], 1);
    expect(done).toEqual(['Ei']);
    expect(error).toBe('offline');
  });
});
