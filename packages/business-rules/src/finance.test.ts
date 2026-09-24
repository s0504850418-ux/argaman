import { describe, expect, it } from 'vitest';

import type { MoneyString } from '@argaman/shared-types';

import {
  creditCeiling,
  grossTotal,
  isCompensationDue,
  isFullSettlement,
  isPastArrivalSla,
  outstandingBalance,
  settlementAmount,
  sosArrivalTarget,
  vatFor,
} from './finance.ts';
import { assessOverage, impliedHourlyRate, workedMinutes } from './overage.ts';

describe('VAT', () => {
  it('computes 18% and adds it to the net', () => {
    expect(vatFor('1000.00')).toBe('180.00');
    expect(grossTotal('1000.00')).toBe('1180.00');
  });

  it('rounds to the agora rather than carrying a fraction', () => {
    expect(vatFor('99.99')).toBe('18.00');
    expect(vatFor('0.01')).toBe('0.00');
    expect(vatFor('0.03')).toBe('0.01');
  });
});

describe('outstanding balance', () => {
  const charges = [
    {
      amount: '1000.00' as MoneyString,
      vatAmount: '180.00' as MoneyString,
      status: 'unpaid' as const,
    },
    {
      amount: '500.00' as MoneyString,
      vatAmount: '90.00' as MoneyString,
      status: 'unpaid' as const,
    },
    { amount: '300.00' as MoneyString, vatAmount: '54.00' as MoneyString, status: 'paid' as const },
  ];

  it('counts unpaid charges including VAT and ignores paid ones', () => {
    expect(outstandingBalance({ charges, creditNotes: [] })).toBe('1770.00');
  });

  it('subtracts credits, which are stored as positive magnitudes', () => {
    expect(outstandingBalance({ charges, creditNotes: [{ amount: '270.00' }] })).toBe('1500.00');
  });

  it('can go negative when credits exceed what is owed', () => {
    // A credit larger than the balance is a real situation after a goodwill
    // waiver, and the reporting layer needs the true figure rather than a
    // clamped zero.
    expect(
      outstandingBalance({
        charges: [charges[0]!],
        creditNotes: [{ amount: '2000.00' }],
      }),
    ).toBe('-820.00');
  });

  it('is zero for a site with nothing outstanding', () => {
    expect(outstandingBalance({ charges: [], creditNotes: [] })).toBe('0.00');
  });
});

describe('payment settlement', () => {
  const charge = {
    amount: '1000.00' as MoneyString,
    vatAmount: '180.00' as MoneyString,
    status: 'unpaid' as const,
  };

  it('requires the gross amount, not the net', () => {
    expect(settlementAmount(charge)).toBe('1180.00');
    expect(isFullSettlement(charge, '1180.00')).toBe(true);
    expect(isFullSettlement(charge, '1000.00')).toBe(false);
  });

  it('rejects an amount an agora short', () => {
    expect(isFullSettlement(charge, '1179.99')).toBe(false);
  });

  it('rejects an overpayment too, since there is nowhere to record the excess', () => {
    expect(isFullSettlement(charge, '1200.00')).toBe(false);
  });
});

describe('SOS arrival SLA', () => {
  const requestedAt = new Date('2026-03-10T06:00:00Z');

  it('targets arrival three hours after the request', () => {
    expect(sosArrivalTarget(requestedAt).toISOString()).toBe('2026-03-10T09:00:00.000Z');
  });

  it('is not past the SLA before three hours have elapsed', () => {
    expect(isPastArrivalSla({ requestedAt, now: new Date('2026-03-10T08:30:00Z') })).toBe(false);
  });

  it('is past the SLA after three hours', () => {
    expect(isPastArrivalSla({ requestedAt, now: new Date('2026-03-10T09:30:00Z') })).toBe(true);
  });

  it('owes no compensation for a late arrival still inside the fourth hour', () => {
    // Past the SLA but before the fourth hour: late, not yet compensated.
    expect(
      isCompensationDue({
        requestedAt,
        technicianArrivedAt: new Date('2026-03-10T09:30:00Z'),
        now: new Date('2026-03-10T09:30:00Z'),
      }),
    ).toBe(false);
  });

  it('owes compensation from the fourth hour onward', () => {
    expect(
      isCompensationDue({
        requestedAt,
        technicianArrivedAt: new Date('2026-03-10T10:00:00Z'),
        now: new Date('2026-03-10T10:00:00Z'),
      }),
    ).toBe(true);
  });

  it('counts a technician who has not arrived yet against the clock', () => {
    expect(
      isCompensationDue({
        requestedAt,
        technicianArrivedAt: null,
        now: new Date('2026-03-10T11:00:00Z'),
      }),
    ).toBe(true);
  });
});

describe('overage tolerance', () => {
  it('treats running over by less than twenty minutes as normal variation', () => {
    const assessment = assessOverage({ plannedDurationMinutes: 180, actualDurationMinutes: 195 });
    expect(assessment.extraMinutes).toBe(15);
    expect(assessment.toleranceApplied).toBe(true);
    expect(assessment.billableMinutes).toBe(0);
  });

  it('treats exactly twenty minutes as still inside the tolerance', () => {
    const assessment = assessOverage({ plannedDurationMinutes: 180, actualDurationMinutes: 200 });
    expect(assessment.toleranceApplied).toBe(true);
  });

  it('bills the whole overage once the tolerance is exceeded', () => {
    // A threshold, not a free allowance: at 21 minutes all 21 are billable.
    const assessment = assessOverage({ plannedDurationMinutes: 180, actualDurationMinutes: 201 });
    expect(assessment.toleranceApplied).toBe(false);
    expect(assessment.billableMinutes).toBe(21);
  });

  it('reports no overage when the work finished early', () => {
    const assessment = assessOverage({ plannedDurationMinutes: 180, actualDurationMinutes: 120 });
    expect(assessment.extraMinutes).toBe(0);
    expect(assessment.toleranceApplied).toBe(true);
  });
});

describe('overage rate snapshot', () => {
  it('derives the hourly rate from what the customer was actually quoted', () => {
    expect(
      impliedHourlyRate({ estimatedExtraCost: '150.00' as MoneyString, estimatedExtraMinutes: 60 }),
    ).toBe('150.00');
    expect(
      impliedHourlyRate({ estimatedExtraCost: '75.00' as MoneyString, estimatedExtraMinutes: 30 }),
    ).toBe('150.00');
  });

  it('returns zero rather than dividing by zero minutes', () => {
    expect(
      impliedHourlyRate({ estimatedExtraCost: '150.00' as MoneyString, estimatedExtraMinutes: 0 }),
    ).toBe('0.00');
  });
});

describe('worked time', () => {
  it('excludes paused intervals', () => {
    const minutes = workedMinutes(
      [
        { startedAt: new Date('2026-03-10T06:00:00Z'), endedAt: new Date('2026-03-10T07:00:00Z') },
        { startedAt: new Date('2026-03-10T08:00:00Z'), endedAt: new Date('2026-03-10T09:30:00Z') },
      ],
      new Date('2026-03-10T12:00:00Z'),
    );
    // Two and a half hours worked across a one-hour break.
    expect(minutes).toBe(150);
  });

  it('counts an unclosed interval up to now, so a running clock is visible', () => {
    const minutes = workedMinutes(
      [{ startedAt: new Date('2026-03-10T06:00:00Z'), endedAt: null }],
      new Date('2026-03-10T07:45:00Z'),
    );
    expect(minutes).toBe(105);
  });

  it('is zero with no intervals', () => {
    expect(workedMinutes([], new Date())).toBe(0);
  });
});

describe('credit ceiling (DECISIONS.md section 31)', () => {
  const charge = { amount: '1000.00', vatAmount: '180.00', status: 'unpaid' as const };

  it('measures against the total with VAT, less what was already credited', () => {
    expect(creditCeiling({ charge, alreadyCredited: [], proposed: '1180.00' })).toEqual({
      exceeds: false,
      remaining: '1180.00',
      chargeTotal: '1180.00',
    });
    expect(creditCeiling({ charge, alreadyCredited: [], proposed: '1180.01' }).exceeds).toBe(true);
    expect(
      creditCeiling({ charge, alreadyCredited: ['1000.00', '100.00'], proposed: '80.01' }),
    ).toMatchObject({ exceeds: true, remaining: '80.00' });
  });

  it('reports a negative remainder when earlier credits already exceed the charge', () => {
    expect(creditCeiling({ charge, alreadyCredited: ['99999.00'], proposed: '0' }).remaining).toBe(
      '-98819.00',
    );
  });
});
