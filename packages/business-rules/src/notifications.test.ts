import { describe, expect, it } from 'vitest';

import {
  DELIVERY_LEASE_SECONDS,
  MAX_DELIVERY_ATTEMPTS,
  RETRY_BACKOFF_SECONDS,
  leaseUntil,
  planRetry,
} from './notifications.ts';

const AT = new Date('2026-03-01T10:00:00.000Z');

describe('planRetry', () => {
  it('waits a minute after the first failure', () => {
    const plan = planRetry(0, AT);

    expect(plan.retryCount).toBe(1);
    expect(plan.nextRetryAt?.toISOString()).toBe('2026-03-01T10:01:00.000Z');
    expect(plan.exhausted).toBe(false);
  });

  it('backs off further each time', () => {
    const delays = [0, 1, 2, 3].map((previous) => {
      const plan = planRetry(previous, AT);
      return (plan.nextRetryAt!.getTime() - AT.getTime()) / 1000;
    });

    expect(delays).toEqual([...RETRY_BACKOFF_SECONDS]);
    // Strictly increasing, or a "backoff" would be a fixed interval by another
    // name.
    expect([...delays].sort((a, b) => a - b)).toEqual(delays);
  });

  it('gives up after the last attempt', () => {
    const plan = planRetry(MAX_DELIVERY_ATTEMPTS - 1, AT);

    expect(plan.retryCount).toBe(MAX_DELIVERY_ATTEMPTS);
    // No retry time, so the row stays failed and visible rather than being
    // tried forever or quietly dropped.
    expect(plan.nextRetryAt).toBeNull();
    expect(plan.exhausted).toBe(true);
  });

  it('stays exhausted for a count past the end', () => {
    const plan = planRetry(MAX_DELIVERY_ATTEMPTS + 4, AT);

    expect(plan.exhausted).toBe(true);
    expect(plan.nextRetryAt).toBeNull();
  });

  it('counts attempts rather than time', () => {
    // The same failure at a different hour produces the same attempt number.
    expect(planRetry(2, new Date('2026-07-04T23:59:59.000Z')).retryCount).toBe(3);
  });
});

describe('leaseUntil', () => {
  it('holds a claimed delivery for the lease', () => {
    expect((leaseUntil(AT).getTime() - AT.getTime()) / 1000).toBe(DELIVERY_LEASE_SECONDS);
  });

  it('outlasts the longest thing a send can take', () => {
    // Otherwise a slow provider could have two workers sending at once.
    expect(DELIVERY_LEASE_SECONDS * 1000).toBeGreaterThan(10_000);
  });
});
