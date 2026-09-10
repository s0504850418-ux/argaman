/**
 * Delivery retry.
 *
 * Doc 2 section 19.13 requires, for every external channel, a timeout, a retry
 * policy with backoff, deduplication and a way to behave when the provider is
 * down. It requires those mechanisms and names no numbers for any of them, so
 * the constants here are an implementation choice rather than a business rule
 * — and they are gathered in one pure module precisely so that changing one is
 * a visible decision rather than an edit buried in a worker.
 *
 * What the numbers are chosen against: the notifications this system sends are
 * operational rather than conversational. "A technician is on the way" is
 * worth retrying for an hour and worthless the next morning, so the schedule
 * climbs quickly and then stops, rather than trickling on for a day.
 *
 * Nothing here decides *whether* to notify anybody. Who is told what, and on
 * which channel, is decided by the business operation that queued the delivery
 * and is not revisited by any retry.
 */

/** The first attempt plus four retries. */
export const MAX_DELIVERY_ATTEMPTS = 5;

/** Seconds to wait before retry n, indexed from the first failure. */
export const RETRY_BACKOFF_SECONDS = [60, 300, 900, 3600] as const;

/**
 * How long a claimed delivery stays claimed.
 *
 * A worker that dies mid-send leaves its row claimed; the lease is what
 * eventually gives it back. Comfortably longer than the send timeout, so a
 * slow provider never causes two workers to send the same message at once.
 */
export const DELIVERY_LEASE_SECONDS = 300;

/** How long one send may take before it counts as a failure. */
export const SEND_TIMEOUT_MS = 10_000;

/**
 * Consecutive failures on one channel before the rest of a run's rows for that
 * channel are left alone.
 *
 * The "provider is down" case: without this, one dead provider spends the
 * whole run timing out, and the channels that are working wait behind it.
 */
export const CHANNEL_FAILURE_CUTOFF = 3;

export interface RetryPlan {
  /** The attempt count after this failure. */
  retryCount: number;
  /** When the delivery becomes due again, or null when it never does. */
  nextRetryAt: Date | null;
  /** True once the attempts are spent and nobody will try again. */
  exhausted: boolean;
}

/**
 * What happens after a failed attempt.
 *
 * An exhausted delivery keeps its `failed` status and loses its retry time, so
 * it stays visible as something that never arrived rather than disappearing or
 * being retried forever. Doc 2 section 19.12 asks for exactly that: notification
 * failures the team can see.
 */
export function planRetry(previousRetryCount: number, at: Date): RetryPlan {
  const retryCount = previousRetryCount + 1;
  const delay = RETRY_BACKOFF_SECONDS[retryCount - 1];

  if (retryCount >= MAX_DELIVERY_ATTEMPTS || delay === undefined) {
    return { retryCount, nextRetryAt: null, exhausted: true };
  }

  return {
    retryCount,
    nextRetryAt: new Date(at.getTime() + delay * 1000),
    exhausted: false,
  };
}

/** When a delivery claimed now stops being claimed. */
export function leaseUntil(at: Date): Date {
  return new Date(at.getTime() + DELIVERY_LEASE_SECONDS * 1000);
}
