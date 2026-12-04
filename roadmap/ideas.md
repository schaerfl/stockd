# Stockd — Feature Ideas (Research-Backed)

Backlog of feature proposals, grounded in a sweep of the actual competitive
landscape (Bring!, AnyList, Pantry Check, KitchenPal, Plan to Eat, Paprika,
Ollie, Listonic, Flavorish, Cozi) and trending 2026 patterns. Each item cites
where it's been validated in the market and gives a rough effort estimate.

**Stockd's current baseline:** shared household lists, categories (default +
custom), stores per list, items with prices/descriptions, history (Quick
Add), templates, stock tracking, receipts, family/members, avatars, 2FA,
WebSocket real-time, offline queue, dark mode, PWA install, en/de i18n.

---

## 1. Competitive snapshot

Where Stockd already stands relative to the field:

| Capability | Stockd | Bring! | AnyList | Pantry Check |
| --- | --- | --- | --- | --- |
| Shared real-time lists | ✅ | ✅ | ✅ | ✅ |
| Categories (custom) | ✅ | ✅ | ✅ | ✅ |
| Stock / pantry tracking | ✅ basic | ❌ | ❌ | ✅ deep |
| Multi-store per list | ✅ | partial | ✅ premium | ❌ |
| Templates / reusable lists | ✅ | partial | ✅ | ❌ |
| Receipt entry | ✅ manual | ❌ | ❌ | ❌ |
| 2FA | ✅ | ❌ | ❌ | ❌ |
| **Recipe import (URL)** | ❌ | ✅ | ✅ | ❌ |
| **Meal planning calendar** | ❌ | partial | ✅ | partial |
| **Barcode scanning** | ❌ | ❌ | ❌ | ✅ |
| **Item photos** | ❌ | ❌ | ✅ | ✅ |
| **Voice (Siri/Alexa)** | ❌ | ✅ | ✅ | ❌ |
| **Apple Watch** | ❌ | ✅ | ✅ | ❌ |
| **Push notifications** | ❌ | ✅ | ✅ | ✅ |
| **Expiration tracking** | ❌ | ❌ | ❌ | ✅ |
| **Location reminders** | ❌ | ❌ | ✅ premium | ❌ |
| **Loyalty cards** | ❌ | ✅ | ❌ | ❌ |

Stockd's clear differentiators: stock + lists + templates + 2FA in one app.
Clear gaps: barcode scanning, recipes, meal planning, voice, watch, push.

[Bring! features](https://www.getbring.com/en/home) ·
[AnyList features](https://www.anylist.com/features) ·
[Pantry inventory app comparison](https://portionsmaster.com/blog/best-pantry-inventory-app-and-fridge-management-tool/)

---

## 2. Closing the table-stakes gap

Things every serious competitor has that Stockd doesn't.

### Barcode scanner — *highest leverage*
Pantry Check, KitchenPal and My Pantry Tracker all lead with barcode scanning
backed by the OpenFoodFacts / UPC databases (5M+ products). It's the single
biggest UX win for stock tracking — turns "what is this thing called" into
a one-second tap. Use the browser's native `BarcodeDetector` API where
available with a `quagga2` fallback; hit OpenFoodFacts for product metadata.
**Effort: medium.**
[KitchenPal features](https://kitchenpalapp.com/en/) ·
[Pantry Check](https://pantrycheck.com/)

### Recipe URL import → list
Bring!, AnyList, Plan to Eat, Paprika and Prepear all let you paste a recipe
URL, parse ingredients, and one-click add to a list. AnyList's free tier caps
this at 5 imports; Complete is unlimited. This is the #1 feature reviewers
mention when comparing Bring vs AnyList vs Stockd-likes. Use a small LLM
(Claude Haiku) to handle non-schema.org sites. **Effort: medium.**
[AnyList recipe import](https://www.anylist.com/features) ·
[Plan to Eat](https://www.plantoeat.com/)

### Push notifications
Bring! sends real-time alerts when items are added/checked. iOS 16.4+
supports Web Push for installed PWAs — VAPID keys + service-worker push
handler + per-user opt-in. Pairs naturally with our existing WebSocket
layer. **Effort: medium.**

### Voice add via Siri Shortcut
Both Bring! and AnyList integrate with Siri and Alexa. Easiest win on iOS
is shipping a public Siri Shortcut definition that posts to a Stockd URL
scheme (no native app required). **Effort: small.**

### Apple Watch glance
Bring!, AnyList, Cozi all ship Watch apps. Real value is hands-free ticking
while pushing a cart. Without a Capacitor wrapper this is impossible —
treat as a "later" investment.
**Effort: large** (requires native shell).

### Item photos
AnyList and Pantry Check both highlight this for "reduce store confusion."
Reuse our existing avatar upload pipeline, plus thumbnail generation.
**Effort: small.**

### Expiration tracking
The defining feature of pantry-side apps (Pantry Check, KitchenPal,
FoodShiner). Add `expires_at` per stock row, push notifications X days
before, plus a "What's expiring" view. KitchenPal even auto-detects produce
expiry from category. **Effort: small.**

### Smart autocomplete with category prefill
Bring!'s "smart search" autocompletes as you type, with personalized
suggestions. We already have history; surface it inline as you type in the
add-item field, with category prefilled. **Effort: small.**

### Custom aisle order per store
AnyList, Listonic, Flavorish, "Grocery" all let you reorder categories *per
store* to match the physical layout. We have stores; add a sort_order
override in `list_stores` (or a new `category_order` table). Saves real
walking time. **Effort: small.**
[Aisle-ordered lists comparison](https://www.flavorish.ai/blog/best-grocery-list-app-flavorish-organizes-by-aisle-and-recipe)

---

## 3. Smart / AI features (where Stockd could leapfrog)

The 2026 trend per the research sweep: AI vision and LLM features are the
new differentiators. Pantry Rescue (launching 2026) is built entirely
around receipt → personalized recipes. AI-vision OCR now hits 90-95%
extraction accuracy vs 60-70% for traditional OCR. Stockd already records
prices manually — closing the loop with AI would be transformative.

### Receipt OCR with auto-tick + price update
Snap a receipt photo, parse line-items (Tabscanner / Veryfi / a Claude
Sonnet vision call), match against active list items, auto-tick what's
bought, and write prices into the existing price history. This is the
highest-wow demo and pairs perfectly with our existing receipt + price
infrastructure. **Effort: medium.**
[AI receipt scanning state of the art](https://receiptsync.net/blog/ai-powered-receipt-scanning-complete-guide) ·
[Pantry Rescue: receipt → recipes](https://pantryrescue.com/)

### "What can I cook?" from current stock
KitchenPal and Portions Master both surface recipe suggestions based on
expiring stock. Send the stock list + diet prefs to Claude Haiku, get 3
recipe ideas back. **Effort: small, high delight.**

### Smart category suggestion
When a user adds a new item, suggest the category based on the name. One
LLM call cached per item (or use a small embedding model). Removes manual
tagging tedium. **Effort: small.**

### Auto-replenish from stock thresholds
Set "minimum on hand" per stock item; when consumption brings it below
threshold, auto-add to next active list. Closes the loop between Stockd's
two halves (stock + lists). Bring/AnyList don't do this because they don't
have stock — pure differentiator. **Effort: small.**

### Recipe → shopping list (LLM)
Same plumbing as URL import but accepts pasted free text ("I need to make
lasagna for 6"). The LLM extracts ingredients, maps to existing items, adds
quantities. **Effort: small once URL import lands.**

### Cheapest-store routing
Given an active list, recommend which combination of stores to visit to
minimize total cost using historical prices. This requires our existing
price data (already collected) plus a small optimizer. **Effort: medium.**

### Price-history insights
"Milk at Edeka is 12% above its 30-day average" with a sparkline. Pure UI
on top of data we already have. **Effort: small.**

### Eco / waste analytics
Track items thrown out vs. consumed; surface monthly waste stats. The
research hints this is a wedge for younger demographics (eco-conscious
shoppers). **Effort: small.**

---

## 4. Collaboration deep-dives

Stockd already does basic shared lists. The next level competitors are
hitting:

### Live shopping presence
"Anna is shopping" badge appears next to the list when she enters
shopping-mode; her ticks animate in real-time on others' screens. Half
already supported by our WebSocket. **Effort: small.**

### Per-item assignments
"Alex brings the wine." Avatar chip on the item; only that user is reminded
when near the relevant store (combine with location reminders). Bring!
doesn't have this; AnyList doesn't have this. Genuine gap. **Effort: medium.**

### Threaded comments / notes on items
"Get the 1L not the 500ml." AnyList has notes but not threaded comments.
**Effort: small.**

### Reactions on items
Emoji reactions ("👍 got it", "❓ which one?"). Cheap, fun, unique.
**Effort: trivial.**

### Activity feed
"Anna added 3 items · 5 min ago." Useful in a busy household. Bring!
inserts these as transient toasts; we can do a persistent feed view.
**Effort: small.**

### Templates marketplace within a household
Share templates between households via invite codes ("Camping weekend
basics"). Bring! has community lists; ours could be invite-gated.
**Effort: small.**

---

## 5. Stock & home inventory expansion

Pantry-side apps point at obvious depth Stockd is missing.

### Storage locations (fridge / freezer / pantry / cellar)
KitchenPal and Pantry Check both filter by location. Trivial schema add.
**Effort: small.**

### Quantity history & consumption-rate analytics
How fast does the household go through milk? Useful for tuning
auto-replenish thresholds; also a sticky "insights" surface.
**Effort: small.**

### Multi-pantry
Separate stocks for primary home, vacation home, office. AnyList Complete
allows multi-list folder organization; we'd extend stock the same way.
**Effort: medium.**

### Donation / waste log
Record what was thrown out vs donated. Pairs with eco analytics above.
**Effort: small.**

---

## 6. Meal planning (the AnyList moat)

AnyList v6.0 (Dec 2025) is largely about meal planning: Queue / Ideas /
Templates / Pinned Entries / calendar search / Google Calendar sync. Plan
to Eat, Paprika and Ollie are entirely meal-planner-first. This is a
real wedge that requires recipes to exist first.

### Recipe library
Stored recipes (manual + URL import); link ingredients to items.
**Effort: medium.**

### Weekly meal calendar
Drag recipes onto days; auto-generate a shopping list deducting current
stock. The flagship integration of recipes + stock + lists. **Effort: large.**

### Diet & allergen tags
Items + recipes tagged; warn at add-time if a member is allergic. AnyList
has this; we don't. **Effort: small.**

### Portion scaling
Paprika and Mealime both scale recipe ingredients. AnyList does it for
recipes; we'd extend to the auto-list. **Effort: small.**

[AnyList Dec 2025 release notes](https://help.anylist.com/articles/release-notes-anylist-dec-2025/)

---

## 7. Money & analytics

Stockd already records prices. Surfacing them is low-hanging fruit.

### Spending dashboard
Monthly trends, top categories, store split. Use `recharts`. **Effort: small.**

### Budget per list / per month
Set a target, live spend. **Effort: small.**

### Bill splitting
Track who paid what across the household; settle up. Requires receipt OCR
to be powerful. **Effort: medium.**

### Loyalty card storage
Bring! has this. Store barcodes for Edeka/Kaufland/etc.; render at
checkout. Pairs with barcode infra. **Effort: small.**

### Weekly ad / brochure integration
Bring! shows "Digital Brochures" from Lidl/Aldi/Rewe. In Germany this is
table-stakes. Could integrate with [marktguru](https://www.marktguru.de/)
or [kaufda.de](https://www.kaufda.de/) APIs (if available) or scrape PDFs.
**Effort: medium.**

[Bring! collaborative & brochures](https://www.getbring.com/en/features/collaborative)

---

## 8. Quality-of-life (small but impactful)

User-complaint patterns from app reviews and Reddit threads suggest these
are common pain points:

- **Drag-and-drop reorder** of items and lists (`@dnd-kit`). Effort: small.
- **Bulk select / multi-action** via long-press. Effort: small.
- **Undo for delete** (toast pattern). Effort: small.
- **Sort modes per list** — manual / alphabetical / category / aisle.
  Effort: small.
- **Better fuzzy search** across lists, items, history, templates from one
  bar. Effort: small.
- **Public read-only share link** for grandma without an account. Effort: small.
- **QR-code for invite codes** — render the existing 8-char code as QR.
  Effort: trivial.
- **Account linking with Apple / Google** (OIDC). Effort: medium.
- **Multiple households per user** — switch between Home / Vacation /
  Office. Effort: medium.
- **Export** to PDF / CSV / Apple Reminders / Google Keep. Effort: small.
- **Import** from AnyList / Bring! / OurGroceries CSV — big migration
  unblock for users coming from competitors. Effort: small.
- **iOS home-screen widget** showing top items on the active list — needs
  Capacitor wrapper. Effort: large but high visibility.

---

## 9. Platform & infrastructure

Behind-the-scenes work that unlocks the above.

### Capacitor wrapper
Single biggest leverage move: real iOS/Android apps unlock proper barcode
scanning, native widgets, real Siri integration, App Store presence,
push notifications without iOS PWA quirks, Apple Watch. **Effort: medium.**

### Proper background sync via Service Worker
Current offline queue is in-app state — changes don't reconcile until next
app open. Real background sync (`sync` event in SW) would resolve this.
**Effort: medium.**

### Snapshot / visual regression tests
Would have caught the iOS PWA tab-bar saga. Playwright + visual diffs.
**Effort: small.**

### Observability
Sentry + structured logs before piling on more complex features.
**Effort: small.**

---

## 10. Recommended sequencing

Greedy by impact-per-effort, given research:

1. **Smart category suggestion + recipe URL import** (LLM, 2 small
   features, immediately differentiates against everyone).
2. **Barcode scanner** (single biggest UX upgrade for stock; competitors
   have validated it as the #1 pantry-app feature).
3. **Push notifications + live shopping presence** (turns shared lists
   from a static doc into a live one — Bring!'s core value prop).
4. **Auto-replenish + expiration tracking** (closes the stock ↔ list loop;
   leverages Stockd's existing differentiator vs Bring!/AnyList).
5. **Receipt OCR with auto-tick + price update** (highest wow-factor;
   pairs with price history we already collect; aligned with 2026 AI
   trend per the sweep).
6. **Custom aisle order per store + item photos** (small, table-stakes).
7. **Recipe library + meal planning calendar** (big lift, but the
   AnyList-style moat once recipes exist).

After that, quality-of-life polish, money/analytics, and Capacitor.

---

## Sources

- [Bring! homepage](https://www.getbring.com/en/home)
- [Bring! collaborative features](https://www.getbring.com/en/features/collaborative)
- [Bring! analysis (Appmus 2026)](https://appmus.com/software/bring-shopping-list)
- [AnyList features comparison](https://www.anylist.com/features)
- [AnyList Complete details](https://www.anylist.com/complete)
- [AnyList Dec 2025 release notes (v6.0 meal planning)](https://help.anylist.com/articles/release-notes-anylist-dec-2025/)
- [Pantry Check](https://pantrycheck.com/)
- [KitchenPal](https://kitchenpalapp.com/en/)
- [My Pantry Tracker](https://mypantrytracker.com/)
- [FoodShiner](https://apps.apple.com/us/app/foodshiner-pantry-companion/id1507786821)
- [Best pantry inventory apps comparison (Portions Master)](https://portionsmaster.com/blog/best-pantry-inventory-app-and-fridge-management-tool/)
- [Plan to Eat](https://www.plantoeat.com/)
- [Best meal-planning apps 2026 (Ollie)](https://ollie.ai/2025/10/29/best-meal-planning-apps-2025/)
- [Flavorish: aisle-organized lists](https://www.flavorish.ai/blog/best-grocery-list-app-flavorish-organizes-by-aisle-and-recipe)
- [7 Best grocery app features (Listonic)](https://listonic.com/best-grocery-app-features)
- [NerdWallet: Best grocery list apps 2026](https://www.nerdwallet.com/finance/learn/best-grocery-list-apps)
- [AI receipt scanning complete guide (ReceiptSync)](https://receiptsync.net/blog/ai-powered-receipt-scanning-complete-guide)
- [Pantry Rescue (2026 receipt → recipes)](https://pantryrescue.com/)
- [How AI-powered receipt scanning works (YouGov)](https://yougov.com/en-gb/articles/54588-how-ai-powered-receipt-scanning-is-enhancing-shopper-insights)
- [WhatToEat+ (Medium): AI receipt → recipes](https://medium.com/@caitlinheggerud/whattoeat-using-ai-to-turn-grocery-receipts-into-recipes-0d259deeb9d0)
