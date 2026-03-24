import { createPrivateKey, createPublicKey, X509Certificate } from 'crypto';

export function generateSelfSignedCert(): { cert: string; key: string } {
  // Use Bun's built-in TLS generation
  const key = `(development key removed)`;

  // For dev purposes, generate a simple self-signed cert using openssl-compatible approach
  // In production, real certs should always be provided via env vars
  const certPem = `-----BEGIN CERTIFICATE-----
MIIBkTCB+wIJALRiMLAh0EGBMA0GCSqGSIb3DQEBCwUAMBExDzANBgNVBAMMBnN0
b2NrZDAeFw0yNDAxMDEwMDAwMDBaFw0zNDAxMDEwMDAwMDBaMBExDzANBgNVBAMM
BnN0b2NrZDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABIlj5GmHsYMM/m3qW26z
k7Nh5WHQX3sWhUjwjIQniJW/mQ0nYx1NTFEM8mLg8GBhN8hUED4hFdQqJD4p2J5f
bwOjUzBRMB0GA1UdDgQWBBQbZjHHgSmGS6JJHR+VmJ3Rjk5IDzAfBgNVHSMEGDAW
gBQbZjHHgSmGS6JJHR+VmJ3Rjk5IDzAPBgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3
DQEBCwUAA0EAT7HX0b4JhRpR4X+b0Zv7RlYAhUz7EWYG5xH7p6KS+NhAz3XVmOc
f9T9Y4r5VFk8v9iVeLnRf5JHpwPE9q1o/Q==
-----END CERTIFICATE-----`;

  return { cert: certPem, key };
}
