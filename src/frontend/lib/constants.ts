// Shared frontend constants: the unit preset, the emoji palettes offered by
// the pickers, and the low-stock threshold used by Home, Stock and Search.

export const UNITS = ['pcs', 'g', 'kg', 'ml', 'L', 'pack', 'bottle', 'can', 'box'];

export const CATEGORY_EMOJIS = [
  '🥦', '🍎', '🍖', '🧈', '🥐', '🧊',
  '🧃', '🍪', '🧴', '🧹', '🛒', '💊',
  '🐾', '🍫', '🍺', '🥩', '🐟', '🥛',
  '🍳', '🌮', '🍣', '👶', '🧀', '🥫',
];

export const LIST_EMOJIS = [
  '🛒', '🥗', '🍕', '🧹', '🏠', '🎉',
  '🍎', '🥖', '🧀', '🥩', '🐟', '🥛',
  '🍫', '🍺', '🧃', '🍳', '🌮', '🍣',
  '💊', '🧴', '🐾', '👶', '🎂', '🎄',
];

/** Quantity at or below this counts as "running low" when no minimum is set. */
export const LOW_STOCK_THRESHOLD = 1;

/**
 * Running low: at or below the item's own minimum when one is set (the same
 * rule auto-replenish uses), otherwise at or below LOW_STOCK_THRESHOLD.
 */
export function isLowStock(s: { quantity: number; min_quantity?: number | null }): boolean {
  return s.quantity <= (s.min_quantity ?? LOW_STOCK_THRESHOLD);
}
