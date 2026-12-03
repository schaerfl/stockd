package server

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"fmt"
	"log"
	"math/big"
	"time"

	"github.com/schaerfl/stockd/backend/internal/config"
)

// loadTLS is loadTLS from server.ts: the PEM pair from TLS_CERT_PATH /
// TLS_KEY_PATH when both are set and loadable, else a freshly generated
// self-signed certificate.
func loadTLS(cfg *config.Config) (tls.Certificate, error) {
	if cfg.TLSCertPath != "" && cfg.TLSKeyPath != "" {
		cert, err := tls.LoadX509KeyPair(cfg.TLSCertPath, cfg.TLSKeyPath)
		if err == nil {
			return cert, nil
		}
		log.Printf("[TLS] Failed to load certs from provided paths: %v", err)
	}
	log.Print("[TLS] TLS_CERT_PATH / TLS_KEY_PATH not set — generating self-signed cert.")
	log.Print("[TLS] For production: mount a real cert and set TLS_CERT_PATH + TLS_KEY_PATH.")
	return selfSignedCert()
}

// selfSignedCert is generateSelfSignedCert (selfSigned.ts) without the
// openssl CLI: an ECDSA P-256 key, CN=stockd-self-signed, valid for 3650
// days from now, self-signed with SHA-256, CA basic constraints like
// `openssl req -x509` sets by default.
func selfSignedCert() (tls.Certificate, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, fmt.Errorf("generate key: %w", err)
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 159))
	if err != nil {
		return tls.Certificate{}, fmt.Errorf("serial: %w", err)
	}
	now := time.Now()
	tmpl := &x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: "stockd-self-signed"},
		Issuer:                pkix.Name{CommonName: "stockd-self-signed"},
		NotBefore:             now,
		NotAfter:              now.Add(3650 * 24 * time.Hour),
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return tls.Certificate{}, fmt.Errorf("create certificate: %w", err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, nil
}
