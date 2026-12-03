package replenish

import (
	"reflect"
	"regexp"
	"testing"
)

// Ported from src/api/lib/replenish.test.ts.

func f(v float64) *float64 { return &v }
func s(v string) *string   { return &v }

func lowStock() State {
	return State{
		Quantity:       0,
		MinQuantity:    f(2),
		TargetQuantity: nil,
		AutoReplenish:  true,
		ListID:         s("list-1"),
		AlreadyOnList:  false,
	}
}

func with(mod func(*State)) State {
	st := lowStock()
	mod(&st)
	return st
}

func TestDecideBails(t *testing.T) {
	cases := []struct {
		name  string
		state State
		want  string
	}{
		{"auto-replenish off reports disabled", with(func(s *State) { s.AutoReplenish = false }), ReasonDisabled},
		{"no minimum reports no-minimum", with(func(s *State) { s.MinQuantity = nil }), ReasonNoMinimum},
		{"stock above minimum reports above-minimum", with(func(s *State) { s.Quantity = 3; s.MinQuantity = f(2) }), ReasonAboveMinimum},
		{"no nominated list reports no-list", with(func(s *State) { s.ListID = nil }), ReasonNoList},
		{"unchecked entry already on the list reports already-listed", with(func(s *State) { s.AlreadyOnList = true }), ReasonAlreadyListed},
		{"disabled wins over above-minimum", with(func(s *State) { s.AutoReplenish = false; s.Quantity = 10; s.MinQuantity = f(2) }), ReasonDisabled},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := Decide(c.state); !reflect.DeepEqual(got, Decision{Reason: c.want}) {
				t.Fatalf("got %+v, want reason %q", got, c.want)
			}
		})
	}
}

func TestDecideAdd(t *testing.T) {
	t.Run("quantity exactly at the minimum still adds", func(t *testing.T) {
		if d := Decide(with(func(s *State) { s.Quantity = 2; s.MinQuantity = f(2) })); !d.Add {
			t.Fatalf("got %+v", d)
		}
	})
	cases := []struct {
		name  string
		state State
		qty   float64
	}{
		{"tops up to the target when one is set", with(func(s *State) { s.Quantity = 1; s.MinQuantity = f(2); s.TargetQuantity = f(6) }), 5},
		{"tops up to the minimum when no target is set", with(func(s *State) { s.Quantity = 1; s.MinQuantity = f(4) }), 3},
		// quantity 1.5, min 2 → gap 0.5, floored up to one item.
		{"never adds less than 1", with(func(s *State) { s.Quantity = 1.5; s.MinQuantity = f(2) }), 1},
		// 0.5 on hand, target 3 → gap 2.5 rounds to 3.
		{"rounds a fractional gap up", with(func(s *State) { s.Quantity = 0.5; s.MinQuantity = f(2); s.TargetQuantity = f(3) }), 3},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			want := Decision{Add: true, Quantity: c.qty, ListID: "list-1"}
			if got := Decide(c.state); !reflect.DeepEqual(got, want) {
				t.Fatalf("got %+v, want %+v", got, want)
			}
		})
	}
}

var uuidV4 = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

func TestNewUUID(t *testing.T) {
	a, b := newUUID(), newUUID()
	if !uuidV4.MatchString(a) || a == b {
		t.Fatalf("bad uuids %q %q", a, b)
	}
}
