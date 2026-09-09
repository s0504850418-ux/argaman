import { describe, expect, it } from 'vitest';

import type { IsoDate, MoneyString } from '@argaman/shared-types';

import {
  buildPlanChange,
  checkNoticePeriod,
  checkPlanChange,
  defaultFreezeTerms,
  isDowngrade,
  planSnapshot,
  planVersionOn,
} from './plans.ts';
import type { PlanTerms, PlanVersion } from './plans.ts';

const NOW = new Date('2026-03-10T09:00:00Z');

const standard: PlanTerms = {
  planType: 'standard',
  visitsPerMonth: 4,
  hoursPerVisit: '3.00',
  monthlyPrice: '3200.00' as MoneyString,
  minVisitsGuaranteed: null,
};

const currentVersion: PlanVersion = {
  ...standard,
  validFrom: '2026-01-01' as IsoDate,
  validTo: null,
};

describe('upgrade only', () => {
  it('accepts more visits a month', () => {
    expect(isDowngrade(standard, { ...standard, visitsPerMonth: 8 })).toBe(false);
  });

  it('rejects fewer visits a month', () => {
    expect(isDowngrade(standard, { ...standard, visitsPerMonth: 2 })).toBe(true);
  });

  it('rejects shorter visits', () => {
    expect(isDowngrade(standard, { ...standard, hoursPerVisit: '2.00' })).toBe(true);
  });

  it('allows a discount at the same service level', () => {
    // The confirmed rule is about service, not price: the office may discount
    // without that counting as a downgrade.
    expect(isDowngrade(standard, { ...standard, monthlyPrice: '2900.00' as MoneyString })).toBe(
      false,
    );
  });

  it('treats a freeze as lateral rather than a downgrade', () => {
    const frozen: PlanTerms = {
      ...standard,
      planType: 'frozen',
      visitsPerMonth: 2,
      monthlyPrice: '1600.00' as MoneyString,
      minVisitsGuaranteed: 2,
    };
    expect(isDowngrade(standard, frozen)).toBe(false);
  });

  it('treats coming out of a freeze as allowed', () => {
    const frozen: PlanTerms = { ...standard, planType: 'frozen', minVisitsGuaranteed: 2 };
    expect(isDowngrade(frozen, standard)).toBe(false);
  });

  it('refuses a downgrade through the full check', () => {
    const result = checkPlanChange({
      current: currentVersion,
      proposed: { ...standard, visitsPerMonth: 2 },
      validFrom: '2026-06-01' as IsoDate,
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('PLAN_DOWNGRADE_NOT_PERMITTED');
  });
});

describe('thirty-day notice', () => {
  it('accepts a change taking effect more than thirty days out', () => {
    expect(
      checkNoticePeriod({
        proposed: standard,
        validFrom: '2026-05-01' as IsoDate,
        now: NOW,
      }).ok,
    ).toBe(true);
  });

  it('accepts exactly thirty days', () => {
    expect(
      checkNoticePeriod({
        proposed: standard,
        validFrom: '2026-04-09' as IsoDate,
        now: NOW,
      }).ok,
    ).toBe(true);
  });

  it('refuses twenty-nine days', () => {
    const result = checkNoticePeriod({
      proposed: standard,
      validFrom: '2026-04-08' as IsoDate,
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('PLAN_NOTICE_PERIOD_NOT_MET');
  });

  it('exempts a freeze, whose lead time is negotiated per customer', () => {
    expect(
      checkNoticePeriod({
        proposed: { ...standard, planType: 'frozen', minVisitsGuaranteed: 2 },
        validFrom: '2026-03-15' as IsoDate,
        now: NOW,
      }).ok,
    ).toBe(true);
  });

  it('imposes no notice period on a site’s first plan', () => {
    expect(
      checkPlanChange({
        current: null,
        proposed: standard,
        validFrom: '2026-03-10' as IsoDate,
        now: NOW,
      }).ok,
    ).toBe(true);
  });
});

describe('version boundaries', () => {
  it('refuses a new version starting before the current one', () => {
    const result = checkPlanChange({
      current: currentVersion,
      proposed: { ...standard, visitsPerMonth: 8 },
      validFrom: '2025-12-01' as IsoDate,
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('PLAN_VERSION_OVERLAP');
  });

  it('refuses a new version starting on the same day as the current one', () => {
    const result = checkPlanChange({
      current: currentVersion,
      proposed: { ...standard, visitsPerMonth: 8 },
      validFrom: '2026-01-01' as IsoDate,
      now: NOW,
    });
    expect(result.ok).toBe(false);
  });

  it('closes the previous version on the day the new one starts', () => {
    const change = buildPlanChange({
      current: currentVersion,
      proposed: { ...standard, visitsPerMonth: 8 },
      validFrom: '2026-05-01' as IsoDate,
    });
    expect(change.closePrevious).toEqual({ validTo: '2026-05-01' });
    expect(change.insert.validFrom).toBe('2026-05-01');
    expect(change.insert.validTo).toBeNull();
  });

  it('has nothing to close for a first plan', () => {
    const change = buildPlanChange({
      current: null,
      proposed: standard,
      validFrom: '2026-03-10' as IsoDate,
    });
    expect(change.closePrevious).toBeNull();
  });
});

describe('freeze defaults', () => {
  it('halves the price and guarantees two visits', () => {
    const frozen = defaultFreezeTerms(standard);
    expect(frozen.planType).toBe('frozen');
    expect(frozen.monthlyPrice).toBe('1600.00');
    expect(frozen.minVisitsGuaranteed).toBe(2);
  });

  it('halves an odd amount without losing an agora', () => {
    const frozen = defaultFreezeTerms({ ...standard, monthlyPrice: '1701.01' as MoneyString });
    expect(frozen.monthlyPrice).toBe('850.51');
  });

  it('accepts per-site overrides, since freeze terms are negotiated', () => {
    const frozen = defaultFreezeTerms(standard, {
      monthlyPrice: '1200.00' as MoneyString,
      minVisitsGuaranteed: 3,
    });
    expect(frozen.monthlyPrice).toBe('1200.00');
    expect(frozen.minVisitsGuaranteed).toBe(3);
  });
});

describe('reading history', () => {
  const versions: PlanVersion[] = [
    {
      ...standard,
      visitsPerMonth: 2,
      monthlyPrice: '1700.00' as MoneyString,
      validFrom: '2025-06-01' as IsoDate,
      validTo: '2026-01-01' as IsoDate,
    },
    currentVersion,
  ];

  it('finds the version in force on a past date', () => {
    const version = planVersionOn(versions, '2025-09-15' as IsoDate);
    expect(version?.monthlyPrice).toBe('1700.00');
  });

  it('finds the current version for today', () => {
    const version = planVersionOn(versions, '2026-03-10' as IsoDate);
    expect(version?.monthlyPrice).toBe('3200.00');
  });

  it('treats the closing date as belonging to the next version', () => {
    // Half-open ranges: a version ending on 1 January does not cover it.
    expect(planVersionOn(versions, '2026-01-01' as IsoDate)?.monthlyPrice).toBe('3200.00');
  });

  it('returns nothing for a date before the site had a plan', () => {
    expect(planVersionOn(versions, '2024-01-01' as IsoDate)).toBeNull();
  });
});

describe('charge snapshot', () => {
  it('freezes the terms so a later price change cannot alter an issued charge', () => {
    const snapshot = planSnapshot(currentVersion, 'הנחת ותק 5%');
    expect(snapshot).toEqual({
      plan_type: 'standard',
      visits_per_month: 4,
      hours_per_visit: '3.00',
      monthly_price: '3200.00',
      min_visits_guaranteed: null,
      valid_from: '2026-01-01',
      discount_notes: 'הנחת ותק 5%',
    });

    // Mutating the source afterwards must not reach the snapshot.
    const mutated = { ...currentVersion, monthlyPrice: '9999.00' as MoneyString };
    expect(planSnapshot(currentVersion, null).monthly_price).toBe('3200.00');
    expect(planSnapshot(mutated, null).monthly_price).toBe('9999.00');
  });
});
