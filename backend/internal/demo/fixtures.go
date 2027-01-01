package demo

// Deterministic sample data for DEMO_MODE, ported from
// src/api/demo/fixtures.ts. Nothing here touches the database.
//
// Shapes mirror the real handler responses; struct field order is the JSON
// key order of the TS object literals.

import (
	"fmt"
	"slices"
	"time"

	"github.com/schaerfl/stockd/backend/internal/product"
	"github.com/schaerfl/stockd/backend/internal/recipe"
)

// u is U(n) of fixtures.ts: n padded to 8 digits + a fixed UUID v4 tail.
func u(n int) string { return fmt.Sprintf("%08d-0000-4000-8000-000000000000", n) }

type category struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Emoji     string `json:"emoji"`
	SortOrder int    `json:"sort_order"`
}

type member struct {
	ID        string  `json:"id"`
	Username  string  `json:"username"`
	Role      string  `json:"role"`
	AvatarURL *string `json:"avatar_url"`
}

type store struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// storeRow is a store as GET /api/stores lists it.
type storeRow struct {
	store
	CategoryOrder []string `json:"category_order"`
}

type user struct {
	ID            string  `json:"id"`
	Username      string  `json:"username"`
	Email         string  `json:"email"`
	AvatarURL     *string `json:"avatar_url"`
	HouseholdID   string  `json:"household_id"`
	HouseholdRole string  `json:"household_role"`
	TOTPEnabled   bool    `json:"totp_enabled"`
}

type household struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	InviteCode  string   `json:"invite_code"`
	ListMode    string   `json:"list_mode"`
	ArchiveDays int      `json:"archive_days"`
	Currency    string   `json:"currency"`
	Role        string   `json:"role"`
	Members     []member `json:"members"`
}

type list struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Emoji        string   `json:"emoji"`
	Store        *string  `json:"store"`
	Stores       []store  `json:"stores"`
	TotalItems   int      `json:"total_items"`
	CheckedItems int      `json:"checked_items"`
	Members      []member `json:"members"`
}

type archivedList struct {
	list
	ArchivedAt string `json:"archived_at"`
}

type listItem struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Quantity  float64 `json:"quantity"`
	Unit      *string `json:"unit"`
	IsChecked bool    `json:"is_checked"`
	Note      *string `json:"note"`
	StoreID   *string `json:"store_id"`
	StoreName *string `json:"store_name"`
	Price     float64 `json:"price"`
	AddedBy   string  `json:"added_by"`
	CheckedBy *string `json:"checked_by"`
}

type categoryRef struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Emoji string `json:"emoji"`
}

type itemGroup struct {
	Category categoryRef `json:"category"`
	Items    []listItem  `json:"items"`
}

type stockRow struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Quantity       float64  `json:"quantity"`
	TargetQuantity *float64 `json:"target_quantity"`
	ExpiresOn      string   `json:"expires_on,omitempty"`
	Unit           string   `json:"unit"`
	CategoryID     string   `json:"category_id"`
	CategoryName   string   `json:"category_name"`
	CategoryEmoji  string   `json:"category_emoji"`
	UpdatedAt      string   `json:"updated_at"`
}

type historyRow struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	CategoryID    string `json:"category_id"`
	CategoryName  string `json:"category_name"`
	CategoryEmoji string `json:"category_emoji"`
	BoughtCount   int    `json:"bought_count"`
}

type searchListRef struct {
	ItemID    string  `json:"item_id"`
	ListID    string  `json:"list_id"`
	ListName  string  `json:"list_name"`
	ListEmoji string  `json:"list_emoji"`
	IsChecked bool    `json:"is_checked"`
	Quantity  float64 `json:"quantity"`
	Unit      *string `json:"unit"`
}

type searchItem struct {
	ID            string          `json:"id"`
	HistoryID     string          `json:"history_id"`
	Name          string          `json:"name"`
	Description   *string         `json:"description"`
	CategoryID    string          `json:"category_id"`
	CategoryName  string          `json:"category_name"`
	CategoryEmoji string          `json:"category_emoji"`
	Quantity      float64         `json:"quantity"`
	Unit          *string         `json:"unit"`
	StoreID       *string         `json:"store_id"`
	Price         float64         `json:"price"`
	Lists         []searchListRef `json:"lists"`
}

type templateItem struct {
	ID            string  `json:"id"`
	Name          string  `json:"name"`
	Quantity      float64 `json:"quantity"`
	Unit          *string `json:"unit"`
	CategoryID    string  `json:"category_id"`
	CategoryName  string  `json:"category_name"`
	CategoryEmoji string  `json:"category_emoji"`
}

type template struct {
	ID        string         `json:"id"`
	Name      string         `json:"name"`
	Emoji     string         `json:"emoji"`
	ItemCount int            `json:"item_count"`
	Items     []templateItem `json:"items"`
}

func strPtr(s string) *string { return &s }

var demoCategories = []category{
	{u(1), "Produce", "🥦", 1},
	{u(2), "Dairy & Eggs", "🧈", 2},
	{u(3), "Meat & Fish", "🍖", 3},
	{u(4), "Bakery", "🥐", 4},
	{u(5), "Beverages", "🧃", 6},
	{u(6), "Snacks", "🍪", 7},
	{u(7), "Personal Care", "🧴", 8},
	{u(8), "Cleaning", "🧹", 9},
}

// cat is cat(i): the i-th category, 1-based.
func cat(i int) category { return demoCategories[i-1] }

var demoMembers = []member{
	{ID: u(31), Username: "Demo", Role: "admin"},
	{ID: u(32), Username: "Marie", Role: "admin"},
	{ID: u(33), Username: "Jonas", Role: "member"},
	{ID: u(34), Username: "Anna", Role: "member"},
}

var demoStores = []store{
	{u(41), "Migros"},
	{u(42), "Coop"},
	{u(43), "Denner"},
	{u(44), "Müller"},
}

// newDemoStoreRows gives the first store its own order, so the demo shows it:
// bakery, produce, dairy, meat, then the rest.
func newDemoStoreRows() []storeRow {
	rows := make([]storeRow, len(demoStores))
	for i, s := range demoStores {
		rows[i].store = s
	}
	for _, i := range []int{4, 1, 2, 3, 5, 6, 7, 8} {
		rows[0].CategoryOrder = append(rows[0].CategoryOrder, cat(i).ID)
	}
	return rows
}

// demoRecipe is what importing any link answers. Pasta, Gruyère and Vollmilch
// are in the demo stock.
var demoRecipe = func() recipe.Recipe {
	servings := 4
	return recipe.Recipe{Title: "Älplermagronen", Servings: &servings, Ingredients: []string{
		"400 g Kartoffeln, festkochend", "300 g Pasta", "200 g Gruyère, gerieben", "2 dl Vollmilch", "2 dl Rahm",
		"2 Zwiebeln, in Ringen", "2 EL Butter", "3 Äpfel", "1 Prise Muskatnuss", "Salz und Pfeffer",
	}}
}()

// demoProduct is what every barcode answers. Vollmilch is in the demo stock.
var demoProduct = struct {
	Code   string `json:"code"`
	Source string `json:"source"`
	product.Product
}{"7612345678900", "openfoodfacts", product.Product{Name: "Bio Vollmilch", Generic: "Milch", Amount: "1 l"}}

var demoUser = user{
	ID:          u(31),
	Username:    "Demo",
	Email:       "demo@stockd.local",
	HouseholdID: u(70),
	// /auth/me returns household_role, not role — the Account badge reads this.
	HouseholdRole: "admin",
	TOTPEnabled:   false,
}

var demoHousehold = household{
	ID:          u(70),
	Name:        "Demo Haushalt",
	InviteCode:  "DEMO-1234",
	ListMode:    "rotating",
	ArchiveDays: 14,
	Currency:    "EUR",
	Role:        "owner",
	Members:     demoMembers,
}

// newDemoLists returns a fresh copy of the lists (reordered in memory).
// Counts must match the basket: every list opens onto the same one.
func newDemoLists() []list {
	return []list{
		{ID: u(51), Name: "Wocheneinkauf", Emoji: "🛒", Stores: []store{demoStores[0], demoStores[1]},
			TotalItems: 8, CheckedItems: 3, Members: demoMembers},
		{ID: u(52), Name: "Grillabend", Emoji: "🎉", Stores: []store{demoStores[2]},
			TotalItems: 12, CheckedItems: 3, Members: demoMembers[:2]},
		{ID: u(53), Name: "Drogerie", Emoji: "🧴", Stores: []store{demoStores[3]},
			TotalItems: 5, CheckedItems: 1, Members: demoMembers[:3]},
	}
}

var demoArchivedLists = []archivedList{
	{list{ID: u(54), Name: "Weihnachten", Emoji: "🎄", Stores: []store{},
		TotalItems: 18, CheckedItems: 18, Members: demoMembers[:2]}, "2026-07-20T10:00:00.000Z"},
}

// item builds a basket row; price is the UNIT price (the UI multiplies it
// by quantity), not a line total.
func item(id int, name string, quantity float64, unit string, isChecked bool, price float64, st *store) listItem {
	it := listItem{ID: u(id), Name: name, Quantity: quantity, Unit: strPtr(unit), IsChecked: isChecked,
		Price: price, AddedBy: "Demo"}
	if st != nil {
		it.StoreID, it.StoreName = strPtr(st.ID), strPtr(st.Name)
	}
	if isChecked {
		it.CheckedBy = strPtr("Marie")
	}
	return it
}

func ref(c category) categoryRef { return categoryRef{c.ID, c.Name, c.Emoji} }

// newDemoListItems returns a fresh copy of the one shared basket.
func newDemoListItems() []itemGroup {
	migros, coop := &demoStores[0], &demoStores[1]
	return []itemGroup{
		{ref(cat(1)), []listItem{
			item(101, "Tomaten", 1, "kg", true, 4.2, migros),
			item(102, "Spinat", 2, "Bund", true, 2.6, migros),
			item(103, "Avocado", 3, "Stk", false, 2.0, migros),
		}},
		{ref(cat(2)), []listItem{
			item(104, "Vollmilch", 2, "L", false, 1.55, migros),
			item(105, "Gruyère", 1, "Stk", false, 8.9, coop),
			item(106, "Eier", 10, "Stk", true, 0.54, migros),
		}},
		{ref(cat(4)), []listItem{
			item(107, "Ruchbrot", 1, "Stk", false, 3.6, coop),
			item(108, "Gipfeli", 6, "Stk", false, 0.8, coop),
		}},
	}
}

// target_quantity is the household's "full" level; null means none set.
var demoStock = func() []stockRow {
	type row struct {
		name     string
		quantity float64
		target   *float64
		unit     string
		cat      int
	}
	t := func(f float64) *float64 { return &f }
	rows := []row{
		{"Vollmilch", 4, t(6), "L", 2}, {"Gruyère", 180, t(400), "g", 2}, {"Eier", 10, t(12), "Stk", 2},
		{"Kaffeebohnen", 120, t(1000), "g", 5}, {"Reis", 0.4, t(3), "kg", 6}, {"Duschgel", 90, t(500), "ml", 7},
		{"Pasta", 2, t(4), "kg", 6}, {"WC-Papier", 8, t(12), "Rollen", 8}, {"Tomaten", 3, t(10), "Stk", 1},
		{"Butter", 1, t(4), "Stk", 2}, {"Schoggi", 2, nil, "Tafel", 6}, {"Spülmittel", 1, t(3), "Fl", 8},
	}
	out := make([]stockRow, len(rows))
	for i, r := range rows {
		c := cat(r.cat)
		out[i] = stockRow{ID: u(200 + i), Name: r.name, Quantity: r.quantity, TargetQuantity: r.target, Unit: r.unit, CategoryID: c.ID, CategoryName: c.Name, CategoryEmoji: c.Emoji, UpdatedAt: "2026-08-03T07:00:00.000Z"}
	}
	return out
}()

// demoStockDays is how many days from today some of the stock expires, so the
// demo always has something to use soon.
var demoStockDays = map[string]int{"Vollmilch": 2, "Gruyère": 6, "Tomaten": 1, "Eier": 12, "Butter": 40}

// demoStockToday is demoStock with its expiry dates, counted from now.
func demoStockToday(now time.Time) []stockRow {
	out := slices.Clone(demoStock)
	for i := range out {
		if days, ok := demoStockDays[out[i].Name]; ok {
			out[i].ExpiresOn = now.UTC().AddDate(0, 0, days).Format(time.DateOnly)
		}
	}
	return out
}

var demoHistory = func() []historyRow {
	type row struct {
		name string
		cat  int
	}
	rows := []row{
		{"Milch", 2}, {"Brot", 4}, {"Eier", 2}, {"Käse", 2}, {"Kaffee", 5},
		{"Äpfel", 1}, {"Bananen", 1}, {"Joghurt", 2}, {"Butter", 2}, {"Nudeln", 6},
	}
	out := make([]historyRow, len(rows))
	for i, r := range rows {
		c := cat(r.cat)
		out[i] = historyRow{u(300 + i), r.name, c.ID, c.Name, c.Emoji, 12 - i}
	}
	return out
}()

var demoSearchItems = func() []searchItem {
	type row struct {
		name string
		cat  int
	}
	rows := []row{
		{"Tomaten", 1}, {"Vollmilch", 2}, {"Gipfeli", 4}, {"Gruyère", 2}, {"Avocado", 1},
		{"Kaffeebohnen", 5}, {"Schoggi", 6}, {"Duschgel", 7}, {"Ruchbrot", 4}, {"Eier", 2},
		{"Spinat", 1}, {"Pasta", 6}, {"Reis", 6}, {"WC-Papier", 8}, {"Butter", 2}, {"Lachs", 3},
	}
	first := newDemoLists()[0] // the fixture order, not the in-memory one
	out := make([]searchItem, len(rows))
	for i, r := range rows {
		c := cat(r.cat)
		lists := []searchListRef{}
		if i%3 == 0 {
			lists = []searchListRef{{ItemID: u(400 + i), ListID: first.ID, ListName: first.Name,
				ListEmoji: first.Emoji, IsChecked: false, Quantity: 1}}
		}
		out[i] = searchItem{ID: u(400 + i), HistoryID: u(400 + i), Name: r.name,
			CategoryID: c.ID, CategoryName: c.Name, CategoryEmoji: c.Emoji, Quantity: 1, Price: 0, Lists: lists}
	}
	return out
}()

var demoTemplates = func() []template {
	type tItem struct {
		name string
		cat  int
	}
	type row struct {
		name  string
		emoji string
		count int
		items []tItem
	}
	rows := []row{
		{"Sonntagsbrunch", "🥐", 9, []tItem{{"Gipfeli", 4}, {"Eier", 2}, {"Butter", 2}, {"Orangensaft", 5}}},
		{"Pasta Abend", "🍝", 6, []tItem{{"Spaghetti", 6}, {"Passata", 6}, {"Parmesan", 2}}},
		{"Haushalt Refill", "🧼", 12, []tItem{{"WC-Papier", 8}, {"Spülmittel", 8}, {"Waschmittel", 8}}},
	}
	out := make([]template, len(rows))
	for t, r := range rows {
		items := make([]templateItem, len(r.items))
		for i, it := range r.items {
			c := cat(it.cat)
			items[i] = templateItem{u(500 + t*10 + i), it.name, 1, nil, c.ID, c.Name, c.Emoji}
		}
		out[t] = template{u(61 + t), r.name, r.emoji, r.count, items}
	}
	return out
}()
