// Matches OCR receipt lines against shopping-list item names.
// Pure functions, no DB or OCR dependency, so the heuristics are unit-testable.
//
// The matcher is deliberately conservative: a wrong auto-tick is worse than a
// missed one. Only exact or prefix-level agreement on the normalized name
// scores high enough; a bare substring ("contains") never matches on its own,
// and any line two different items could claim is left unmatched.

export type MatchCandidate = { id: string; name: string };

export type ReceiptLineMatch<L extends { name: string } = { name: string }, T extends MatchCandidate = MatchCandidate> = {
  line: L;
  item: T;
  score: number;
};

export type MatchResult<L extends { name: string } = { name: string }, T extends MatchCandidate = MatchCandidate> = {
  matched: ReceiptLineMatch<L, T>[];
  /** Receipt line names no list item claimed (or claimed ambiguously). */
  unmatched: string[];
};

// Above this a line is ticked. exact/stem-equal and startsWith qualify,
// contains-only does not.
const MATCH_THRESHOLD = 75;

// Tokens that only describe a pack size or quantity, e.g. "1kg", "500 g",
// "3,5%", "6er" — OCR keeps them in the product name, the list item rarely
// has them, so they are stripped before comparing.
const QUANTITY_TOKEN = /^\d+(?:[.,]\d+)?\s*(kg|g|gr|l|ml|cl|stk|stueck|stück|pack|pkg|er|x|%)?$/i;
const UNIT_TOKEN = /^(kg|g|gr|l|ml|cl|stk|stueck|stück|pack|pkg)$/i;

/** Lowercase, harmonize umlauts both ways, drop punctuation and pack-size tokens. */
export function normalizeName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/ß/g, 'ss')
    // OCR and manual entry disagree on umlaut spelling ("Müller" vs "Mueller")
    // — collapse the digraph forms onto the same single vowel.
    .replace(/ae/g, 'a')
    .replace(/oe/g, 'o')
    .replace(/ue/g, 'u')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0 && !QUANTITY_TOKEN.test(t) && !UNIT_TOKEN.test(t))
    .join(' ')
    .trim();
}

/** Prefix-tolerant equality: "tomate" vs "tomaten", "apfel" vs "aepfel". */
function stemEqual(a: string, b: string): boolean {
  if (a === b) return true;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  return shorter.length >= 4 && longer.startsWith(shorter);
}

function pairScore(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 100;

  const aTokens = a.split(' ');
  const bTokens = b.split(' ');
  if (aTokens.length === bTokens.length && aTokens.every((t, i) => stemEqual(t, bTokens[i]))) {
    return 90;
  }

  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 5 && longer.startsWith(shorter)) return 75;
  if (shorter.length >= 5 && longer.includes(shorter)) return 60;
  return 0;
}

/** Best similarity between an OCR line and a list item name (0–100). */
export function scoreLine(line: string, itemName: string): number {
  return pairScore(normalizeName(line), normalizeName(itemName));
}

/**
 * Assign receipt lines to list items. Greedy by descending score; each item
 * can be claimed once. A line is dropped when it has no candidate above the
 * threshold or when two different items tie for it.
 */
export function matchReceiptLines<L extends { name: string }, T extends MatchCandidate>(
  lines: L[],
  items: T[],
): MatchResult<L, T> {
  const scored: { lineIdx: number; item: T; score: number }[] = [];
  lines.forEach((line, lineIdx) => {
    for (const item of items) {
      const score = scoreLine(line.name, item.name);
      if (score >= MATCH_THRESHOLD) scored.push({ lineIdx, item, score });
    }
  });
  scored.sort((a, b) => b.score - a.score);

  const matched: ReceiptLineMatch<L, T>[] = [];
  const claimedItems = new Set<string>();
  const claimedLines = new Set<number>();
  const ambiguousLines = new Set<number>();

  for (const { lineIdx, item, score } of scored) {
    if (claimedLines.has(lineIdx) || claimedItems.has(item.id) || ambiguousLines.has(lineIdx)) continue;
    // Ambiguity: another unclaimed item scores the same for this line.
    const tie = scored.some(
      (c) => c.lineIdx === lineIdx && c.item.id !== item.id && c.score === score && !claimedItems.has(c.item.id),
    );
    if (tie) {
      ambiguousLines.add(lineIdx);
      continue;
    }
    matched.push({ line: lines[lineIdx], item, score });
    claimedLines.add(lineIdx);
    claimedItems.add(item.id);
  }

  const unmatched = lines
    .map((l, i) => ({ name: l.name, i }))
    .filter(({ i }) => !claimedLines.has(i))
    .map(({ name }) => name);

  return { matched, unmatched };
}
