// Handler of src/api/routes/receipts.ts (receipt photo upload and the
// auto-tick of matched list items). Contract:
// tests/parity/contract/stock-stores-templates-receipts-ws-demo.md §4.

package routes

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"math"
	"mime"
	"mime/multipart"
	"net/http"
	"os"
	"strings"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
	"github.com/schaerfl/stockd/backend/internal/receiptmatch"
)

// rcptMaxImage is 8 * 1024 * 1024.
const rcptMaxImage = 8 * 1024 * 1024

// rcptTotalMax is the largest value the receipts.total DECIMAL(10,2) column
// can hold; a supplied total is clamped to it before it is stored.
const rcptTotalMax = 99999999.99

// rcptNum is a JS number in a JSON.stringify'd value: a non-finite one
// (Infinity from "1e999") is written as null.
type rcptNum float64

func (n rcptNum) MarshalJSON() ([]byte, error) {
	if !stockFinite(float64(n)) {
		return []byte("null"), nil
	}
	return json.Marshal(float64(n))
}

// rcptItem is a ReceiptItemInput; the field order is the TS object literal's.
type rcptItem struct {
	Name     string  `json:"name"`
	Quantity rcptNum `json:"quantity"`
	Unit     *string `json:"unit"`
	Price    rcptNum `json:"price"`
}

// rcptFormValue is one entry of the parsed form: a string value or a file
// part (only the facts the handler reads are kept).
type rcptFormValue struct {
	isFile   bool
	text     string // string entries
	filename string // file entries
	size     int
	data     []byte // file entries named "image": the bytes, unless larger than the limit
}

// rcptForm is the FormData of the request; get is FormData.get (first entry).
type rcptForm map[string][]rcptFormValue

func (f rcptForm) get(name string) (rcptFormValue, bool) {
	if vs := f[name]; len(vs) > 0 {
		return vs[0], true
	}
	return rcptFormValue{}, false
}

// rcptFormErr is req.formData() throwing: a body that is not a form.
var errRcptNotForm = errors.New("body is not form data")

// rcptReadForm is `await req.formData()`. multipart/form-data is parsed
// part by part; a urlencoded form never holds a file, so it is reported as
// an empty form (every field of it is a string, and the handler only reads
// the image field as a file); any other content type throws.
func rcptReadForm(r *http.Request) (rcptForm, error) {
	mediaType, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil {
		return nil, errRcptNotForm
	}
	switch mediaType {
	case "application/x-www-form-urlencoded":
		return rcptForm{}, nil
	case "multipart/form-data":
	default:
		return nil, errRcptNotForm
	}
	boundary := params["boundary"]
	if boundary == "" || r.Body == nil {
		return nil, errRcptNotForm
	}

	form := rcptForm{}
	mr := multipart.NewReader(r.Body, boundary)
	for {
		part, err := mr.NextRawPart() // raw: no Content-Transfer-Encoding decoding
		if err == io.EOF {
			return form, nil
		}
		if err != nil {
			return nil, err
		}
		_, dispParams, derr := mime.ParseMediaType(part.Header.Get("Content-Disposition"))
		name, hasName := dispParams["name"]
		filename, isFile := dispParams["filename"]
		if derr != nil || !hasName {
			// Not a form-data part: skipped, but its body is consumed.
			if _, err := io.Copy(io.Discard, part); err != nil {
				return nil, err
			}
			continue
		}
		if !isFile {
			text, err := io.ReadAll(part)
			if err != nil {
				return nil, err
			}
			form[name] = append(form[name], rcptFormValue{text: string(text)})
			continue
		}
		v := rcptFormValue{isFile: true, filename: filename}
		if name == "image" && len(form[name]) == 0 {
			// Only the first image entry is ever read; its bytes are
			// kept up to the size limit (a larger one is refused).
			var buf bytes.Buffer
			n, err := io.Copy(&buf, io.LimitReader(part, rcptMaxImage+1))
			if err != nil {
				return nil, err
			}
			rest, err := io.Copy(io.Discard, part)
			if err != nil {
				return nil, err
			}
			v.size = int(n + rest)
			if v.size <= rcptMaxImage {
				v.data = buf.Bytes()
			}
		} else if n, err := io.Copy(io.Discard, part); err != nil {
			return nil, err
		} else {
			v.size = int(n)
		}
		form[name] = append(form[name], v)
	}
}

// rcptImageType is File.type as Bun derives it: from the file name
// extension (text after the last dot, lower-cased), never from the part's
// Content-Type. "" when the name has no extension or it is not in the table.
func rcptImageType(filename string) string {
	i := strings.LastIndex(filename, ".")
	if i <= 0 || i == len(filename)-1 { // no dot, ".png", "scan."
		return ""
	}
	return rcptImageExt[strings.ToLower(filename[i+1:])]
}

// rcptSanitiseItems is sanitiseItems: the OCR-corrected items forced into a
// safe, bounded shape. nil when raw is not an array.
func rcptSanitiseItems(raw any) []rcptItem {
	arr, ok := raw.([]any)
	if !ok {
		return nil
	}
	if len(arr) > 200 {
		arr = arr[:200]
	}
	out := make([]rcptItem, 0, len(arr))
	for _, entry := range arr {
		e, ok := entry.(map[string]any)
		if !ok {
			continue // not an object, null, or an array (no name)
		}
		name := ""
		if s, ok := e["name"].(string); ok {
			name = httpx.JSSubstring(strings.Trim(s, config.JSWhitespace), 200)
		}
		if name == "" {
			continue
		}
		it := rcptItem{
			Name:     name,
			Quantity: rcptNum(rcptNonNegative(e["quantity"])),
			Price:    rcptNum(rcptNonNegative(e["price"])),
		}
		if s, ok := e["unit"].(string); ok {
			if t := strings.Trim(s, config.JSWhitespace); t != "" {
				t = httpx.JSSubstring(t, 20)
				it.Unit = &t
			}
		}
		out = append(out, it)
	}
	return out
}

// rcptNonNegative is Math.max(0, Number(v) || 0).
func rcptNonNegative(v any) float64 {
	n := stockToNumber(v)
	if n == 0 || math.IsNaN(n) {
		n = 0
	}
	return math.Max(0, n)
}

// rcptParseJSON is JSON.parse for the items field: one value, only
// whitespace after it, numbers kept as json.Number.
func rcptParseJSON(s string) (any, bool) {
	dec := json.NewDecoder(strings.NewReader(s))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, false
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, false
	}
	return rcptNormalise(v), true
}

// rcptNormalise replaces json.Number by float64 (±Inf for out-of-range).
func rcptNormalise(v any) any {
	switch t := v.(type) {
	case json.Number:
		return stockToNumber(t)
	case []any:
		for i, e := range t {
			t[i] = rcptNormalise(e)
		}
	case map[string]any:
		for k, e := range t {
			t[k] = rcptNormalise(e)
		}
	}
	return v
}

// rcptRoundHalfUp is Math.round for the unit price: ties toward +Infinity.
func rcptRoundHalfUp(x float64) float64 {
	f := math.Floor(x)
	if x-f >= 0.5 {
		return f + 1
	}
	return f
}

type rcptMatchedDTO struct {
	Line     string `json:"line"`
	ItemID   string `json:"item_id"`
	ItemName string `json:"item_name"`
}

type rcptMatchesDTO struct {
	Matched   []rcptMatchedDTO `json:"matched"`
	Unmatched []string         `json:"unmatched"`
}

type rcptResultDTO struct {
	ID      string          `json:"id"`
	Total   *rcptNum        `json:"total"`
	Items   []rcptItem      `json:"items"`
	Matches *rcptMatchesDTO `json:"matches"`
}

// HandleUploadReceipt is handleUploadReceipt: POST /api/receipts (session required).
func HandleUploadReceipt(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	if !user.HasHousehold() {
		return httpx.Error(http.StatusBadRequest, "No household"), nil
	}
	hh := *user.HouseholdID
	ctx := r.Context()

	form, err := rcptReadForm(r)
	if err != nil {
		if errors.Is(err, middleware.ErrBodyTooLarge) {
			return httpx.PlainText(http.StatusRequestEntityTooLarge, "Payload Too Large"), nil
		}
		return nil, err
	}
	image, ok := form.get("image")
	if !ok || !image.isFile || !strings.HasPrefix(rcptImageType(image.filename), "image/") {
		return httpx.Error(http.StatusBadRequest, "Must be an image"), nil
	}
	if image.size > rcptMaxImage {
		return httpx.Error(http.StatusRequestEntityTooLarge, "Image too large (max 8MB)"), nil
	}

	// A receipt can be attached to a list, but only one the household owns.
	var listID *string
	if v, ok := form.get("list_id"); ok && !v.isFile {
		listID = &v.text
	}
	if listID != nil && *listID != "" {
		var found string
		err := d.DB.QueryRowContext(ctx, "SELECT id FROM lists WHERE id = ? AND household_id = ?", *listID, hh).Scan(&found)
		if errors.Is(err, sql.ErrNoRows) {
			return httpx.Error(http.StatusNotFound, "List not found"), nil
		}
		if err != nil {
			return nil, err
		}
	}

	// form.get('items') ? sanitiseItems(JSON.parse(String(form.get('items')))) : null
	var items []rcptItem
	if v, ok := form.get("items"); ok && (v.isFile || v.text != "") {
		text := v.text
		if v.isFile {
			text = "[object File]"
		}
		parsed, ok := rcptParseJSON(text)
		if !ok {
			return httpx.Error(http.StatusBadRequest, "Invalid items payload"), nil
		}
		items = rcptSanitiseItems(parsed)
	}
	var total *float64
	if v, ok := form.get("total"); ok && (v.isFile || v.text != "") {
		n := math.NaN() // Number(File)
		if !v.isFile {
			n = config.JSNumber(v.text)
		}
		if n == 0 || math.IsNaN(n) {
			n = 0
		}
		// Clamp to the receipts.total DECIMAL(10,2) maximum so an out-of-range
		// number (or +Inf from "1e999") cannot overflow the column → 500.
		n = math.Min(math.Max(0, n), rcptTotalMax)
		total = &n
	}

	dir := d.Cfg.ReceiptDir()
	// Idempotent, and covers a volume mounted empty after startup.
	if err := os.MkdirAll(dir, 0o777); err != nil {
		return httpx.Error(http.StatusInternalServerError, "Receipt storage is unavailable on the server"), nil
	}

	id := stockNewUUID()
	imageType := rcptImageType(image.filename)
	ext := "jpg"
	switch {
	case strings.Contains(imageType, "png"):
		ext = "png"
	case strings.Contains(imageType, "webp"):
		ext = "webp"
	}
	if err := os.WriteFile(dir+"/"+id+"."+ext, image.data, 0o666); err != nil {
		return nil, err
	}

	var itemsJSON, totalArg, listArg any
	if items != nil {
		b, err := httpx.Marshal(items)
		if err != nil {
			return nil, err
		}
		itemsJSON = string(b)
	}
	if total != nil {
		totalArg = *total
	}
	if listID != nil {
		listArg = *listID
	}
	if _, err := d.DB.ExecContext(ctx,
		"INSERT INTO receipts (id, household_id, list_id, uploaded_by, image_ext, total, items) VALUES (?, ?, ?, ?, ?, ?, ?)",
		id, hh, listArg, user.ID, ext, totalArg, itemsJSON,
	); err != nil {
		return nil, err
	}

	// Auto-tick: a receipt attached to a list checks off the items its lines
	// matched (same code path as the manual toggle) and writes the scanned
	// prices back into the item/price history. Unmatched lines stay untouched.
	var matches *rcptMatchesDTO
	if listID != nil && *listID != "" && len(items) > 0 {
		matches, err = rcptAutoTick(r, d, user, *listID, items)
		if err != nil {
			return nil, err
		}
	}

	resp := rcptResultDTO{ID: id, Items: items, Matches: matches}
	if resp.Items == nil {
		resp.Items = []rcptItem{}
	}
	if total != nil {
		t := rcptNum(*total)
		resp.Total = &t
	}
	return httpx.JSON(http.StatusCreated, resp), nil
}

// rcptAutoTick matches the receipt lines against the list's unchecked items
// and checks the matched ones off.
func rcptAutoTick(r *http.Request, d *httpx.Deps, user *auth.SessionUser, listID string, items []rcptItem) (*rcptMatchesDTO, error) {
	ctx := r.Context()
	rows, err := d.DB.QueryContext(ctx, "SELECT "+ItemRowColumns+" FROM items WHERE list_id = ? AND is_checked = 0", listID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var listItems []ItemRow
	for rows.Next() {
		var it ItemRow
		if err := it.Scan(rows); err != nil {
			return nil, err
		}
		listItems = append(listItems, it)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()

	lines := make([]string, len(items))
	for i, it := range items {
		lines[i] = it.Name
	}
	cands := make([]receiptmatch.Candidate, len(listItems))
	for i, it := range listItems {
		cands[i] = receiptmatch.Candidate{ID: it.ID, Name: it.Name}
	}
	result := receiptmatch.MatchLines(lines, cands)

	matched := make([]rcptMatchedDTO, 0, len(result.Matched))
	for _, m := range result.Matched {
		line := items[m.Line]
		item := listItems[m.Item]
		// Receipt lines carry a line total (qty × unit price); items.price is a
		// unit price, so divide back before writing it into the price history.
		unitPrice := float64(line.Price)
		if line.Quantity > 0 {
			unitPrice = rcptRoundHalfUp(float64(line.Price)/float64(line.Quantity)*100) / 100
		}
		var price *float64
		if unitPrice > 0 {
			price = &unitPrice
		}
		if err := CheckOffItem(ctx, d, user, listID, item, price); err != nil {
			return nil, err
		}
		matched = append(matched, rcptMatchedDTO{Line: line.Name, ItemID: item.ID, ItemName: item.Name})
	}
	if len(result.Matched) > 0 {
		d.Redis.InvalidateQueryCache(ctx, *user.HouseholdID)
	}
	return &rcptMatchesDTO{Matched: matched, Unmatched: result.Unmatched}, nil
}
