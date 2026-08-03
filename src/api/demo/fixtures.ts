// Deterministic sample data for DEMO_MODE. Nothing here touches the database —
// the whole point is that a demo instance runs with no MySQL at all.
//
// Shapes mirror the real handler responses; if an API response changes, the
// matching fixture here has to change with it.

const U = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;

export const demoCategories = [
  { id: U(1), name: 'Produce', emoji: '🥦', sort_order: 1 },
  { id: U(2), name: 'Dairy & Eggs', emoji: '🧈', sort_order: 2 },
  { id: U(3), name: 'Meat & Fish', emoji: '🍖', sort_order: 3 },
  { id: U(4), name: 'Bakery', emoji: '🥐', sort_order: 4 },
  { id: U(5), name: 'Beverages', emoji: '🧃', sort_order: 6 },
  { id: U(6), name: 'Snacks', emoji: '🍪', sort_order: 7 },
  { id: U(7), name: 'Personal Care', emoji: '🧴', sort_order: 8 },
  { id: U(8), name: 'Cleaning', emoji: '🧹', sort_order: 9 },
];
const cat = (i: number) => demoCategories[i - 1];

export const demoMembers = [
  { id: U(31), username: 'Demo', role: 'owner', avatar_url: null },
  { id: U(32), username: 'Marie', role: 'admin', avatar_url: null },
  { id: U(33), username: 'Jonas', role: 'member', avatar_url: null },
  { id: U(34), username: 'Anna', role: 'member', avatar_url: null },
];

export const demoStores = [
  { id: U(41), name: 'Migros' },
  { id: U(42), name: 'Coop' },
  { id: U(43), name: 'Denner' },
  { id: U(44), name: 'Müller' },
];

export const demoUser = {
  id: U(31),
  username: 'Demo',
  email: 'demo@stockd.local',
  avatar_url: null,
  household_id: U(70),
  // /auth/me returns household_role, not role — the Account badge reads this.
  household_role: 'admin',
  totp_enabled: false,
};

export const demoHousehold = {
  id: U(70),
  name: 'Demo Haushalt',
  invite_code: 'DEMO-1234',
  list_mode: 'rotating',
  archive_days: 14,
  currency: 'EUR',
  role: 'owner',
  members: demoMembers,
};

export const demoLists = [
  {
    // Counts must match demoListItems — every list opens onto the same basket,
    // so a mismatch shows up the moment you tap through from the overview.
    id: U(51), name: 'Wocheneinkauf', emoji: '🛒', store: null,
    stores: [demoStores[0], demoStores[1]],
    total_items: 8, checked_items: 3, members: demoMembers,
  },
  {
    id: U(52), name: 'Grillabend', emoji: '🎉', store: null,
    stores: [demoStores[2]],
    total_items: 12, checked_items: 3, members: demoMembers.slice(0, 2),
  },
  {
    id: U(53), name: 'Drogerie', emoji: '🧴', store: null,
    stores: [demoStores[3]],
    total_items: 5, checked_items: 1, members: demoMembers.slice(0, 3),
  },
];

export const demoArchivedLists = [
  {
    id: U(54), name: 'Weihnachten', emoji: '🎄', store: null, stores: [],
    total_items: 18, checked_items: 18, members: demoMembers.slice(0, 2),
    archived_at: '2026-07-20T10:00:00.000Z',
  },
];

// `price` is the UNIT price — the UI multiplies it by quantity for the list
// total, so these must not be line totals.
function item(
  id: number, name: string, quantity: number, unit: string | null,
  is_checked: boolean, price: number, store: { id: string; name: string } | null,
) {
  return {
    id: U(id), name, quantity, unit, is_checked, note: null,
    store_id: store?.id ?? null, store_name: store?.name ?? null,
    price, added_by: 'Demo', checked_by: is_checked ? 'Marie' : null,
  };
}

export const demoListItems = [
  {
    category: { id: cat(1).id, name: cat(1).name, emoji: cat(1).emoji },
    items: [
      item(101, 'Tomaten', 1, 'kg', true, 4.2, demoStores[0]),
      item(102, 'Spinat', 2, 'Bund', true, 2.6, demoStores[0]),
      item(103, 'Avocado', 3, 'Stk', false, 2.0, demoStores[0]),
    ],
  },
  {
    category: { id: cat(2).id, name: cat(2).name, emoji: cat(2).emoji },
    items: [
      item(104, 'Vollmilch', 2, 'L', false, 1.55, demoStores[0]),
      item(105, 'Gruyère', 1, 'Stk', false, 8.9, demoStores[1]),
      item(106, 'Eier', 10, 'Stk', true, 0.54, demoStores[0]),
    ],
  },
  {
    category: { id: cat(4).id, name: cat(4).name, emoji: cat(4).emoji },
    items: [
      item(107, 'Ruchbrot', 1, 'Stk', false, 3.6, demoStores[1]),
      item(108, 'Gipfeli', 6, 'Stk', false, 0.8, demoStores[1]),
    ],
  },
];

// [name, quantity, target_quantity, unit, category] — target is the household's
// "full" level and drives the fill bar. null means no target has been set.
export const demoStock = ([
  ['Vollmilch', 4, 6, 'L', 2], ['Gruyère', 180, 400, 'g', 2], ['Eier', 10, 12, 'Stk', 2],
  ['Kaffeebohnen', 120, 1000, 'g', 5], ['Reis', 0.4, 3, 'kg', 6], ['Duschgel', 90, 500, 'ml', 7],
  ['Pasta', 2, 4, 'kg', 6], ['WC-Papier', 8, 12, 'Rollen', 8], ['Tomaten', 3, 10, 'Stk', 1],
  ['Butter', 1, 4, 'Stk', 2], ['Schoggi', 2, null, 'Tafel', 6], ['Spülmittel', 1, 3, 'Fl', 8],
] as [string, number, number | null, string, number][]).map(([name, quantity, target, unit, c], i) => ({
  id: U(200 + i), name, quantity, target_quantity: target, unit,
  category_id: cat(c).id, category_name: cat(c).name, category_emoji: cat(c).emoji,
  updated_at: '2026-08-03T07:00:00.000Z',
}));

export const demoHistory = ([
  ['Milch', 2], ['Brot', 4], ['Eier', 2], ['Käse', 2], ['Kaffee', 5],
  ['Äpfel', 1], ['Bananen', 1], ['Joghurt', 2], ['Butter', 2], ['Nudeln', 6],
] as [string, number][]).map(([name, c], i) => ({
  id: U(300 + i), name,
  category_id: cat(c).id, category_name: cat(c).name, category_emoji: cat(c).emoji,
  bought_count: 12 - i,
}));

export const demoSearchItems = ([
  ['Tomaten', 1], ['Vollmilch', 2], ['Gipfeli', 4], ['Gruyère', 2], ['Avocado', 1],
  ['Kaffeebohnen', 5], ['Schoggi', 6], ['Duschgel', 7], ['Ruchbrot', 4], ['Eier', 2],
  ['Spinat', 1], ['Pasta', 6], ['Reis', 6], ['WC-Papier', 8], ['Butter', 2], ['Lachs', 3],
] as [string, number][]).map(([name, c], i) => ({
  id: U(400 + i), history_id: U(400 + i), name, description: null,
  category_id: cat(c).id, category_name: cat(c).name, category_emoji: cat(c).emoji,
  quantity: 1, unit: null, store_id: null, price: 0,
  lists: i % 3 === 0
    ? [{
        item_id: U(400 + i), list_id: demoLists[0].id, list_name: demoLists[0].name,
        list_emoji: demoLists[0].emoji, is_checked: false, quantity: 1, unit: null,
      }]
    : [],
}));

export const demoTemplates = ([
  ['Sonntagsbrunch', '🥐', 9, [['Gipfeli', 4], ['Eier', 2], ['Butter', 2], ['Orangensaft', 5]]],
  ['Pasta Abend', '🍝', 6, [['Spaghetti', 6], ['Passata', 6], ['Parmesan', 2]]],
  ['Haushalt Refill', '🧼', 12, [['WC-Papier', 8], ['Spülmittel', 8], ['Waschmittel', 8]]],
] as [string, string, number, [string, number][]][]).map(([name, emoji, count, items], t) => ({
  id: U(61 + t), name, emoji, item_count: count,
  items: items.map(([iname, c], i) => ({
    id: U(500 + t * 10 + i), name: iname, quantity: 1, unit: null,
    category_id: cat(c).id, category_name: cat(c).name, category_emoji: cat(c).emoji,
  })),
}));
