package demo

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/schaerfl/stockd/backend/internal/httpx"
)

func resetState(t *testing.T) {
	t.Helper()
	reset := func() {
		state.mu.Lock()
		state.lists, state.listItems, state.stores = newDemoLists(), newDemoListItems(), newDemoStoreRows()
		state.mu.Unlock()
	}
	reset()
	t.Cleanup(reset)
}

func call(t *testing.T, method, path, body string) *httpx.Response {
	t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	res, err := Handle(nil, r, path, method)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	return res
}

func expectJSON(t *testing.T, res *httpx.Response, status int, body string) {
	t.Helper()
	if res == nil {
		t.Fatal("nil response")
	}
	if res.Status != status || string(res.Body) != body || res.Header.Get("Content-Type") != httpx.ContentTypeJSON {
		t.Fatalf("got %d %q %s\nwant %d %s", res.Status, res.Header.Get("Content-Type"), res.Body, status, body)
	}
}

func TestFixturesExactJSON(t *testing.T) {
	resetState(t)
	expectJSON(t, call(t, "GET", "/api/auth/me", ""), 200,
		`{"id":"00000031-0000-4000-8000-000000000000","username":"Demo","email":"demo@stockd.local","avatar_url":null,"household_id":"00000070-0000-4000-8000-000000000000","household_role":"admin","totp_enabled":false}`)
	expectJSON(t, call(t, "GET", "/api/stores", ""), 200,
		`[{"id":"00000041-0000-4000-8000-000000000000","name":"Migros","category_order":["00000004-0000-4000-8000-000000000000","00000001-0000-4000-8000-000000000000","00000002-0000-4000-8000-000000000000","00000003-0000-4000-8000-000000000000","00000005-0000-4000-8000-000000000000","00000006-0000-4000-8000-000000000000","00000007-0000-4000-8000-000000000000","00000008-0000-4000-8000-000000000000"]},{"id":"00000042-0000-4000-8000-000000000000","name":"Coop","category_order":null},{"id":"00000043-0000-4000-8000-000000000000","name":"Denner","category_order":null},{"id":"00000044-0000-4000-8000-000000000000","name":"Müller","category_order":null}]`)

	body := string(call(t, "GET", "/api/lists/whatever/items", "").Body)
	for _, want := range []string{
		`{"category":{"id":"00000001-0000-4000-8000-000000000000","name":"Produce","emoji":"🥦"},"items":[{"id":"00000101-0000-4000-8000-000000000000","name":"Tomaten","quantity":1,"unit":"kg","is_checked":true,"note":null,"store_id":"00000041-0000-4000-8000-000000000000","store_name":"Migros","price":4.2,"added_by":"Demo","checked_by":"Marie"}`,
		`"name":"Avocado","quantity":3,"unit":"Stk","is_checked":false,"note":null,"store_id":"00000041-0000-4000-8000-000000000000","store_name":"Migros","price":2,"added_by":"Demo","checked_by":null}`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("basket lacks %s", want)
		}
	}

	stock := string(call(t, "GET", "/api/stock", "").Body)
	if !strings.Contains(stock, `{"id":"00000204-0000-4000-8000-000000000000","name":"Reis","quantity":0.4,"target_quantity":3,"unit":"kg","category_id":"00000006-0000-4000-8000-000000000000","category_name":"Snacks","category_emoji":"🍪","updated_at":"2026-08-03T07:00:00.000Z"}`) ||
		!strings.Contains(stock, `"name":"Schoggi","quantity":2,"target_quantity":null,`) {
		t.Errorf("stock fixture: %s", stock)
	}
	archived := string(call(t, "GET", "/api/lists/archived", "").Body)
	if !strings.HasPrefix(archived, `[{"id":"00000054-0000-4000-8000-000000000000","name":"Weihnachten","emoji":"🎄","store":null,"stores":[],"total_items":18,"checked_items":18,"members":[`) ||
		!strings.HasSuffix(archived, `],"archived_at":"2026-07-20T10:00:00.000Z"}]`) {
		t.Errorf("archived: %s", archived)
	}
	search := string(call(t, "GET", "/api/search/items", "").Body)
	if !strings.Contains(search, `"lists":[{"item_id":"00000400-0000-4000-8000-000000000000","list_id":"00000051-0000-4000-8000-000000000000","list_name":"Wocheneinkauf","list_emoji":"🛒","is_checked":false,"quantity":1,"unit":null}]`) ||
		strings.Count(search, `"lists":[]`) != 10 {
		t.Errorf("search: %s", search)
	}
	if got, want := call(t, "GET", "/api/categories/defaults", "").Body, call(t, "GET", "/api/categories", "").Body; string(got) != string(want) {
		t.Error("categories/defaults differs from categories")
	}
}

func TestDecisionOrder(t *testing.T) {
	resetState(t)
	if res := call(t, "GET", "/api", ""); res != nil {
		t.Fatal("/api must fall through")
	}
	if res := call(t, "POST", "/apifoo", ""); res != nil {
		t.Fatal("/apifoo must fall through")
	}
	expectJSON(t, call(t, "POST", "/api/auth/logout", ""), 200, `{"ok":true}`)
	for _, m := range []string{"POST", "PATCH", "PUT", "DELETE"} {
		expectJSON(t, call(t, m, "/api/stores", "{not json"), 200, `{"ok":true,"demo":true}`)
	}
	expectJSON(t, call(t, "PUT", "/api/lists/order/extra", `{"ids":[]}`), 200, `{"ok":true,"demo":true}`)
	expectJSON(t, call(t, "GET", "/api/lists/order", ""), 200, `[]`)
	expectJSON(t, call(t, "GET", "/api/unknown", ""), 200, `[]`)

	av := call(t, "GET", "/api/avatars/x.png", "")
	if av.Status != 404 || string(av.Body) != "Not found" || av.Header.Get("Content-Type") != httpx.ContentTypeOctet {
		t.Fatalf("avatar: %d %q %s", av.Status, av.Header.Get("Content-Type"), av.Body)
	}
}

func TestOrderBodies(t *testing.T) {
	resetState(t)
	for _, path := range []string{"/api/lists/order", "/api/lists/any/items/order"} {
		for _, body := range []string{`{}`, `{"ids":"abc"}`, `{"ids":null}`, `{"ids":{"0":"a"}}`, `{"ids":5}`, `[]`, `{nope`, ``, `"x"`} {
			expectJSON(t, call(t, "PUT", path, body), 400, `{"error":"Invalid body"}`)
		}
		r := httptest.NewRequest("PUT", path, strings.NewReader("null"))
		if _, err := Handle(nil, r, path, "PUT"); err == nil {
			t.Errorf("%s: a null body must throw (Q-D6)", path)
		}
	}
}

func listIDs() []string {
	state.mu.Lock()
	defer state.mu.Unlock()
	out := []string{}
	for _, l := range state.lists {
		out = append(out, l.ID)
	}
	return out
}

func TestListReorder(t *testing.T) {
	resetState(t)
	expectJSON(t, call(t, "PUT", "/api/lists/order", `{"ids":["`+u(53)+`","`+u(51)+`"]}`), 200, `{"ok":true,"demo":true}`)
	if got, want := listIDs(), []string{u(53), u(51), u(52)}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
	call(t, "PUT", "/api/lists/order", `{"ids":["nope","`+u(52)+`"]}`)
	if got, want := listIDs(), []string{u(52), u(53), u(51)}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
	// Nothing known, or non-string ids: unchanged.
	for _, body := range []string{`{"ids":[]}`, `{"ids":["x"]}`, `{"ids":[1,2]}`, `{"ids":[null]}`} {
		call(t, "PUT", "/api/lists/order", body)
	}
	if got, want := listIDs(), []string{u(52), u(53), u(51)}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
	// TS quirk: an id named twice is moved in twice.
	call(t, "PUT", "/api/lists/order", `{"ids":["`+u(51)+`","`+u(51)+`"]}`)
	if got, want := listIDs(), []string{u(51), u(51), u(52), u(53)}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestItemReorderAppliesToEveryGroup(t *testing.T) {
	resetState(t)
	call(t, "PUT", "/api/lists/x/items/order", `{"ids":["`+u(102)+`","`+u(101)+`","`+u(108)+`"]}`)
	state.mu.Lock()
	defer state.mu.Unlock()
	var got [][]string
	for _, g := range state.listItems {
		var ids []string
		for _, it := range g.Items {
			ids = append(ids, it.ID)
		}
		got = append(got, ids)
	}
	want := [][]string{{u(102), u(101), u(103)}, {u(104), u(105), u(106)}, {u(108), u(107)}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}

func TestConcurrentAccess(t *testing.T) {
	resetState(t)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 200; i++ {
			r := httptest.NewRequest(http.MethodPut, "/api/lists/order", strings.NewReader(`{"ids":["`+u(52)+`"]}`))
			if _, err := Handle(nil, r, "/api/lists/order", http.MethodPut); err != nil {
				t.Error(err)
			}
		}
	}()
	for i := 0; i < 200; i++ {
		call(t, http.MethodGet, "/api/lists", "")
		call(t, http.MethodGet, "/api/lists/a/items", "")
	}
	<-done
}
