import { describe, expect, it } from 'vitest';

import { isAnchoredDueDate, maintenanceDueOn, maintenanceNextDue } from './maintenance-plan.ts';

/**
 * The anchored cycles (round 2d part 2, decisions 1 and 6, condition 1 of
 * the phase-B approval): due dates are anchor + k * frequency months with
 * no drift, a row shows from the first visit at or past a due date, the
 * latest elapsed cycle absorbs the missed ones, and nothing at or before
 * the last completed due ever comes back.
 */

const fridges = { anchor_date: '2026-01-15', frequency_months: 3 };

describe('maintenanceDueOn', () => {
  it('asks for nothing before the anchor', () => {
    expect(maintenanceDueOn(fridges, null, '2026-01-14')).toBeNull();
  });

  it('asks for the anchor from the anchor day on, on time on the day itself', () => {
    expect(maintenanceDueOn(fridges, null, '2026-01-15')).toEqual({
      due_date: '2026-01-15',
      overdue: false,
    });
    expect(maintenanceDueOn(fridges, null, '2026-02-20')).toEqual({
      due_date: '2026-01-15',
      overdue: true,
    });
  });

  it('moves to the next cycle only after the previous one is marked', () => {
    // April's target exists, January's was never marked: the latest elapsed
    // cycle is the one asked for, and marking it absorbs the missed one.
    expect(maintenanceDueOn(fridges, null, '2026-04-20')).toEqual({
      due_date: '2026-04-15',
      overdue: true,
    });
    expect(maintenanceDueOn(fridges, '2026-04-15', '2026-04-20')).toBeNull();
    expect(maintenanceDueOn(fridges, '2026-04-15', '2026-07-15')).toEqual({
      due_date: '2026-07-15',
      overdue: false,
    });
  });

  it('anchors to the start date without drift, month ends clamped and restored', () => {
    const monthly = { anchor_date: '2026-01-31', frequency_months: 1 };
    expect(maintenanceDueOn(monthly, '2026-01-31', '2026-02-28')).toEqual({
      due_date: '2026-02-28',
      overdue: false,
    });
    // March returns to the 31st: the cycle is anchored, not completion + a month.
    expect(maintenanceDueOn(monthly, '2026-02-28', '2026-03-31')).toEqual({
      due_date: '2026-03-31',
      overdue: false,
    });
  });

  it('condition 1: a due at or before the last completed due never returns', () => {
    // The office marked April, then shortened the frequency from 3 months to
    // 1: the new arithmetic invents February and March targets in the past,
    // but anything at or before the last completed due is history.
    const shortened = { anchor_date: '2026-01-15', frequency_months: 1 };
    expect(maintenanceDueOn(shortened, '2026-04-15', '2026-04-20')).toBeNull();
    expect(maintenanceDueOn(shortened, '2026-04-15', '2026-05-15')).toEqual({
      due_date: '2026-05-15',
      overdue: false,
    });
  });
});

describe('isAnchoredDueDate', () => {
  it('accepts exactly the anchored cycle dates', () => {
    expect(isAnchoredDueDate(fridges, '2026-01-15')).toBe(true);
    expect(isAnchoredDueDate(fridges, '2026-04-15')).toBe(true);
    expect(isAnchoredDueDate(fridges, '2026-04-16')).toBe(false);
    expect(isAnchoredDueDate(fridges, '2025-10-15')).toBe(false);
  });
});

describe('maintenanceNextDue', () => {
  it('is the anchor before any completion, and the next cycle after one', () => {
    expect(maintenanceNextDue(fridges, null)).toBe('2026-01-15');
    expect(maintenanceNextDue(fridges, '2026-01-15')).toBe('2026-04-15');
    // A completion recorded against an old anchor (the row was re-anchored
    // since) still pushes the next due past it.
    expect(maintenanceNextDue(fridges, '2026-05-01')).toBe('2026-07-15');
  });
});
