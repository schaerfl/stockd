package db

import (
	"reflect"
	"testing"
)

func TestSplitStatements(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want []string
	}{
		{"empty", "", nil},
		{"trailing semicolon", "CREATE TABLE a (x INT);\n", []string{"CREATE TABLE a (x INT)"}},
		{"blank pieces dropped", " ; ;\nSELECT 1 ;\n\n", []string{"SELECT 1"}},
		{"splits inside strings like TS", "INSERT INTO t VALUES ('a;b')", []string{"INSERT INTO t VALUES ('a", "b')"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := SplitStatements(tt.in); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("SplitStatements(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}
