function normalize(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

export function fuzzyScore(query: string, target: string): number {
  const q = normalize(query);
  const t = normalize(target);
  if (q.length === 0) return 1.0;
  if (t.length === 0) return 0;
  if (q === t) return 1.0;
  if (t.startsWith(q)) return 0.9;
  if (t.split(/[\s-]+/).some((word) => word.startsWith(q))) return 0.8;
  if (t.includes(q)) return 0.7;
  // Subsequence: every query character appears in the target in order.
  let i = 0;
  for (const ch of t) {
    if (ch === q[i]) i += 1;
    if (i === q.length) break;
  }
  if (i === q.length) {
    return Math.min(0.6, 0.4 + 0.2 * (q.length / t.length));
  }
  return 0;
}

export function fuzzyFilter<T>(items: T[], query: string, keyFn: (item: T) => string): T[] {
  if (query.trim().length === 0) return items;
  const scored = items
    .map((item, index) => ({ item, index, score: fuzzyScore(query, keyFn(item)) }))
    .filter((entry) => entry.score > 0);
  // Sort a copy — never the caller's array. Array.prototype.sort is stable,
  // so equal scores keep their original relative order.
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.item);
}
