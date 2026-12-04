# Roadmap

What could come next. Nothing here is promised or scheduled; effort is a rough
guess (trivial · small · medium · large). The research behind most items, with
competitor references, is in [ideas.md](ideas.md).

Ideas and pull requests are welcome: open an issue first for anything medium or
larger.

## Next up

These close the biggest gaps to other shopping-list apps.

| Idea | Effort |
|---|---|
| Recipe URL import: paste a recipe link, ingredients land on a list | medium |
| Barcode scanner with product data from Open Food Facts | medium |
| Push notifications (Web Push for the installed app) | medium |
| Expiry dates on stock and a "what's expiring" view | small |
| Custom aisle order per store | small |
| Item photos | small |

## Lists and shopping

- Bulk select and multi-actions on long-press (small)
- Sort modes per list: manual, alphabetical, category, aisle (small)
- Fuzzy search everywhere, not just when adding an item (small)
- Public read-only share link for a list (small)
- QR code for household invites (trivial)
- Export to PDF / CSV, import from other apps' CSV exports (small)
- Reorderable templates (small)

## Together

- "Alex is shopping" presence and live tick animation (small)
- Assign items to people (medium)
- Notes and emoji reactions on items, activity feed (small)
- Share templates between households (small)
- Several households per user, with a switcher (medium)
- Sign in with Apple / Google (medium)

## Stock

- Storage locations: fridge, freezer, pantry (small)
- Consumption history and rate (small)
- Several pantries, e.g. home and holiday flat (medium)
- Waste and donation log (small)

## Cooking and money

- Recipe library and weekly meal plan that builds the list from what is missing (large)
- Diet and allergen tags, portion scaling (small)
- Spending dashboard, budgets per list or month (small)
- Price history ("12 % above the 30-day average") and cheapest-store hints (small–medium)
- Split bills between household members (medium)

## Smart helpers

- Suggest a category from the item name (small)
- "What can I cook?" from current stock (small)
- Recipe text to shopping list (small, after URL import)

## Platform

- Native wrapper (Capacitor) for widgets, native scanning and app stores (medium)
- Background sync of the offline queue via the service worker (medium)
- Visual regression tests with Playwright (small)
- Error reporting and structured logs (small)
