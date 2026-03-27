import { execSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

/**
 * Generates a self-signed TLS certificate at startup using openssl CLI.
 * Used as a fallback when TLS_CERT_PATH / TLS_KEY_PATH are not provided.
 */
export function generateSelfSignedCert(): { cert: string; key: string } {
  const dir = mkdtempSync(join(tmpdir(), 'stockd-tls-'));
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');

  try {
    execSync(
      `openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 ` +
      `-keyout ${keyPath} -out ${certPath} -days 3650 -nodes ` +
      `-subj "/CN=stockd-self-signed"`,
      { stdio: 'pipe' }
    );

    const key = readFileSync(keyPath, 'utf8');
    const cert = readFileSync(certPath, 'utf8');
    return { cert, key };
  } finally {
    try { rmSync(dir, { recursive: true }); } catch {}
  }
}
