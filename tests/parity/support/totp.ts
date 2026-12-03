// RFC 6238 TOTP (HMAC-SHA-1, 6 digits, 30 s step, base32 secret) with WebCrypto.
// Matches what the backend accepts for /api/auth/2fa/{verify,challenge} and
// DELETE /api/auth/2fa.

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Decode RFC 4648 base32 (case-insensitive, '=' padding and spaces ignored). */
export function base32Decode(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[=\s]/g, '');
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error(`base32Decode: invalid character '${ch}'`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

/** HOTP (RFC 4226) for a raw key and counter. */
export async function hotp(key: Uint8Array, counter: number, digits = 6): Promise<string> {
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    msg[i] = c & 0xff;
    c = Math.floor(c / 256);
  }
  const cryptoKey = await crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, msg));
  const offset = mac[mac.length - 1] & 0x0f;
  const bin =
    ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/**
 * Current TOTP code for a base32 secret. `at` (ms since epoch) defaults to
 * now; `stepOffset` shifts by whole 30 s steps (e.g. -1 for the previous code).
 */
export async function totp(
  secretBase32: string,
  opts: { at?: number; stepOffset?: number; digits?: number; period?: number } = {},
): Promise<string> {
  const period = opts.period ?? 30;
  const counter = Math.floor((opts.at ?? Date.now()) / 1000 / period) + (opts.stepOffset ?? 0);
  return hotp(base32Decode(secretBase32), counter, opts.digits ?? 6);
}

/** A 6-digit code guaranteed NOT to match the current, previous or next step. */
export async function wrongTotp(secretBase32: string): Promise<string> {
  const valid = new Set([
    await totp(secretBase32, { stepOffset: -1 }),
    await totp(secretBase32),
    await totp(secretBase32, { stepOffset: 1 }),
  ]);
  for (let n = 0; ; n++) {
    const candidate = String(n).padStart(6, '0');
    if (!valid.has(candidate)) return candidate;
  }
}
