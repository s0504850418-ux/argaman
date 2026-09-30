/**
 * When was a checklist item really marked? (round 2c part ד.8)
 *
 * A technician fills a checklist in on a phone that may be offline, so the
 * honest time of the mark is the device's — but a device clock is a claim,
 * not a fact. The rule: the device's timestamp is used when it is plausible,
 * the server's clock otherwise, and "plausible" is exactly:
 *
 *   * it parses as an ISO instant,
 *   * it is not more than ten minutes in the future of the server's now
 *     (clock skew happens; time travel does not),
 *   * it is not older than thirty days (the offline queue holds days of
 *     work, not months — a year-old timestamp is a wrong clock).
 *
 * Pure and shared so the stamping the server writes and any client display
 * of the same judgement cannot drift apart.
 */

export const CLIENT_MARK_MAX_FUTURE_MINUTES = 10;
export const CLIENT_MARK_MAX_AGE_DAYS = 30;

/** Whether a device-supplied instant may be trusted as the mark's time. */
export function isPlausibleClientInstant(raw: string, now: Date): boolean {
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return false;
  const skewCeiling = now.getTime() + CLIENT_MARK_MAX_FUTURE_MINUTES * 60_000;
  const ageFloor = now.getTime() - CLIENT_MARK_MAX_AGE_DAYS * 24 * 3_600_000;
  return parsed <= skewCeiling && parsed >= ageFloor;
}

/**
 * The instant a mark is stamped with: the device's when present and
 * plausible, the server's otherwise.
 */
export function resolveMarkedAt(clientTimestamp: string | null | undefined, now: Date): Date {
  if (clientTimestamp != null && isPlausibleClientInstant(clientTimestamp, now)) {
    return new Date(Date.parse(clientTimestamp));
  }
  return now;
}
