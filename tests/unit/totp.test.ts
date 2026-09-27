import { describe, expect, it } from 'vitest';

import { base32Decode, base32Encode, totp, totpFromKey, verifyTotp } from '../helpers/totp.ts';

/**
 * The TOTP computation the fake auth server checks codes with and the tests
 * type codes from — held to RFC 6238's own test vectors (Appendix B), so what
 * the suite proves about the second factor rests on the standard rather than
 * on itself.
 */

// Appendix B's seeds: ASCII "12345678901234567890" repeated to each hash's size.
const SEED_SHA1 = Buffer.from('12345678901234567890', 'ascii');
const SEED_SHA256 = Buffer.from('12345678901234567890123456789012', 'ascii');
const SEED_SHA512 = Buffer.from(
  '1234567890123456789012345678901234567890123456789012345678901234',
  'ascii',
);

const VECTORS: [number, string, string, string][] = [
  // time (s), SHA1, SHA256, SHA512 — eight digits, thirty-second step
  [59, '94287082', '46119246', '90693936'],
  [1111111109, '07081804', '68084774', '25091201'],
  [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'],
  [2000000000, '69279037', '90698825', '38618901'],
  [20000000000, '65353130', '77737706', '47863826'],
];

describe('RFC 6238 Appendix B', () => {
  it.each(VECTORS)('at T=%i', (at, sha1, sha256, sha512) => {
    expect(totpFromKey(SEED_SHA1, { at, digits: 8, algorithm: 'sha1' })).toBe(sha1);
    expect(totpFromKey(SEED_SHA256, { at, digits: 8, algorithm: 'sha256' })).toBe(sha256);
    expect(totpFromKey(SEED_SHA512, { at, digits: 8, algorithm: 'sha512' })).toBe(sha512);
  });
});

describe('the profile Supabase Auth issues', () => {
  it('is six digits of HMAC-SHA1 over a base-32 secret', () => {
    const secret = base32Encode(SEED_SHA1);
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(secret).equals(SEED_SHA1)).toBe(true);
    // The eight-digit vector's last six digits, since both truncate the same number.
    expect(totp(secret, { at: 59 })).toBe('287082');
  });

  it('accepts one step of drift either way and no more', () => {
    const secret = base32Encode(SEED_SHA1);
    const at = 1111111111;
    expect(verifyTotp(secret, totp(secret, { at }), at)).toBe(true);
    expect(verifyTotp(secret, totp(secret, { at: at - 30 }), at)).toBe(true);
    expect(verifyTotp(secret, totp(secret, { at: at + 30 }), at)).toBe(true);
    expect(verifyTotp(secret, totp(secret, { at: at - 90 }), at)).toBe(false);
  });

  it('refuses a secret that is not base-32', () => {
    expect(() => base32Decode('not base32!')).toThrow();
  });
});
