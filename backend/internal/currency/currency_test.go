package currency

import "testing"

func TestIsCurrency(t *testing.T) {
	cases := []struct {
		in   any
		want bool
	}{
		{"EUR", true}, {"CHF", true}, {"USD", true}, {"GBP", true},
		{"eur", false}, {"JPY", false}, {"", false}, {" EUR", false},
		{nil, false}, {1.0, false}, {true, false},
	}
	for _, c := range cases {
		if got := IsCurrency(c.in); got != c.want {
			t.Errorf("IsCurrency(%#v) = %v, want %v", c.in, got, c.want)
		}
	}
}

func TestDefaultIsSupported(t *testing.T) {
	if !IsSupported(Default) {
		t.Fatal("default currency not supported")
	}
	if want := []string{"EUR", "CHF", "USD", "GBP"}; len(Supported) != len(want) {
		t.Fatalf("Supported = %v", Supported)
	}
}
