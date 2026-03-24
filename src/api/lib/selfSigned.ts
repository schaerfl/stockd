import { createPrivateKey } from 'crypto';

/**
 * Generates a self-signed TLS certificate at startup.
 * Used as a fallback when TLS_CERT_PATH / TLS_KEY_PATH are not provided.
 * For production: always mount real certs via env vars.
 */
export function generateSelfSignedCert(): { cert: string; key: string } {
  // Generate an EC key pair using Node crypto
  const { generateKeyPairSync, createSign, randomBytes } = require('crypto');

  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });

  const keyPem = privateKey.export({ type: 'sec1', format: 'pem' }) as string;

  // Build a minimal self-signed X.509 v3 certificate using DER encoding
  // This avoids depending on any external library like node-forge
  const pubDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;

  const now = new Date();
  const notBefore = encodeUTCTime(now);
  const notAfter = encodeUTCTime(new Date(now.getFullYear() + 10, now.getMonth(), now.getDate()));

  const serialNumber = randomBytes(8);
  serialNumber[0] &= 0x7f; // ensure positive

  // Subject and Issuer: CN=stockd-self-signed
  const cn = Buffer.from('stockd-self-signed', 'utf8');
  const rdnSequence = derSequence(derSet(derSequence(
    Buffer.concat([derOid([2, 5, 4, 3]), derUtf8String(cn)])
  )));

  // TBS Certificate
  const tbs = derSequence(
    derExplicit(0, derInteger(Buffer.from([2]))),       // version v3
    derInteger(serialNumber),                            // serialNumber
    derSequence(derOid([1, 2, 840, 10045, 4, 3, 2])),  // sha256WithECDSA
    rdnSequence,                                         // issuer
    derSequence(notBefore, notAfter),                    // validity
    rdnSequence,                                         // subject
    pubDer,                                              // subjectPublicKeyInfo (raw SPKI)
  );

  // Sign TBS with private key
  const signer = createSign('SHA256');
  signer.update(tbs);
  const signature = signer.sign(privateKey);

  // Wrap signature in BIT STRING
  const sigBitString = Buffer.concat([
    derTag(0x03, Buffer.concat([Buffer.from([0x00]), signature]))
  ]);

  // Full certificate
  const cert = derSequence(
    tbs,
    derSequence(derOid([1, 2, 840, 10045, 4, 3, 2])), // signatureAlgorithm
    sigBitString,
  );

  const certPem = `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----`;

  return { cert: certPem, key: keyPem };
}

// ---- Minimal ASN.1 DER helpers ----

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x100) return Buffer.from([0x81, len]);
  return Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
}

function derSequence(...items: Buffer[]): Buffer {
  const content = Buffer.concat(items);
  return derTag(0x30, content);
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInteger(value: Buffer): Buffer {
  // Ensure positive (prepend 0x00 if high bit set)
  const padded = value[0] & 0x80 ? Buffer.concat([Buffer.from([0x00]), value]) : value;
  return derTag(0x02, padded);
}

function derOid(components: number[]): Buffer {
  const bytes: number[] = [40 * components[0] + components[1]];
  for (let i = 2; i < components.length; i++) {
    let val = components[i];
    if (val < 128) {
      bytes.push(val);
    } else {
      const enc: number[] = [];
      enc.push(val & 0x7f);
      val >>= 7;
      while (val > 0) {
        enc.push((val & 0x7f) | 0x80);
        val >>= 7;
      }
      bytes.push(...enc.reverse());
    }
  }
  return derTag(0x06, Buffer.from(bytes));
}

function derUtf8String(value: Buffer): Buffer {
  return derTag(0x0c, value);
}

function derExplicit(tag: number, content: Buffer): Buffer {
  return derTag(0xa0 | tag, content);
}

function encodeUTCTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, '0');
  const str = `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTag(0x17, Buffer.from(str, 'ascii'));
}
