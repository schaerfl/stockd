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

/** Quantity at or below this counts as "running low" everywhere. */
export const LOW_STOCK_THRESHOLD = 1;
