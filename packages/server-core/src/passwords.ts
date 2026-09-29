/**
 * The one password this system ever invents (DECISIONS.md §8 as amended,
 * 2026-09-29): the initial password management hands an employee who has no
 * mailbox, and the one a management reset issues the same way.
 *
 * **The shape.** Sixteen symbols of Crockford's base-32 alphabet — digits and
 * capitals without I, L, O and U, the same alphabet the recovery codes use —
 * shown as `XXXX-XXXX-XXXX-XXXX`. That is 80 bits from the platform's CSPRNG:
 * strong enough that guessing is not a conversation, and still something an
 * owner can read to a technician over the phone without the O/0 and I/1
 * arguments.
 *
 * **What happens to it.** It is answered once in the response body and kept
 * nowhere: not on the employee row (only the `must_change_password` flag is),
 * not in the audit entry, not in the idempotency replay store (the stored
 * response is redacted first, routes/identity.ts), and not in any log
 * (`initial_password` is on the router's redaction list). The provider holds
 * it the way it holds every password — hashed — and the first sign-in
 * replaces it.
 *
 * WebCrypto only, so the same file runs under Deno in production and Node in
 * the suite.
 */

/** Crockford's base-32: no I, L, O or U. 32 symbols, so `byte & 31` is exactly uniform. */
const INITIAL_PASSWORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const INITIAL_PASSWORD_SYMBOLS = 16;
const GROUP_LENGTH = 4;

/** `XXXX-XXXX-XXXX-XXXX`, for a test that must recognise one without holding one. */
export const INITIAL_PASSWORD_SHAPE = /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){3}$/;

type RandomSource = (bytes: Uint8Array) => Uint8Array;

const platformRandom: RandomSource = (bytes) => globalThis.crypto.getRandomValues(bytes);

export function generateInitialPassword(random: RandomSource = platformRandom): string {
  const bytes = random(new Uint8Array(INITIAL_PASSWORD_SYMBOLS));
  let password = '';
  for (const byte of bytes) password += INITIAL_PASSWORD_ALPHABET[byte & 31];
  return password.match(new RegExp(`.{1,${String(GROUP_LENGTH)}}`, 'g'))?.join('-') ?? password;
}
