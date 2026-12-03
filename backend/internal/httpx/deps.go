package httpx

import (
	"context"
	"net/http"

	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/db"
	"github.com/schaerfl/stockd/backend/internal/redisx"
)

// Deps is what every handler receives: the process-wide singletons the TS
// modules imported (config, MySQL pool, Redis client). Built once in
// server.New; never nil fields (Redis is a disabled client when off).
type Deps struct {
	Cfg   *config.Config
	DB    *db.DB
	Redis *redisx.Client
}

// CachedJSON is redisCachedJson from lib/redis.ts, the read-through cache for
// hot GET handlers. A hit sends the cached body verbatim; a miss runs produce,
// caches JSON.stringify(result) under cacheKey for redisx.QueryCacheTTL
// seconds and sends it. Both paths answer 200 with Content-Type
// "application/json" (no charset: contract quirk), with or without Redis.
func CachedJSON(ctx context.Context, rc *redisx.Client, cacheKey string, produce func() (any, error)) (*Response, error) {
	if cached, ok := rc.Get(ctx, cacheKey); ok {
		return jsonNoCharset([]byte(cached)), nil
	}
	v, err := produce()
	if err != nil {
		return nil, err
	}
	body, err := Marshal(v)
	if err != nil {
		return nil, err
	}
	rc.SetEx(ctx, cacheKey, redisx.QueryCacheTTL, string(body))
	return jsonNoCharset(body), nil
}

func jsonNoCharset(body []byte) *Response {
	return &Response{Status: http.StatusOK, Header: http.Header{"Content-Type": {ContentTypeJSONNoCharset}}, Body: body}
}
