import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SERVICE_WINDOW,
  addDaysToIsoDate,
  advanceBillingPeriodFor,
  businessDate,
  businessLocalToInstant,
  businessMonthBounds,
  canCustomerCancelVisit,
  daysBetweenIsoDates,
  describeSosDuration,
  generateVisits,
  generationWindow,
  isoDateDayOfWeek,
  sosArrivalCommitment,
  sosBillableDuration,
  sosCallOutPrice,
  ticketCancellationDeadline,
  toBusinessLocal,
  vatFor,
  withinServiceWindow,
} from '@argaman/business-rules';
import type { ServiceWindow } from '@argaman/business-rules';
import { reminderSlot } from '@argaman/server-core';
import type { IsoDate } from '@argaman/shared-types';

/**
 * Israel's two clock changes of the coming year, with the clock injected.
 *
 *   * **Fall back** — Sunday 2026-10-25, 02:00 summer time (UTC+3) becomes
 *     01:00 winter time (UTC+2): 01:00-01:59 happens twice. The change is the
 *     instant 2026-10-24T23:00:00Z.
 *   * **Spring forward** — Friday 2027-03-26, 02:00 winter time becomes 03:00
 *     summer time: 02:00-02:59 never happens. The change is the instant
 *     2027-03-26T00:00:00Z.
 *
 * Nothing here reads the real clock. Every rule that turns an instant into a
 * business date, a wall-clock time into an instant, or two instants into a
 * duration is asked about the minutes either side of both changes. The
 * database-backed half (the SQL date boundaries, the reminder sweep, the
 * daily roll, the quota ledger and the audit log) is
 * `tests/integration/dst-transitions.test.ts`.
 */

const FALL_BACK_DAY = '2026-10-25' as IsoDate;
const SPRING_FORWARD_DAY = '2027-03-26' as IsoDate;

const at = (iso: string) => new Date(iso);
const wall = (instant: Date) => {
  const local = toBusinessLocal(instant);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${String(local.year)}-${pad(local.month)}-${pad(local.day)} ${pad(local.hour)}:${pad(local.minute)}`;
};

describe('the two changes, as the IANA database the runtime carries has them', () => {
  it('falls back at 23:00 UTC on 24 October 2026: 01:59 summer time, then 01:00 winter time', () => {
    expect(wall(at('2026-10-24T22:59:00Z'))).toBe('2026-10-25 01:59');
    expect(wall(at('2026-10-24T23:00:00Z'))).toBe('2026-10-25 01:00');
    expect(wall(at('2026-10-24T23:59:00Z'))).toBe('2026-10-25 01:59');
    expect(wall(at('2026-10-25T00:00:00Z'))).toBe('2026-10-25 02:00');
  });

  it('springs forward at 00:00 UTC on 26 March 2027: 01:59 winter time, then 03:00 summer time', () => {
    expect(wall(at('2027-03-25T23:59:00Z'))).toBe('2027-03-26 01:59');
    expect(wall(at('2027-03-26T00:00:00Z'))).toBe('2027-03-26 03:00');
  });

  it('puts the spring change on a Friday and the autumn one on a Sunday', () => {
    // Which matters below: the Friday is closed to all work, the Sunday is a
    // working day whose window opens at 07:00.
    expect(isoDateDayOfWeek(SPRING_FORWARD_DAY)).toBe(5);
    expect(isoDateDayOfWeek(FALL_BACK_DAY)).toBe(0);
  });
});

describe('businessDate at and around both changes', () => {
  it('turns the day at Jerusalem midnight on each side of each change', () => {
    // Summer time: midnight is 21:00 UTC.
    expect(businessDate(at('2026-10-24T20:59:59Z'))).toBe('2026-10-24');
    expect(businessDate(at('2026-10-24T21:00:00Z'))).toBe('2026-10-25');
    // Through both 01:30s of the repeated hour, still the 25th.
    expect(businessDate(at('2026-10-24T22:30:00Z'))).toBe('2026-10-25');
    expect(businessDate(at('2026-10-24T23:30:00Z'))).toBe('2026-10-25');
    // Winter time from here: the next midnight is 22:00 UTC, a 25-hour day.
    expect(businessDate(at('2026-10-25T21:59:59Z'))).toBe('2026-10-25');
    expect(businessDate(at('2026-10-25T22:00:00Z'))).toBe('2026-10-26');

    // Winter time: midnight is 22:00 UTC.
    expect(businessDate(at('2027-03-25T21:59:59Z'))).toBe('2027-03-25');
    expect(businessDate(at('2027-03-25T22:00:00Z'))).toBe('2027-03-26');
    expect(businessDate(at('2027-03-26T00:00:00Z'))).toBe('2027-03-26');
    // Summer time from here: the next midnight is 21:00 UTC, a 23-hour day.
    expect(businessDate(at('2027-03-26T20:59:59Z'))).toBe('2027-03-26');
    expect(businessDate(at('2027-03-26T21:00:00Z'))).toBe('2027-03-27');
  });

  it('never goes backwards and never skips a date, minute by minute across both nights', () => {
    for (const [fromIso, toIso] of [
      ['2026-10-24T18:00:00Z', '2026-10-26T00:00:00Z'],
      ['2027-03-25T18:00:00Z', '2027-03-27T00:00:00Z'],
    ] as const) {
      let previous = businessDate(at(fromIso));
      for (let t = at(fromIso).getTime(); t <= at(toIso).getTime(); t += 60_000) {
        const date = businessDate(new Date(t));
        expect(daysBetweenIsoDates(previous, date)).toBeGreaterThanOrEqual(0);
        expect(daysBetweenIsoDates(previous, date)).toBeLessThanOrEqual(1);
        previous = date;
      }
    }
  });
});

describe('businessLocalToInstant: a repeated time is its first occurrence, a skipped one moves forward', () => {
  it('reads 01:00-01:59 on 25 October 2026 as the first, summer-time occurrence', () => {
    expect(businessLocalToInstant(FALL_BACK_DAY, 1, 0).toISOString()).toBe(
      '2026-10-24T22:00:00.000Z',
    );
    expect(businessLocalToInstant(FALL_BACK_DAY, 1, 30).toISOString()).toBe(
      '2026-10-24T22:30:00.000Z',
    );
    expect(businessLocalToInstant(FALL_BACK_DAY, 1, 59, 59).toISOString()).toBe(
      '2026-10-24T22:59:59.000Z',
    );
  });

  it('reads the unambiguous times either side of the repeated hour at their one instant', () => {
    expect(businessLocalToInstant(FALL_BACK_DAY, 0, 0).toISOString()).toBe(
      '2026-10-24T21:00:00.000Z',
    );
    expect(businessLocalToInstant(FALL_BACK_DAY, 0, 30).toISOString()).toBe(
      '2026-10-24T21:30:00.000Z',
    );
    expect(businessLocalToInstant(FALL_BACK_DAY, 2, 0).toISOString()).toBe(
      '2026-10-25T00:00:00.000Z',
    );
    expect(businessLocalToInstant(FALL_BACK_DAY, 3, 30).toISOString()).toBe(
      '2026-10-25T01:30:00.000Z',
    );
  });

  it('moves 02:00-02:59 on 26 March 2027, which never happens, forward by the hour skipped', () => {
    // Read with the winter offset in force before the gap: 02:30 + 2h back
    // is 00:30 UTC, which the clock shows as 03:30 summer time.
    expect(businessLocalToInstant(SPRING_FORWARD_DAY, 2, 0).toISOString()).toBe(
      '2027-03-26T00:00:00.000Z',
    );
    expect(businessLocalToInstant(SPRING_FORWARD_DAY, 2, 30).toISOString()).toBe(
      '2027-03-26T00:30:00.000Z',
    );
    expect(wall(businessLocalToInstant(SPRING_FORWARD_DAY, 2, 30))).toBe('2027-03-26 03:30');
    // Either side of the gap, the one instant each.
    expect(businessLocalToInstant(SPRING_FORWARD_DAY, 1, 59).toISOString()).toBe(
      '2027-03-25T23:59:00.000Z',
    );
    expect(businessLocalToInstant(SPRING_FORWARD_DAY, 3, 0).toISOString()).toBe(
      '2027-03-26T00:00:00.000Z',
    );
  });

  it('round-trips every minute of both days that exists, and rises with the wall clock', () => {
    for (const day of [
      FALL_BACK_DAY,
      SPRING_FORWARD_DAY,
      '2026-10-24',
      '2027-03-27',
    ] as IsoDate[]) {
      let previous = -Infinity;
      for (let minuteOfDay = 0; minuteOfDay < 24 * 60; minuteOfDay += 1) {
        const hour = Math.floor(minuteOfDay / 60);
        const minute = minuteOfDay % 60;
        const instant = businessLocalToInstant(day, hour, minute);
        const skipped = day === SPRING_FORWARD_DAY && hour === 2;
        if (!skipped) {
          const local = toBusinessLocal(instant);
          expect([businessDate(instant), local.hour, local.minute]).toEqual([day, hour, minute]);
          expect(instant.getTime()).toBeGreaterThan(previous);
          previous = instant.getTime();
        }
      }
    }
  });
});

describe('an emergency call on either night is billed for the real time on site', () => {
  const RATE = '300.00';

  it('arrive 00:30, leave 03:30 on the fall-back night: four real hours, 1,200 before VAT', () => {
    const arrivedAt = businessLocalToInstant(FALL_BACK_DAY, 0, 30);
    const departedAt = businessLocalToInstant(FALL_BACK_DAY, 3, 30);
    const durationMs = sosBillableDuration({ arrivedAt, departedAt })!;

    expect(durationMs).toBe(4 * 3_600_000);
    expect(describeSosDuration(durationMs)).toBe('240 דקות');
    const price = sosCallOutPrice({ durationMs, rate: RATE });
    // 300 covers the first hour, 3 more hours × 300: 1,200.00; VAT 216.00.
    expect(price).toMatchObject({ ok: true, amount: '1200.00', extraAmount: '900.00' });
    expect(vatFor('1200.00')).toBe('216.00');
  });

  it('arrive 00:30, leave 03:30 on the spring-forward night: two real hours, 600 before VAT', () => {
    const arrivedAt = businessLocalToInstant(SPRING_FORWARD_DAY, 0, 30);
    const departedAt = businessLocalToInstant(SPRING_FORWARD_DAY, 3, 30);
    const durationMs = sosBillableDuration({ arrivedAt, departedAt })!;

    expect(durationMs).toBe(2 * 3_600_000);
    const price = sosCallOutPrice({ durationMs, rate: RATE });
    expect(price).toMatchObject({ ok: true, amount: '600.00', extraAmount: '300.00' });
    expect(vatFor('600.00')).toBe('108.00');
  });

  it('bills a departure typed as 01:30 on the fall-back night from its first occurrence', () => {
    // Management types a departure only for a call closed without one
    // (DECISIONS.md section 39). Arrived 00:30; "01:30" is the first 01:30:
    // one real hour, the call-out fee alone. Read as the second 01:30 it
    // would have been two hours, 600 — an hour that may never have been worked.
    const arrivedAt = businessLocalToInstant(FALL_BACK_DAY, 0, 30);
    const departedAt = businessLocalToInstant(FALL_BACK_DAY, 1, 30);
    const durationMs = sosBillableDuration({ arrivedAt, departedAt })!;
    expect(durationMs).toBe(3_600_000);
    expect(sosCallOutPrice({ durationMs, rate: RATE })).toMatchObject({ amount: '300.00' });
  });
});

describe('SOS reminders across the repeated hour', () => {
  it('slots by real minutes: every five, none twice, none skipped, while the clock reads 01:xx twice', () => {
    // Waiting since 01:50 summer time on 25 October; swept every minute for
    // two real hours, through 01:00-01:59 a second time.
    const since = at('2026-10-24T22:50:00Z');
    const slotsSeen: number[] = [];
    for (let minute = 0; minute <= 120; minute += 1) {
      const slot = reminderSlot(since, new Date(since.getTime() + minute * 60_000));
      if (slot !== null && slotsSeen[slotsSeen.length - 1] !== slot) slotsSeen.push(slot);
    }
    expect(slotsSeen).toEqual(Array.from({ length: 24 }, (_, index) => (index + 1) * 5));
    // The slot at 01:05 winter time is minute 15, not minute 5 again.
    expect(wall(at('2026-10-24T23:05:00Z'))).toBe('2026-10-25 01:05');
    expect(reminderSlot(since, at('2026-10-24T23:05:00Z'))).toBe(15);
  });

  it('slots by real minutes across the skipped hour: 01:55 to 03:05 is fifteen minutes, not seventy', () => {
    const since = at('2027-03-25T23:50:00Z'); // 01:50 winter time
    expect(wall(at('2027-03-26T00:05:00Z'))).toBe('2027-03-26 03:05');
    expect(reminderSlot(since, at('2027-03-26T00:05:00Z'))).toBe(15);
  });
});

describe('service windows and the arrival commitment on both days', () => {
  const nightCoverage: ServiceWindow = { ...DEFAULT_SERVICE_WINDOW, nightCoverage: true };

  it('opens the default window on Sunday 25 October at 07:00 winter time, 05:00 UTC', () => {
    expect(withinServiceWindow(at('2026-10-25T04:59:00Z'), DEFAULT_SERVICE_WINDOW)).toBe(false);
    expect(withinServiceWindow(at('2026-10-25T05:00:00Z'), DEFAULT_SERVICE_WINDOW)).toBe(true);
    // A week earlier, in summer time, 07:00 was 04:00 UTC.
    expect(withinServiceWindow(at('2026-10-18T04:00:00Z'), DEFAULT_SERVICE_WINDOW)).toBe(true);
    // 21:00 closes it on both sides of the change.
    expect(withinServiceWindow(at('2026-10-25T18:59:00Z'), DEFAULT_SERVICE_WINDOW)).toBe(true);
    expect(withinServiceWindow(at('2026-10-25T19:00:00Z'), DEFAULT_SERVICE_WINDOW)).toBe(false);
  });

  it('starts the commitment of a call opened Saturday night at Sunday 07:00, three real hours to arrive', () => {
    const openedAt = at('2026-10-24T19:00:00Z'); // Saturday 22:00 summer time
    const commitment = sosArrivalCommitment(openedAt, DEFAULT_SERVICE_WINDOW);
    expect(commitment.commitmentStart.toISOString()).toBe('2026-10-25T05:00:00.000Z');
    expect(commitment.arrivalTarget.toISOString()).toBe('2026-10-25T08:00:00.000Z');
    expect(commitment.openedInsideWindow).toBe(false);
  });

  it('keeps a call opened in the repeated hour at a night-covered site inside its window', () => {
    for (const openedAt of [at('2026-10-24T22:30:00Z'), at('2026-10-24T23:30:00Z')]) {
      const commitment = sosArrivalCommitment(openedAt, nightCoverage);
      expect(commitment.openedInsideWindow).toBe(true);
      // Three real hours, whatever the wall clock says in between.
      expect(commitment.arrivalTarget.getTime() - openedAt.getTime()).toBe(3 * 3_600_000);
    }
  });

  it('keeps Friday 26 March 2027 closed, and opens next on Sunday at 07:00 summer time', () => {
    const openedAt = at('2027-03-26T07:00:00Z'); // Friday 10:00 summer time
    expect(withinServiceWindow(openedAt, DEFAULT_SERVICE_WINDOW)).toBe(false);
    expect(withinServiceWindow(openedAt, nightCoverage)).toBe(false);
    const commitment = sosArrivalCommitment(openedAt, DEFAULT_SERVICE_WINDOW);
    expect(commitment.commitmentStart.toISOString()).toBe('2027-03-28T04:00:00.000Z');
  });
});

describe('the daily visit roll and the visit windows', () => {
  it('rolls from a new business date on every UTC 01:00 run, none twice, none skipped', () => {
    // The maintenance job is `0 1 * * *` in pg_cron, whose timezone is GMT on
    // Staging: 03:00 or 04:00 in Jerusalem, never inside either changing hour.
    const runs = [
      '2026-10-24T01:00:00Z',
      '2026-10-25T01:00:00Z',
      '2026-10-26T01:00:00Z',
      '2027-03-25T01:00:00Z',
      '2027-03-26T01:00:00Z',
      '2027-03-27T01:00:00Z',
    ].map((iso) => generationWindow(at(iso)).from);
    expect(runs).toEqual([
      '2026-10-24',
      '2026-10-25',
      '2026-10-26',
      '2027-03-25',
      '2027-03-26',
      '2027-03-27',
    ]);
    expect(generationWindow(at('2026-10-25T01:00:00Z')).to).toBe('2027-04-25');
  });

  it('gives both 01:00s of the repeated hour the same window, so a second run there is a no-op', () => {
    expect(generationWindow(at('2026-10-24T22:00:00Z'))).toEqual(
      generationWindow(at('2026-10-24T23:00:00Z')),
    );
  });

  it('generates a weekly Sunday visit on each Sunday across the change, once each', () => {
    const visits = generateVisits({
      pattern: {
        frequency: 'weekly',
        dayOfWeek: 0,
        anchorDate: '2026-10-04' as IsoDate,
        intervalDays: null,
        startTimeLocal: '09:00',
        durationMinutes: 180,
        active: true,
      },
      from: '2026-10-11' as IsoDate,
      to: '2026-11-08' as IsoDate,
    });
    expect(visits.map((visit) => visit.scheduledDate)).toEqual([
      '2026-10-11',
      '2026-10-18',
      '2026-10-25',
      '2026-11-01',
      '2026-11-08',
    ]);
    // 09:00 is a wall-clock time: 06:00 UTC before the change, 07:00 after.
    expect(businessLocalToInstant('2026-10-18' as IsoDate, 9).toISOString()).toBe(
      '2026-10-18T06:00:00.000Z',
    );
    expect(businessLocalToInstant('2026-10-25' as IsoDate, 9).toISOString()).toBe(
      '2026-10-25T07:00:00.000Z',
    );
  });

  it('counts cancellation windows in calendar days and wall-clock hours across the change', () => {
    // A visit on Monday 26 October: the ticket cutoff is 16:00 on Sunday the
    // 25th, winter time, 14:00 UTC; a week earlier it was 13:00 UTC.
    expect(ticketCancellationDeadline('2026-10-26' as IsoDate).toISOString()).toBe(
      '2026-10-25T14:00:00.000Z',
    );
    expect(ticketCancellationDeadline('2026-10-19' as IsoDate).toISOString()).toBe(
      '2026-10-18T13:00:00.000Z',
    );
    // Seven calendar days ahead, not 7 × 24 hours: from 00:30 on the 25th,
    // 1 November is seven days away although only 7 × 24 + 1 hours pass.
    expect(
      canCustomerCancelVisit({
        scheduledDate: '2026-11-01' as IsoDate,
        now: businessLocalToInstant(FALL_BACK_DAY, 0, 30),
      }).ok,
    ).toBe(true);
  });
});

describe('months, billing periods and dates near the changes', () => {
  it('turns the month at Jerusalem midnight on either offset', () => {
    // 00:30 on 1 November is winter time: 22:30 UTC on 31 October.
    expect(businessMonthBounds(at('2026-10-31T22:30:00Z')).from).toBe('2026-11-01');
    expect(businessMonthBounds(at('2026-10-31T21:30:00Z')).from).toBe('2026-10-01');
    expect(advanceBillingPeriodFor(businessDate(at('2026-10-31T22:30:00Z')))).toEqual({
      start: '2026-11-01',
      end: '2026-11-30',
    });
    // 00:30 on 1 April is summer time: 21:30 UTC on 31 March.
    expect(businessMonthBounds(at('2027-03-31T21:30:00Z')).from).toBe('2027-04-01');
    expect(businessMonthBounds(at('2027-03-31T20:30:00Z')).from).toBe('2027-03-01');
  });

  it('adds and counts business dates across the change without an hour leaking into a day', () => {
    expect(addDaysToIsoDate(FALL_BACK_DAY, 1)).toBe('2026-10-26');
    expect(addDaysToIsoDate(SPRING_FORWARD_DAY, -1)).toBe('2027-03-25');
    expect(daysBetweenIsoDates('2026-10-24' as IsoDate, '2026-10-26' as IsoDate)).toBe(2);
    expect(daysBetweenIsoDates('2027-03-25' as IsoDate, '2027-03-27' as IsoDate)).toBe(2);
  });
});
