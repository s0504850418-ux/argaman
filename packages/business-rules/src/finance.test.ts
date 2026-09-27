import { describe, expect, it } from 'vitest';

import type { MoneyString } from '@argaman/shared-types';

import {
  balanceDirection,
  creditCeiling,
  grossTotal,
  isCompensationDue,
  isFullSettlement,
  outstandingBalance,
  settlementAmount,
  splitBalances,
  vatFor,
} from './finance.ts';
import { assessOverage, impliedHourlyRate, workedMinutes } from './overage.ts';
import { DEFAULT_SERVICE_WINDOW, sosArrivalCommitment } from './service-window.ts';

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

describe('a balance, owed or in credit (release-gates round, 2026-09-27)', () => {
  it('reads a negative balance as a credit, with the amount unsigned', () => {
    // Staging: "מאפיית הבוקר — טלביה" owes 1,475.00 with VAT and holds
    // 100,099.00 of credits (the 99,999 issued before DECISIONS.md §31, and
    // 100 more) — a balance of -98,624.00.
    expect(balanceDirection('-98624.00')).toEqual({ inCredit: true, amount: '98624.00' });
  });

  it('reads a positive balance as owed, and zero as nothing either way', () => {
    expect(balanceDirection('3776.00')).toEqual({ inCredit: false, amount: '3776.00' });
    expect(balanceDirection('0.00')).toEqual({ inCredit: false, amount: '0.00' });
  });

  it('sums the debts without the credits, and the credits apart', () => {
    // One site in credit, three owing, one settled: the owed total is what the
    // three owe, not reduced by the credit next door.
    expect(splitBalances(['-98624.00', '77.00', '1003.00', '3776.00', '0.00'])).toEqual({
      owedTotal: '4856.00',
      owedCount: 3,
      creditTotal: '98624.00',
      creditCount: 1,
    });
  });

  it('is zero both ways for no sites', () => {
    expect(splitBalances([])).toEqual({
      owedTotal: '0.00',
      owedCount: 0,
      creditTotal: '0.00',
      creditCount: 0,
    });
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

  it('targets arrival three hours after a request opened inside the window', () => {
    // A Tuesday, 08:00 in Jerusalem: inside the default window.
    expect(
      sosArrivalCommitment(requestedAt, DEFAULT_SERVICE_WINDOW).arrivalTarget.toISOString(),
    ).toBe('2026-03-10T09:00:00.000Z');
  });

  it('owes no compensation for a late arrival still inside the fourth hour', () => {
    // Past the SLA but before the fourth hour: late, not yet compensated.
    expect(
      isCompensationDue({
        commitmentStartsAt: requestedAt,
        technicianArrivedAt: new Date('2026-03-10T09:30:00Z'),
        now: new Date('2026-03-10T09:30:00Z'),
      }),
    ).toBe(false);
  });

  it('owes compensation from the fourth hour onward', () => {
    expect(
      isCompensationDue({
        commitmentStartsAt: requestedAt,
        technicianArrivedAt: new Date('2026-03-10T10:00:00Z'),
        now: new Date('2026-03-10T10:00:00Z'),
      }),
    ).toBe(true);
  });

  it('counts a technician who has not arrived yet against the clock', () => {
    expect(
      isCompensationDue({
        commitmentStartsAt: requestedAt,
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
