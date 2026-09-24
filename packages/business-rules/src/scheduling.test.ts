import { describe, expect, it } from 'vitest';

import type { IsoDate } from '@argaman/shared-types';

import {
  generateMonthlyVisits,
  generateVisits,
  generationWindow,
  guaranteedVisitsForMonth,
  isRewritableByPlanChange,
  monthlyVisitDates,
} from './scheduling.ts';
import type { RecurringPattern } from './scheduling.ts';

const weekly: RecurringPattern = {
  frequency: 'weekly',
  // Monday.
  dayOfWeek: 1,
  anchorDate: '2026-03-02' as IsoDate,
  intervalDays: null,
  startTimeLocal: '08:00',
  durationMinutes: 180,
  active: true,
};

describe('weekly generation', () => {
  it('produces one visit a week on the pattern day', () => {
    const visits = generateVisits({
      pattern: weekly,
      from: '2026-03-01' as IsoDate,
      to: '2026-03-31' as IsoDate,
    });
    expect(visits.map((visit) => visit.scheduledDate)).toEqual([
      '2026-03-02',
      '2026-03-09',
      '2026-03-16',
      '2026-03-23',
      '2026-03-30',
    ]);
  });

  it('carries the pattern time and duration onto each visit', () => {
    const [first] = generateVisits({
      pattern: weekly,
      from: '2026-03-01' as IsoDate,
      to: '2026-03-09' as IsoDate,
    });
    expect(first).toEqual({
      scheduledDate: '2026-03-02',
      scheduledStartTime: '08:00',
      plannedDurationMinutes: 180,
    });
  });

  it('starts from the anchor sequence however late generation begins', () => {
    // Counting from "today" instead of the anchor would put the first visit on
    // 2026-03-18, a Wednesday, and shift the whole schedule.
    const visits = generateVisits({
      pattern: weekly,
      from: '2026-03-18' as IsoDate,
      to: '2026-04-07' as IsoDate,
    });
    expect(visits.map((visit) => visit.scheduledDate)).toEqual([
      '2026-03-23',
      '2026-03-30',
      '2026-04-06',
    ]);
  });

  it('lands on the pattern day even when the anchor is a different weekday', () => {
    const visits = generateVisits({
      pattern: { ...weekly, anchorDate: '2026-03-04' as IsoDate },
      from: '2026-03-01' as IsoDate,
      to: '2026-03-20' as IsoDate,
    });
    // Anchored on a Wednesday, but the pattern says Monday.
    expect(visits.map((visit) => visit.scheduledDate)).toEqual(['2026-03-09', '2026-03-16']);
  });
});

describe('biweekly and custom cadences', () => {
  it('produces a visit every fourteen days', () => {
    const visits = generateVisits({
      pattern: { ...weekly, frequency: 'biweekly' },
      from: '2026-03-01' as IsoDate,
      to: '2026-04-30' as IsoDate,
    });
    expect(visits.map((visit) => visit.scheduledDate)).toEqual([
      '2026-03-02',
      '2026-03-16',
      '2026-03-30',
      '2026-04-13',
      '2026-04-27',
    ]);
  });

  it('keeps a biweekly schedule in phase when regenerated later', () => {
    const full = generateVisits({
      pattern: { ...weekly, frequency: 'biweekly' },
      from: '2026-03-01' as IsoDate,
      to: '2026-06-01' as IsoDate,
    }).map((visit) => visit.scheduledDate);

    const partial = generateVisits({
      pattern: { ...weekly, frequency: 'biweekly' },
      from: '2026-04-20' as IsoDate,
      to: '2026-06-01' as IsoDate,
    }).map((visit) => visit.scheduledDate);

    // Every date from the later run must already be in the earlier one; a
    // half-cycle drift would produce dates that are in neither.
    for (const date of partial) {
      expect(full).toContain(date);
    }
  });

  it('honours a custom interval', () => {
    const visits = generateVisits({
      pattern: { ...weekly, frequency: 'custom', intervalDays: 10 },
      from: '2026-03-01' as IsoDate,
      to: '2026-04-05' as IsoDate,
    });
    expect(visits.map((visit) => visit.scheduledDate)).toEqual([
      '2026-03-02',
      '2026-03-12',
      '2026-03-22',
      '2026-04-01',
    ]);
  });

  it('refuses a custom pattern with no interval rather than guessing one', () => {
    expect(() =>
      generateVisits({
        pattern: { ...weekly, frequency: 'custom', intervalDays: null },
        from: '2026-03-01' as IsoDate,
        to: '2026-04-01' as IsoDate,
      }),
    ).toThrow(/interval/);
  });
});

describe('idempotency', () => {
  it('skips dates that already exist', () => {
    const existing = ['2026-03-02', '2026-03-16'] as IsoDate[];
    const visits = generateVisits({
      pattern: weekly,
      from: '2026-03-01' as IsoDate,
      to: '2026-03-31' as IsoDate,
      existingDates: existing,
    });
    expect(visits.map((visit) => visit.scheduledDate)).toEqual([
      '2026-03-09',
      '2026-03-23',
      '2026-03-30',
    ]);
  });

  it('produces nothing on a second run over the same window', () => {
    const window = { from: '2026-03-01' as IsoDate, to: '2026-05-31' as IsoDate };
    const first = generateVisits({ pattern: weekly, ...window });
    const second = generateVisits({
      pattern: weekly,
      ...window,
      existingDates: first.map((visit) => visit.scheduledDate),
    });
    expect(second).toEqual([]);
  });

  it('produces nothing for an inactive pattern', () => {
    expect(
      generateVisits({
        pattern: { ...weekly, active: false },
        from: '2026-03-01' as IsoDate,
        to: '2026-12-01' as IsoDate,
      }),
    ).toEqual([]);
  });

  it('produces nothing when the window ends before it starts', () => {
    expect(
      generateVisits({
        pattern: weekly,
        from: '2026-05-01' as IsoDate,
        to: '2026-04-01' as IsoDate,
      }),
    ).toEqual([]);
  });
});

describe('the six-month horizon', () => {
  it('runs from today to six months out', () => {
    expect(generationWindow(new Date('2026-03-10T09:00:00Z'))).toEqual({
      from: '2026-03-10',
      to: '2026-09-10',
    });
  });

  it('produces about twenty-six visits for a weekly plan', () => {
    const window = generationWindow(new Date('2026-03-10T09:00:00Z'));
    const visits = generateVisits({ pattern: weekly, ...window });
    expect(visits.length).toBeGreaterThanOrEqual(26);
    expect(visits.length).toBeLessThanOrEqual(27);
  });
});

describe('what a plan change may rewrite', () => {
  const now = new Date('2026-03-10T09:00:00Z');

  it('rewrites a future scheduled visit', () => {
    expect(
      isRewritableByPlanChange({
        status: 'scheduled',
        scheduledDate: '2026-04-01' as IsoDate,
        now,
      }),
    ).toBe(true);
  });

  it('leaves today alone, because someone may already be on the way', () => {
    expect(
      isRewritableByPlanChange({
        status: 'scheduled',
        scheduledDate: '2026-03-10' as IsoDate,
        now,
      }),
    ).toBe(false);
  });

  it('never rewrites the past', () => {
    expect(
      isRewritableByPlanChange({
        status: 'scheduled',
        scheduledDate: '2026-03-01' as IsoDate,
        now,
      }),
    ).toBe(false);
  });

  it('never rewrites a completed, in-progress or cancelled visit', () => {
    for (const status of ['completed', 'in_progress', 'cancelled']) {
      expect(
        isRewritableByPlanChange({ status, scheduledDate: '2026-04-01' as IsoDate, now }),
      ).toBe(false);
    }
  });
});

describe('frozen plan visit floor', () => {
  it('returns the plan visits for a standard plan', () => {
    expect(
      guaranteedVisitsForMonth({
        planType: 'standard',
        visitsPerMonth: 4,
        minVisitsGuaranteed: null,
      }),
    ).toBe(4);
  });

  it('never drops a frozen plan below its guaranteed minimum', () => {
    expect(
      guaranteedVisitsForMonth({
        planType: 'frozen',
        visitsPerMonth: 1,
        minVisitsGuaranteed: 2,
      }),
    ).toBe(2);
  });

  it('keeps the higher figure when the plan already exceeds the minimum', () => {
    expect(
      guaranteedVisitsForMonth({
        planType: 'frozen',
        visitsPerMonth: 4,
        minVisitsGuaranteed: 2,
      }),
    ).toBe(4);
  });
});

/**
 * The monthly count is the basis (owner instruction, 2026-09-24). A cadence of
 * "every fourteen days" put visits on the 1st, 15th and 29th — three in a
 * month whose plan promised two.
 */
describe('the monthly count', () => {
  // Thursday. October 2026 has five Thursdays: 1, 8, 15, 22, 29.
  const thursday: RecurringPattern = {
    ...weekly,
    frequency: 'biweekly',
    dayOfWeek: 4,
    anchorDate: '2026-10-01' as IsoDate,
  };

  it('the old fourteen-day cadence gave three visits in a month of two', () => {
    const cadence = generateVisits({
      pattern: thursday,
      from: '2026-10-01' as IsoDate,
      to: '2026-10-31' as IsoDate,
    }).map((visit) => visit.scheduledDate);
    expect(cadence).toEqual(['2026-10-01', '2026-10-15', '2026-10-29']);
  });

  it('two a month are the 1st and 3rd occurrence of the weekday, never three', () => {
    expect(monthlyVisitDates({ pattern: thursday, month: '2026-10', visitsPerMonth: 2 })).toEqual([
      '2026-10-01',
      '2026-10-15',
    ]);
    // November has four Thursdays (5, 12, 19, 26): still the 1st and 3rd.
    expect(monthlyVisitDates({ pattern: thursday, month: '2026-11', visitsPerMonth: 2 })).toEqual([
      '2026-11-05',
      '2026-11-19',
    ]);
  });

  it('four a month are the first four occurrences, never a fifth', () => {
    expect(
      monthlyVisitDates({
        pattern: { ...thursday, frequency: 'weekly' },
        month: '2026-10',
        visitsPerMonth: 4,
      }),
    ).toEqual(['2026-10-01', '2026-10-08', '2026-10-15', '2026-10-22']);
  });

  it('gives exactly the count in every month of the six-month window', () => {
    for (const perMonth of [1, 2, 4]) {
      const visits = generateMonthlyVisits({
        pattern: thursday,
        visitsPerMonth: perMonth,
        from: '2026-10-01' as IsoDate,
        to: '2027-03-31' as IsoDate,
      });
      const counts = new Map<string, number>();
      for (const visit of visits) {
        const month = visit.scheduledDate.slice(0, 7);
        counts.set(month, (counts.get(month) ?? 0) + 1);
      }
      expect([...counts.values()]).toEqual(Array(6).fill(perMonth));
    }
  });

  it('counts visits already in the month, and adds nothing on a second run', () => {
    const existing = ['2026-10-06' as IsoDate];
    const first = generateMonthlyVisits({
      pattern: thursday,
      visitsPerMonth: 2,
      from: '2026-10-01' as IsoDate,
      to: '2026-10-31' as IsoDate,
      existingDates: existing,
    });
    expect(first.map((visit) => visit.scheduledDate)).toEqual(['2026-10-01']);

    const second = generateMonthlyVisits({
      pattern: thursday,
      visitsPerMonth: 2,
      from: '2026-10-01' as IsoDate,
      to: '2026-10-31' as IsoDate,
      existingDates: [...existing, ...first.map((visit) => visit.scheduledDate)],
    });
    expect(second).toEqual([]);
  });

  it('never fills a month in the past: a window starting mid-month adds only what is still ahead', () => {
    const visits = generateMonthlyVisits({
      pattern: thursday,
      visitsPerMonth: 2,
      from: '2026-10-20' as IsoDate,
      to: '2026-10-31' as IsoDate,
    });
    // The month's two dates are the 1st and the 15th, both behind the window.
    expect(visits).toEqual([]);
  });
});
