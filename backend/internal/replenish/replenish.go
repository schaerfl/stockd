// Package replenish ports the auto-replenish rule: the pure decision of
// src/api/lib/replenish.ts (Decide) and replenishIfLow from
// src/api/routes/stock.ts (ReplenishIfLow), which applies it to the database.

package replenish

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"math"

	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/db"
	"github.com/schaerfl/stockd/backend/internal/fuzzy"
)

// Reasons a Decision does not add an item (ReplenishDecision.reason).
const (
	ReasonDisabled      = "disabled"
	ReasonNoMinimum     = "no-minimum"
	ReasonAboveMinimum  = "above-minimum"
	ReasonNoList        = "no-list"
	ReasonAlreadyListed = "already-listed"
)

// State is ReplenishState.
type State struct {
	Quantity       float64
	MinQuantity    *float64 // nil = no minimum
	TargetQuantity *float64 // nil = no target
	AutoReplenish  bool
	// ListID is the household's nominated list, nil when none is set or it is gone.
	ListID *string
	// AlreadyOnList is true when an unchecked item of this name already sits on that list.
	AlreadyOnList bool
}

// Decision is ReplenishDecision: Add=false with a Reason, or Add=true with
// the Quantity to put on ListID.
type Decision struct {
	Add      bool
	Reason   string
	Quantity float64
	ListID   string
}

// Decide is decideReplenish. The conditions are checked in order of
// specificity; the rule fires at or below the minimum.
func Decide(s State) Decision {
	if !s.AutoReplenish {
		return Decision{Reason: ReasonDisabled}
	}
	if s.MinQuantity == nil {
		return Decision{Reason: ReasonNoMinimum}
	}
	if s.Quantity > *s.MinQuantity {
		return Decision{Reason: ReasonAboveMinimum}
	}
	if s.ListID == nil {
		return Decision{Reason: ReasonNoList}
	}
	if s.AlreadyOnList {
		return Decision{Reason: ReasonAlreadyListed}
	}
	// Top up to the full level where one is known, otherwise just clear the threshold.
	full := *s.MinQuantity
	if s.TargetQuantity != nil {
		full = *s.TargetQuantity
	}
	return Decision{Add: true, Quantity: max(1, math.Ceil(full-s.Quantity)), ListID: *s.ListID}
}

// BroadcastFunc is routes.Broadcast (passed in to avoid an import cycle).
type BroadcastFunc func(householdID, msgType string, payload any)

// ItemAdded is the ITEM_ADDED payload replenishIfLow broadcasts (key order
// as in the TS object literal).
type ItemAdded struct {
	ID        string  `json:"id"`
	ListID    string  `json:"list_id"`
	Name      string  `json:"name"`
	Quantity  float64 `json:"quantity"`
	Unit      *string `json:"unit"`
	IsChecked bool    `json:"is_checked"`
}

// ReplenishIfLow is replenishIfLow(householdId, name, actorUserId): when the stock row
// of name is at or below its minimum with auto-replenish on, add an item to
// the household's nominated (non-archived) list unless an unchecked item of
// that name is already there, record it in item_history and broadcast
// ITEM_ADDED. Every "no" is a silent no-op. Cache invalidation is left to
// the caller. Database errors are returned (the TS callers swallow them).
func ReplenishIfLow(ctx context.Context, q db.Querier, householdID, name, actorUserID string, broadcast BroadcastFunc) error {
	trimmed := fuzzy.JSTrim(name)

	var (
		quantity      string
		minQuantity   sql.NullString
		targetQty     sql.NullString
		autoReplenish int64
		unit          sql.NullString
		categoryID    sql.NullString
	)
	err := q.QueryRowContext(ctx,
		"SELECT quantity, min_quantity, target_quantity, auto_replenish, unit, category_id FROM stock WHERE household_id = ? AND name = ?",
		householdID, trimmed,
	).Scan(&quantity, &minQuantity, &targetQty, &autoReplenish, &unit, &categoryID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("replenish: load stock: %w", err)
	}

	base := State{
		Quantity:       config.JSNumber(quantity),
		MinQuantity:    nullNumber(minQuantity),
		TargetQuantity: nullNumber(targetQty),
		AutoReplenish:  autoReplenish == 1,
	}

	// The stock row alone can settle it — only hit the other tables when the
	// answer still depends on the list.
	if d := Decide(base); !d.Add && d.Reason != ReasonNoList {
		return nil
	}

	var listID sql.NullString
	err = q.QueryRowContext(ctx, "SELECT replenish_list_id FROM households WHERE id = ?", householdID).Scan(&listID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("replenish: load household: %w", err)
	}

	var validListID *string
	if listID.Valid {
		found, err := exists(ctx, q,
			"SELECT id FROM lists WHERE id = ? AND household_id = ? AND is_archived = 0",
			listID.String, householdID)
		if err != nil {
			return fmt.Errorf("replenish: check list: %w", err)
		}
		if found {
			v := listID.String
			validListID = &v
		}
	}

	alreadyOnList := false
	if validListID != nil {
		alreadyOnList, err = exists(ctx, q,
			"SELECT id FROM items WHERE list_id = ? AND is_checked = 0 AND LOWER(name) = LOWER(?)",
			*validListID, trimmed)
		if err != nil {
			return fmt.Errorf("replenish: check list items: %w", err)
		}
	}

	state := base
	state.ListID = validListID
	state.AlreadyOnList = alreadyOnList
	decision := Decide(state)
	if !decision.Add {
		return nil
	}

	id := newUUID()
	if _, err := q.ExecContext(ctx,
		"INSERT INTO items (id, list_id, category_id, added_by, name, quantity, unit, price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		id, decision.ListID, nullArg(categoryID), actorUserID, trimmed, decision.Quantity, nullArg(unit), float64(0),
	); err != nil {
		return fmt.Errorf("replenish: insert item: %w", err)
	}

	if _, err := q.ExecContext(ctx,
		`INSERT INTO item_history (id, household_id, user_id, name, category_id, quantity, unit, price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name)`,
		newUUID(), householdID, actorUserID, trimmed, nullArg(categoryID), decision.Quantity, nullArg(unit), float64(0),
	); err != nil {
		return fmt.Errorf("replenish: upsert history: %w", err)
	}

	if broadcast != nil {
		var u *string
		if unit.Valid {
			u = &unit.String
		}
		broadcast(householdID, "ITEM_ADDED", ItemAdded{
			ID: id, ListID: decision.ListID, Name: trimmed, Quantity: decision.Quantity, Unit: u, IsChecked: false,
		})
	}
	return nil
}

func exists(ctx context.Context, q db.Querier, query string, args ...any) (bool, error) {
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	found := rows.Next()
	return found, rows.Err()
}

func nullNumber(s sql.NullString) *float64 {
	if !s.Valid {
		return nil
	}
	f := config.JSNumber(s.String)
	return &f
}

func nullArg(s sql.NullString) any {
	if !s.Valid {
		return nil
	}
	return s.String
}

// newUUID is crypto.randomUUID(): a random (version 4) UUID, lower-case.
func newUUID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(fmt.Sprintf("crypto/rand: %v", err)) // never fails on supported platforms
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}
