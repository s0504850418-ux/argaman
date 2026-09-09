import * as Crypto from 'expo-crypto';

/**
 * The identifier a change is known by, from the moment it is made.
 *
 * OFFLINE_SYNC_SPEC.md section 3 has the device generate it, not the server:
 * a change made with no signal has to be identifiable before anything has
 * accepted it. The same value is the outbound queue's key and the
 * `Idempotency-Key` the request carries, so replaying a queued change is the
 * same operation rather than a second ticket.
 *
 * `expo-crypto` rather than `globalThis.crypto.randomUUID`, which React Native
 * does not guarantee. A collision here would merge two unrelated changes into
 * one, so the source of randomness is not left to the platform.
 */
export function newClientChangeId(): string {
  return Crypto.randomUUID();
}
