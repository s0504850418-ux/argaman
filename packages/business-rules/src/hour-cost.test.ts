import { describe, expect, it } from 'vitest';

import {
  TECHNICIAN_HOUR_COST_MIN_FIELD_CREW_EXPENSES,
  TECHNICIAN_HOUR_COST_MIN_WORKED_HOURS,
} from '@argaman/shared-types';

import { secondsToHours, technicianHourCost } from './hour-cost.ts';

const HOUR = 3600n;

describe('the technician hour cost', () => {
  it('divides field-crew costs by the hours actually worked', () => {
    const result = technicianHourCost({
      fieldCrewAmounts: ['10000.00', '5000.00', '2000.00', '1500.00', '1500.00'],
      workedSeconds: 100n * HOUR,
    });
    expect(result).toEqual({ status: 'computed', amount: '200.00', reasons: [] });
  });

  it('rounds to the agora, half away from zero, without a float', () => {
    const result = technicianHourCost({
      fieldCrewAmounts: ['100.00', '100.00', '100.00', '100.00', '100.00'],
      // 500 over 30 hours is 16.666…
      workedSeconds: 30n * HOUR,
    });
    expect(result.amount).toBe('16.67');
  });

  it('says there is not enough data below the expense floor, and gives no number', () => {
    const result = technicianHourCost({
      fieldCrewAmounts: ['90000.00', '10000.00'],
      workedSeconds: 200n * HOUR,
    });
    expect(result).toEqual({
      status: 'insufficient_data',
      amount: null,
      reasons: ['too_few_field_crew_expenses'],
    });
  });

  it('says there is not enough data below the hours floor', () => {
    const result = technicianHourCost({
      fieldCrewAmounts: ['1.00', '1.00', '1.00', '1.00', '1.00', '1.00'],
      workedSeconds: BigInt(TECHNICIAN_HOUR_COST_MIN_WORKED_HOURS) * HOUR - 1n,
    });
    expect(result.status).toBe('insufficient_data');
    expect(result.reasons).toEqual(['too_few_worked_hours']);
  });

  it('names every floor an empty month is under', () => {
    const result = technicianHourCost({ fieldCrewAmounts: [], workedSeconds: 0n });
    expect(result.reasons).toEqual(['too_few_field_crew_expenses', 'too_few_worked_hours']);
  });

  it('computes exactly at both floors', () => {
    const result = technicianHourCost({
      fieldCrewAmounts: Array.from(
        { length: TECHNICIAN_HOUR_COST_MIN_FIELD_CREW_EXPENSES },
        () => '400.00',
      ),
      workedSeconds: BigInt(TECHNICIAN_HOUR_COST_MIN_WORKED_HOURS) * HOUR,
    });
    expect(result).toEqual({ status: 'computed', amount: '100.00', reasons: [] });
  });
});

describe('hours from seconds', () => {
  it('reads a duration to two decimals', () => {
    expect(secondsToHours(0n)).toBe('0.00');
    expect(secondsToHours(5400n)).toBe('1.50');
    expect(secondsToHours(36n)).toBe('0.01');
    expect(secondsToHours(17n)).toBe('0.00');
    expect(secondsToHours(18n)).toBe('0.01');
  });
});
