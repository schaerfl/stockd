// Parses OCR text from supermarket receipts into line items and a total.
// Pure functions with no DOM or OCR dependency, so the heuristics can be
// tested and tuned against real receipt dumps.
//
// Receipts are messy: OCR swaps characters, tax codes hang off the end of
// prices ("1,19 A"), quantities live on their own line ("2 x 1,29") and
// totals repeat under different keywords. The parser therefore works in two
// passes — find the money lines, then attach quantity lines — and errs on
// the side of dropping a line rather than inventing an item.

export type ReceiptItem = {
  name: string;
  quantity: number;
  unit: string | null;
  /** Line total for this item (quantity × unit price), in major units. */
  price: number;
};

export type ParsedReceipt = {
  items: ReceiptItem[];
  /** Money spent, taken from the receipt's total line when one was found. */
  total: number | null;
};

// 1,19 / 1.19 / 1 199,00 — comma or dot decimal, optional grouping.
const AMOUNT = '-?\\d{1,3}(?:[ .]\\d{3})*[.,]\\d{2}';
const AMOUNT_RE = new RegExp(`^(${AMOUNT})$`);

// Lines that carry a total but are not the receipt total.
const TOTAL_KEYWORDS = /\b(summe|total|gesamt|betrag|zu zahlen|amount due|es ist zu zahlen)\b/i;
const TOTAL_EXCLUDE = /\b(mwst|ust|vat|tax|bar\b|karte|card|visa|mastercard|maestro|girocard|ec\b|wechselgeld|rückgeld|rueckgeld|change|gegeben|cash|rabatt|coupon|discount|pfand\s*retour)/i;

// Lines that are never products, even if they contain a price.
const NOISE_LINE = /\b(mwst|ust|vat|steuer|tax\b|netto\b|brutto|datum|date\b|uhrzeit|zeit\b|time\b|kasse|bon\b|kassenbon|receipt|beleg|filiale|store\b|markt\b|straße|strasse|street|tel\b|www\.|http|bedankt|danke|thank|wiedersehen|bar\b|karte|card\b|visa|mastercard|maestro|girocard|pin\b|wechselgeld|rückgeld|change|kundenbeleg|zwischensumme|subtotal)\b/i;

// Weight/volume quantity lines: "0,524 kg x 2,99", "2 x 1,29", "3x 0,79".
const QTY_LINE = new RegExp(
  `^(\\d+(?:[.,]\\d+)?)\\s*(kg|g|l|ml|stk|stück|pkg|pack)?\\s*[x×]\\s*(${AMOUNT})`,
  'i',
);

/** Parse an OCR amount like "1.199,00", "1,19" or "1.19" into a number. */
export function parseAmount(raw: string): number {
  let s = raw.trim().replace(/\s/g, '');
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > lastDot) {
    // German style: dot groups thousands, comma is the decimal separator.
    s = s.replace(/\./g, '').replace(',', '.');
  } else {
    // English style: comma groups thousands.
    s = s.replace(/,/g, '');
  }
  return Number(s);
}

/** Tidy an OCR product name: drop leader dots, tax codes and article numbers. */
function cleanName(raw: string): string {
  return raw
    .replace(/\b\d{6,}\b/g, '') // EAN / article numbers
    .replace(/^[.\-–—*_ ]+|[.\-–—*_ ]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** True when a price-carrying line looks like a product row rather than noise. */
function looksLikeItem(line: string): boolean {
  if (NOISE_LINE.test(line)) return false;
  if (TOTAL_KEYWORDS.test(line)) return false;
  if (TOTAL_EXCLUDE.test(line)) return false;
  // A barcode or date line has no letters to speak of.
  if (!/[a-zäöüß]{3,}/i.test(line)) return false;
  return true;
}

/**
 * Extract line items and the total from raw OCR text.
 *
 * Handles the two common layouts:
 *  - single line:  "VOLLMILCH 3,5%   1,19 A"
 *  - two lines:    "VOLLMILCH 3,5%"   followed by "2 x 1,19   2,38"
 */
export function parseReceiptText(text: string): ParsedReceipt {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const items: ReceiptItem[] = [];
  let total: number | null = null;
  let pendingName: string | null = null;

  const trailingAmount = new RegExp(`(${AMOUNT})\\s*[ABEe€$]?\\s*$`);

  for (const line of lines) {
    // Receipt total.
    if (TOTAL_KEYWORDS.test(line) && !TOTAL_EXCLUDE.test(line)) {
      const m = line.match(trailingAmount);
      if (m) total = parseAmount(m[1]);
      pendingName = null;
      continue;
    }

    // Quantity line: attach to the product named on the previous line.
    const q = line.match(QTY_LINE);
    if (q && pendingName) {
      const quantity = parseAmount(q[1]);
      const unit = q[2] ? q[2].toLowerCase().replace('stück', 'stk') : null;
      const totalMatch = line.match(trailingAmount);
      const unitPrice = parseAmount(q[3]);
      const price = totalMatch && Math.abs(parseAmount(totalMatch[1]) - quantity * unitPrice) < 0.5
        ? parseAmount(totalMatch[1])
        : Math.round(quantity * unitPrice * 100) / 100;
      items.push({ name: pendingName, quantity, unit, price });
      pendingName = null;
      continue;
    }

    // Product row with a trailing price.
    const m = line.match(trailingAmount);
    if (m && looksLikeItem(line)) {
      const name = cleanName(line.slice(0, m.index));
      if (name.length >= 2) {
        items.push({ name, quantity: 1, unit: null, price: parseAmount(m[1]) });
        pendingName = null;
        continue;
      }
    }

    // Otherwise: maybe a bare product name whose quantity/price line follows.
    if (looksLikeItem(line) && !m) {
      const name = cleanName(line);
      pendingName = name.length >= 2 ? name : null;
    } else {
      pendingName = null;
    }
  }

  // No explicit total line: fall back to the sum of what we found.
  if (total === null && items.length > 0) {
    total = Math.round(items.reduce((s, i) => s + i.price, 0) * 100) / 100;
  }

  return { items, total };
}
