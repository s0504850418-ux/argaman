/**
 * One-time recovery codes for the second factor (Doc 2 §19.2).
 *
 * The phone with the authenticator app gets lost, reset, or replaced. Supabase
 * Auth has no stable answer for that (its client library carries an
 * experimental recovery-code API behind a flag; nothing here depends on it),
 * so the answer is the usual one: ten codes shown once at enrolment, each good
 * for one use, each able to remove the factor so the person can enrol again.
 *
 * **The code.** Twelve symbols of Crockford's base-32 alphabet — digits and
 * capitals without I, L, O and U — so 60 bits each, drawn from the platform's
 * CSPRNG, shown as `XXXX-XXXX-XXXX`. Typing is forgiving the way Crockford
 * intends: case, spaces and dashes do not matter, and the letters a person
 * mistakes for digits (O, I, L) are read as the digits.
 *
 * **What is stored.** Never the code. Each code is kept as
 * `pbkdf2-sha256$<iterations>$<salt>$<hash>`: PBKDF2-HMAC-SHA256 with its own
 * random 16-byte salt, so no two rows share work and a copy of the table gives
 * an attacker a slow search per code rather than a lookup. No server secret is
 * involved — none to configure, none to leak, none to rotate — which is the
 * reason for a per-code salt over an HMAC pepper. The database refuses any
 * value not in that shape (migration 20260927430000), so a plaintext code
 * cannot be written by mistake.
 *
 * **The cost.** A code cannot be looked up by its hash, so a redemption
 * derives against each unused code of one account — at most ten — and stops at
 * the first match. At 100 000 iterations that is tens of milliseconds per
 * code: invisible to a person, and the attempts are rate-limited per account
 * before any of it runs.
 *
 * WebCrypto only, so the same file runs under Deno in production and Node in
 * the suite.
 */

/** Crockford's base-32: no I, L, O or U. */
export const RECOVERY_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const RECOVERY_CODE_LENGTH = 12;
export const RECOVERY_CODE_HASH_ITERATIONS = 100_000;

const HASH_SCHEME = 'pbkdf2-sha256';
const SALT_BYTES = 16;
const HASH_BYTES = 32;
/** Bounds on a stored iteration count, so a corrupt row cannot stall a request. */
const MIN_ITERATIONS = 1_000;
const MAX_ITERATIONS = 2_000_000;

type RandomSource = (bytes: Uint8Array) => Uint8Array;

const platformRandom: RandomSource = (bytes) => globalThis.crypto.getRandomValues(bytes);

/**
 * One fresh code, formatted for display.
 *
 * 256 is a multiple of 32, so taking the low five bits of a random byte is
 * exactly uniform over the alphabet — no modulo bias to reason about.
 */
export function generateRecoveryCode(random: RandomSource = platformRandom): string {
  const bytes = random(new Uint8Array(RECOVERY_CODE_LENGTH));
  let code = '';
  for (const byte of bytes) code += RECOVERY_CODE_ALPHABET[byte & 31];
  return formatRecoveryCode(code);
}

/** `count` distinct codes. A repeat at 60 bits is not expected, but it is not assumed away either. */
export function generateRecoveryCodes(
  count: number,
  random: RandomSource = platformRandom,
): string[] {
  const codes = new Set<string>();
  while (codes.size < count) codes.add(generateRecoveryCode(random));
  return [...codes];
}

/** `ABCD1234EFGH` as `ABCD-1234-EFGH`. */
export function formatRecoveryCode(normalized: string): string {
  return normalized.match(/.{1,4}/g)?.join('-') ?? normalized;
}

/**
 * A typed code in canonical form, or null when it cannot be one.
 *
 * Null is decided before any hashing, so a malformed attempt costs nothing but
 * still counts against the caller's allowance (the router counted it first).
 */
export function normalizeRecoveryCode(input: string): string | null {
  const compact = input
    .toUpperCase()
    .replace(/[\s\-‐‑‒–—_]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (compact.length !== RECOVERY_CODE_LENGTH) return null;
  for (const character of compact) {
    if (!RECOVERY_CODE_ALPHABET.includes(character)) return null;
  }
  return compact;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array | null {
  try {
    const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

async function derive(
  normalized: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(normalized),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    // A copy, so the salt is a plain ArrayBuffer-backed view whatever produced it.
    { name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(salt), iterations },
    key,
    HASH_BYTES * 8,
  );
  return new Uint8Array(bits);
}

/** The stored form of a canonical code. */
export async function hashRecoveryCode(
  normalized: string,
  options: { iterations?: number; random?: RandomSource } = {},
): Promise<string> {
  const iterations = options.iterations ?? RECOVERY_CODE_HASH_ITERATIONS;
  const salt = (options.random ?? platformRandom)(new Uint8Array(SALT_BYTES));
  const hash = await derive(normalized, salt, iterations);
  return `${HASH_SCHEME}$${String(iterations)}$${toBase64Url(salt)}$${toBase64Url(hash)}`;
}

/** Equal length and equal bytes, without stopping at the first difference. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}

/** Whether a canonical code is the one a stored value was made from. False for anything malformed. */
export async function verifyRecoveryCode(normalized: string, stored: string): Promise<boolean> {
  const [scheme, iterationText, saltText, hashText, ...rest] = stored.split('$');
  if (scheme !== HASH_SCHEME || rest.length > 0) return false;
  const iterations = Number(iterationText);
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
    return false;
  }
  const salt = fromBase64Url(saltText ?? '');
  const expected = fromBase64Url(hashText ?? '');
  if (salt === null || expected?.length !== HASH_BYTES) return false;
  return sameBytes(await derive(normalized, salt, iterations), expected);
}
