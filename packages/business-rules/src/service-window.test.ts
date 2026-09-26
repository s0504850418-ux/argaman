import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SERVICE_SCHEDULE,
  DEFAULT_SERVICE_WINDOW,
  serviceWindowOf,
  sosArrivalCommitment,
  sosCommitmentStart,
  withinServiceWindow,
} from './service-window.ts';
import type { ServiceDay, ServiceWindow } from './service-window.ts';

/**
 * DECISIONS.md sections 37-38: the commitment starts when the call is opened
 * if that is inside the site's window, otherwise when the window next opens.
 * March 2026 is winter time in Jerusalem (UTC+2) until Friday 27 March.
 */
const iso = (value: string): Date => new Date(value);
const start = (openedAt: string, window: ServiceWindow = DEFAULT_SERVICE_WINDOW): string =>
  sosCommitmentStart(iso(openedAt), window).toISOString();

describe('the default service window: Sunday to Thursday, 07:00-21:00', () => {
  it('has Friday and Saturday closed and the five working days open', () => {
    expect(DEFAULT_SERVICE_SCHEDULE.map((day) => day !== null)).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it('starts the commitment at once inside the window', () => {
    // Tuesday 10:00 local.
    expect(start('2026-03-10T08:00:00.000Z')).toBe('2026-03-10T08:00:00.000Z');
  });

  it('starts a night call at 07:00 the next morning', () => {
    // Tuesday 22:00 local -> Wednesday 07:00 local.
    expect(start('2026-03-10T20:00:00.000Z')).toBe('2026-03-11T05:00:00.000Z');
  });

  it('carries a Thursday night call over Friday and Saturday to Sunday 07:00', () => {
    expect(start('2026-03-12T20:00:00.000Z')).toBe('2026-03-15T05:00:00.000Z');
  });

  it('starts a Friday call on Sunday: Argaman does not work on Friday', () => {
    // Friday 10:00 local.
    expect(start('2026-03-13T08:00:00.000Z')).toBe('2026-03-15T05:00:00.000Z');
  });

  it('starts a Saturday call on Sunday', () => {
    // Saturday 23:00 local.
    expect(start('2026-03-14T21:00:00.000Z')).toBe('2026-03-15T05:00:00.000Z');
  });

  it('treats 07:00 as open and 21:00 as closed', () => {
    // Sunday 06:59 local.
    expect(start('2026-03-15T04:59:00.000Z')).toBe('2026-03-15T05:00:00.000Z');
    // Sunday 21:00 local exactly -> Monday 07:00.
    expect(start('2026-03-15T19:00:00.000Z')).toBe('2026-03-16T05:00:00.000Z');
    expect(withinServiceWindow(iso('2026-03-15T05:00:00.000Z'), DEFAULT_SERVICE_WINDOW)).toBe(true);
    expect(withinServiceWindow(iso('2026-03-15T18:59:00.000Z'), DEFAULT_SERVICE_WINDOW)).toBe(true);
  });

  it('crosses the change to summer time on the wall clock', () => {
    // Thursday 26 March 22:00 (UTC+2) -> Sunday 29 March 07:00 (UTC+3).
    expect(start('2026-03-26T20:00:00.000Z')).toBe('2026-03-29T04:00:00.000Z');
  });

  it('puts the arrival commitment three hours after the start', () => {
    const commitment = sosArrivalCommitment(
      iso('2026-03-10T20:00:00.000Z'),
      DEFAULT_SERVICE_WINDOW,
    );
    expect(commitment.commitmentStart.toISOString()).toBe('2026-03-11T05:00:00.000Z');
    expect(commitment.arrivalTarget.toISOString()).toBe('2026-03-11T08:00:00.000Z');
    expect(commitment.openedInsideWindow).toBe(false);
  });
});

describe('a site with night coverage', () => {
  const nights = serviceWindowOf({ service_schedule: null, night_coverage: true });

  it('keeps the default days and serves them around the clock', () => {
    expect(nights.source).toBe('contract');
    // Tuesday 23:30 local: an ordinary call, not one waiting for the morning.
    expect(start('2026-03-10T21:30:00.000Z', nights)).toBe('2026-03-10T21:30:00.000Z');
    const commitment = sosArrivalCommitment(iso('2026-03-10T21:30:00.000Z'), nights);
    expect(commitment.openedInsideWindow).toBe(true);
    expect(commitment.arrivalTarget.toISOString()).toBe('2026-03-11T00:30:00.000Z');
  });

  it('still does not serve Friday', () => {
    // Friday 02:00 local -> Sunday 00:00 local.
    expect(start('2026-03-13T00:00:00.000Z', nights)).toBe('2026-03-14T22:00:00.000Z');
  });
});

describe("a contract's own weekly schedule", () => {
  const saturdayEvening: ServiceDay = { open: '20:00', close: '23:00' };
  const schedule = [...DEFAULT_SERVICE_SCHEDULE.slice(0, 6), saturdayEvening];
  const window = serviceWindowOf({ service_schedule: schedule, night_coverage: false });

  it('may open Saturday', () => {
    // Saturday 21:00 local.
    expect(start('2026-03-14T19:00:00.000Z', window)).toBe('2026-03-14T19:00:00.000Z');
    // Saturday 10:00 local -> Saturday 20:00 local.
    expect(start('2026-03-14T08:00:00.000Z', window)).toBe('2026-03-14T18:00:00.000Z');
  });

  it('never opens Friday, whatever the schedule says', () => {
    const friday: ServiceDay = { open: '07:00', close: '21:00' };
    const claimsFriday = serviceWindowOf({
      service_schedule: [...DEFAULT_SERVICE_SCHEDULE.slice(0, 5), friday, null],
      night_coverage: false,
    });
    expect(withinServiceWindow(iso('2026-03-13T08:00:00.000Z'), claimsFriday)).toBe(false);
  });

  it('falls back to the default when the terms set no schedule and no night coverage', () => {
    const empty = serviceWindowOf({ service_schedule: null, night_coverage: false });
    expect(start('2026-03-10T20:00:00.000Z', empty)).toBe('2026-03-11T05:00:00.000Z');
  });
});
