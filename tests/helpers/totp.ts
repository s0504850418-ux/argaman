import { createHmac } from 'node:crypto';

/**
 * RFC 6238 time-based one-time passwords — what an authenticator app shows.
 *
 * Supabase Auth's TOTP factor is the RFC's default profile: HMAC-SHA1, six
 * digits, a thirty-second step, the secret as unpadded RFC 4648 base-32. The
 * suite needs the computation twice over: the fake auth server checks a code
 * with it the way Supabase does, and a test "reads the phone" with it to type
 * the code a person would. The RFC's own test vectors hold it
 * (tests/unit/totp.test.ts).
 *
 * It is also the whole of what a deploy's smoke test would need to sign in as
 * an enrolled owner, given the factor's secret from Vault
 * (TESTING_STATUS.md, "MFA").
 */

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of clean) {
    const index = BASE32.indexOf(character);
    if (index < 0) throw new Error('not base-32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

export interface TotpOptions {
  /** Seconds since the epoch. Defaults to now. */
  at?: number;
  step?: number;
  digits?: number;
  algorithm?: 'sha1' | 'sha256' | 'sha512';
}

/** The code for a raw key at a moment (RFC 6238 §4, RFC 4226 §5.3 truncation). */
export function totpFromKey(key: Buffer, options: TotpOptions = {}): string {
  const at = options.at ?? Math.floor(Date.now() / 1000);
  const step = options.step ?? 30;
  const digits = options.digits ?? 6;
  const counter = Math.floor(at / step);

  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac(options.algorithm ?? 'sha1', key)
    .update(message)
    .digest();

  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** The code an authenticator app shows for a base-32 secret, as Supabase issues one. */
export function totp(secretBase32: string, options: TotpOptions = {}): string {
  return totpFromKey(base32Decode(secretBase32), options);
}

/**
 * Whether a code is valid for a secret now, allowing one step either side for
 * clock drift — the window Supabase Auth accepts.
 */
export function verifyTotp(secretBase32: string, code: string, at = Date.now() / 1000): boolean {
  const now = Math.floor(at);
  return [-30, 0, 30].some((skew) => totp(secretBase32, { at: now + skew }) === code);
}
