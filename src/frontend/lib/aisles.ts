// The order in which a shopper passes the categories in a store. Categories the
// order does not name, such as new ones, come after the others and keep their
// usual order.
export function sortByAisle<T>(rows: T[], order: string[] | null | undefined, idOf: (row: T) => string): T[] {
  if (!order?.length) return rows;
  const place = new Map(order.map((id, i) => [id, i]));
  const at = (row: T) => place.get(idOf(row)) ?? order.length;
  return [...rows].sort((a, b) => at(a) - at(b));
}

/** The row at `index` moved up (-1) or down (1). The same array when it is already at the end. */
export function moveBy<T>(rows: T[], index: number, step: -1 | 1): T[] {
  const to = index + step;
  if (index < 0 || to < 0 || to >= rows.length) return rows;
  const next = [...rows];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}
