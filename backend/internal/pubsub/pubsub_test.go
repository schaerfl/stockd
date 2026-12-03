package pubsub

import (
	"context"
	"regexp"
	"sync"
	"testing"

	"github.com/schaerfl/stockd/backend/internal/redisx"
)

func TestEncodeEnvelope(t *testing.T) {
	got, err := EncodeEnvelope("pod-1", "LIST_UPDATED", struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}{"x", "<Wöchentlich> "})
	if err != nil {
		t.Fatal(err)
	}
	want := `{"podId":"pod-1","type":"LIST_UPDATED","payload":{"id":"x","name":"<Wöchentlich>` + " " + `"}}`
	if string(got) != want {
		t.Fatalf("got %s\nwant %s", got, want)
	}
	if got, _ := EncodeEnvelope("p", "STOCK_UPDATED", struct{}{}); string(got) != `{"podId":"p","type":"STOCK_UPDATED","payload":{}}` {
		t.Fatalf("empty payload: %s", got)
	}
}

func TestLocalMessage(t *testing.T) {
	const own = "11111111-1111-4111-8111-111111111111"
	tests := []struct {
		name, in, want string
		drop           bool
	}{
		{name: "foreign pod", in: `{"podId":"other","type":"STOCK_UPDATED","payload":{}}`, want: `{"type":"STOCK_UPDATED","payload":{}}`},
		{name: "own pod", in: `{"podId":"` + own + `","type":"X","payload":{}}`, drop: true},
		{name: "not json", in: `this is not json`, drop: true},
		{name: "empty", in: ``, drop: true},
		{name: "null", in: `null`, drop: true},
		{name: "trailing data", in: `{"type":"X"} x`, drop: true},
		{name: "missing podId", in: `{"type":"NO_POD","payload":{"a":1}}`, want: `{"type":"NO_POD","payload":{"a":1}}`},
		{name: "non-string podId", in: `{"podId":1,"type":"T","payload":1}`, want: `{"type":"T","payload":1}`},
		{name: "missing payload", in: `{"podId":"x","type":"NO_PAYLOAD"}`, want: `{"type":"NO_PAYLOAD"}`},
		{name: "missing type", in: `{"payload":[1,2]}`, want: `{"payload":[1,2]}`},
		{name: "extra keys dropped", in: `{"podId":"x","type":"L","payload":{"id":"x","nested":{"a":[1,2]}},"extra":true}`, want: `{"type":"L","payload":{"id":"x","nested":{"a":[1,2]}}}`},
		{name: "array", in: `[1]`, want: `{}`},
		{name: "string", in: `"PING"`, want: `{}`},
		{name: "number", in: `5`, want: `{}`},
		{name: "key order as JS", in: `{"type":"T","payload":{"b":1,"2":0,"a":2,"10":0,"01":0,"b":3}}`, want: `{"type":"T","payload":{"2":0,"10":0,"b":3,"a":2,"01":0}}`},
		{name: "JS number formatting", in: `{"type":1.0,"payload":[1e21,1E-7,-0,0.1,1e400,123456789012345678901234]}`, want: `{"type":1,"payload":[1e+21,1e-7,0,0.1,null,1.2345678901234569e+23]}`},
		{name: "string escapes", in: " {\"type\" : \"\\u0041\\b\\f\\n\\u001f<>&\\u2028\\/\" } ", want: `{"type":"A\b\f\n\u001f<>&` + " " + `/"}`},
		{name: "type after payload keeps message order", in: `{"payload":true,"type":"T"}`, want: `{"type":"T","payload":true}`},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := LocalMessage(own, tc.in)
			if tc.drop {
				if ok {
					t.Fatalf("expected drop, got %s", got)
				}
				return
			}
			if !ok {
				t.Fatal("dropped")
			}
			if string(got) != tc.want {
				t.Fatalf("got  %s\nwant %s", got, tc.want)
			}
		})
	}
}

func TestHandleMessage(t *testing.T) {
	type delivery struct{ hh, msg string }
	var got []delivery
	b := New(redisx.New("", false), func(hh string, msg []byte) { got = append(got, delivery{hh, string(msg)}) })
	b.HandleMessage("hh:abc", `{"podId":"other","type":"T","payload":{}}`)
	b.HandleMessage("hh:abc", `{"podId":"`+b.PodID()+`","type":"OWN","payload":{}}`)
	b.HandleMessage("other:abc", `{"type":"T","payload":{}}`)
	b.HandleMessage("hh:abc", `null`)
	want := []delivery{{"abc", `{"type":"T","payload":{}}`}}
	if len(got) != len(want) || got[0] != want[0] {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestDisabledBridge(t *testing.T) {
	b := New(redisx.New("", false), func(string, []byte) { t.Error("unexpected delivery") })
	enabled, err := b.Start(context.Background())
	if enabled || err != nil {
		t.Fatalf("Start without Redis = %v, %v", enabled, err)
	}
	// No subscriber: reference counting is a no-op, publishing does nothing.
	b.Acquire("hh1")
	b.Release("hh1")
	b.Publish("hh1", "STOCK_UPDATED", struct{}{})
	if len(b.counts) != 0 {
		t.Fatalf("counts = %v", b.counts)
	}
}

func TestPodID(t *testing.T) {
	re := regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	a, b := New(nil, nil).PodID(), New(nil, nil).PodID()
	if !re.MatchString(a) || !re.MatchString(b) || a == b {
		t.Fatalf("pod ids %q %q", a, b)
	}
}

func TestSerialKeepsOrder(t *testing.T) {
	var s serial
	var mu sync.Mutex
	var got []int
	var wg sync.WaitGroup
	const n = 1000
	wg.Add(n)
	for i := 0; i < n; i++ {
		s.do(func() {
			defer wg.Done()
			mu.Lock()
			got = append(got, i)
			mu.Unlock()
		})
	}
	wg.Wait()
	for i, v := range got {
		if v != i {
			t.Fatalf("position %d ran job %d", i, v)
		}
	}
}

func TestArrayIndex(t *testing.T) {
	for key, want := range map[string]bool{
		"0": true, "10": true, "4294967294": true, "4294967295": false,
		"01": false, "": false, "-1": false, "1.5": false, "a": false, "99999999999": false,
	} {
		if _, ok := arrayIndex(key); ok != want {
			t.Errorf("arrayIndex(%q) = %v, want %v", key, ok, want)
		}
	}
}
