/**
 * Retry pacing, per Doc 2 §19.13 and OFFLINE_SYNC_SPEC.md §4.6.
 *
 * A technician driving between two sites passes in and out of coverage
 * repeatedly. Retrying flat out drains a battery that has to last a shift and
 * hammers the API with requests that cannot succeed; retrying too slowly means
 * their morning's work is still on the phone at lunchtime.
 *
 * Exponential with a ceiling, plus jitter — without it, a whole team coming
 * back into coverage at the same site retries in lockstep.
 */

export const FIRST_RETRY_DELAY_MS = 5_000;
export const MAX_RETRY_DELAY_MS = 15 * 60 * 1000;

/**
 * How long after `attempts` failures before the next try.
 *
 * `random` is injected so the pacing can be asserted exactly; a test that has
 * to tolerate jitter cannot tell a wrong exponent from an unlucky roll.
 */
export function retryDelayMs(attempts: number, random: () => number = Math.random): number {
  const exponent = Math.max(0, attempts - 1);
  const base = Math.min(FIRST_RETRY_DELAY_MS * 2 ** exponent, MAX_RETRY_DELAY_MS);
  // Up to a quarter of the delay, added rather than subtracted, so a retry is
  // never sooner than the policy says.
  return Math.round(base + base * 0.25 * random());
}

export function nextAttemptAt(
  now: Date,
  attempts: number,
  random: () => number = Math.random,
): string {
  return new Date(now.getTime() + retryDelayMs(attempts, random)).toISOString();
}

/** Whether an item held back by backoff is due again. */
export function isDue(item: { nextAttemptAt: string | null }, now: Date): boolean {
  if (item.nextAttemptAt === null) return true;
  const due = Date.parse(item.nextAttemptAt);
  return Number.isNaN(due) || due <= now.getTime();
}
