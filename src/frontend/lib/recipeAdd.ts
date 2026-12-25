import { stem } from './ingredientParse';

export type OnList = { id: string; quantity: number; unit?: string | null; note?: string | null };
export type Row = { name: string; quantity: number; unit: string; note: string; onList?: OnList };

/**
 * Puts the rows on the list one after the other, so they keep the recipe's
 * order. What is there already in the same unit grows instead, also when an
 * earlier row put it there: "2 EL Öl" and "1 TL Öl" are one entry.
 */
export async function addRows<T extends Row>(
  rows: T[],
  save: {
    add: (row: T) => Promise<{ id?: string }>;
    update: (id: string, change: { quantity: number; note?: string }) => Promise<unknown>;
  },
  done: (row: T) => void,
): Promise<void> {
  const now = new Map<string, OnList>();
  for (const r of rows) {
    const key = `${r.unit} ${stem(r.name)}`;
    const old = now.get(key) ?? (r.onList && (r.onList.unit || 'pcs') === r.unit ? r.onList : undefined);
    if (old) {
      const change = {
        quantity: Math.min(99999, old.quantity + r.quantity),
        // The amounts belong together: "2 EL, 1 TL".
        ...(r.note && { note: [old.note, r.note].filter(Boolean).join(', ').slice(0, 500) }),
      };
      await save.update(old.id, change);
      now.set(key, { ...old, ...change });
    } else {
      const { id } = await save.add(r);
      // The demo stores nothing and names no id.
      if (id) now.set(key, { id, quantity: r.quantity, unit: r.unit, note: r.note });
    }
    done(r);
  }
}
