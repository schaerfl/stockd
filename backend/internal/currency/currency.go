// Package currency ports the parts of src/shared/currency.ts the backend
// uses: the list of currencies a household may store.
package currency

import "slices"

// Supported is SUPPORTED_CURRENCIES, in the TS order.
var Supported = []string{"EUR", "CHF", "USD", "GBP"}

// Default is DEFAULT_CURRENCY.
const Default = "EUR"

// IsSupported is SUPPORTED_CURRENCIES.includes(value) for a string value
// (exact, case-sensitive match).
func IsSupported(value string) bool { return slices.Contains(Supported, value) }

// IsCurrency is isCurrency(value): a string that is one of Supported.
func IsCurrency(value any) bool {
	s, ok := value.(string)
	return ok && IsSupported(s)
}
