import { asBranded } from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';

import { addMonthsToIsoDate } from './time.ts';

/**
 * The anchored cycles of a preventive-maintenance plan row (round 2d,
 * owner decisions 1 and 6, with condition 1 of the phase-B approval).
 *
 * A row's due dates are `anchor + k * frequency_months`, always computed
 * from the anchor itself so nothing drifts: refrigerators anchored to the
 * 31st fall on the last day of shorter months and return to the 31st after
 * them. A row surfaces on the first visit whose date reached a due date and
 * stays on every visit until marked; when several cycles elapsed unmarked,
 * the latest one is the row's due — marking it absorbs the missed ones.
 *
 * Condition 1 (owner, 2026-09-30 evening): a due date at or before the due
 * date of the row's latest completion counts as done. Editing a live row's
 * frequency or anchor therefore never resurrects a cycle that was already
 * marked: whatever the new arithmetic says about the past, anything up to
 * the last completed due is history.
 */

export interface MaintenanceCycleRow {
  anchor_date: string;
  frequency_months: number;
}

export interface MaintenanceDue {
  /** The anchored target being asked for — not the asking day. */
  due_date: string;
  /** The target passed before this visit's date: the row runs late. */
  overdue: boolean;
}

/** The k-th due date of a row, k = 0 being the anchor itself. */
export function maintenanceDueDate(row: MaintenanceCycleRow, k: number): string {
  return k === 0
    ? row.anchor_date
    : addMonthsToIsoDate(asBranded<IsoDate>(row.anchor_date), k * row.frequency_months);
}

/**
 * What the row asks for on a given date, or null when nothing is due:
 * the anchor is still ahead, or every elapsed cycle is at or before the
 * latest completed due (condition 1).
 */
export function maintenanceDueOn(
  row: MaintenanceCycleRow,
  lastCompletedDue: string | null,
  onDate: string,
): MaintenanceDue | null {
  if (row.anchor_date > onDate) return null;

  // The latest elapsed due: walk the anchored cycles up to the date. The
  // loop is bounded by months-between / frequency — decades stay cheap.
  let k = 0;
  while (maintenanceDueDate(row, k + 1) <= onDate) k += 1;
  const due = maintenanceDueDate(row, k);

  if (lastCompletedDue !== null && due <= lastCompletedDue) return null;
  return { due_date: due, overdue: due < onDate };
}

/**
 * Whether a date is one of the row's anchored due dates — how the server
 * judges a mark that drained from the offline queue days after it was made.
 */
export function isAnchoredDueDate(row: MaintenanceCycleRow, due: string): boolean {
  if (due < row.anchor_date) return false;
  let k = 0;
  let candidate = maintenanceDueDate(row, 0);
  while (candidate < due) {
    k += 1;
    candidate = maintenanceDueDate(row, k);
  }
  return candidate === due;
}

/**
 * The next target after the latest completion — what the plan screen shows
 * the office as "המועד הבא". Null never happens for an anchored row: there
 * is always a next cycle.
 */
export function maintenanceNextDue(
  row: MaintenanceCycleRow,
  lastCompletedDue: string | null,
): string {
  if (lastCompletedDue === null || lastCompletedDue < row.anchor_date) {
    return row.anchor_date;
  }
  let k = 0;
  let candidate = maintenanceDueDate(row, 0);
  while (candidate <= lastCompletedDue) {
    k += 1;
    candidate = maintenanceDueDate(row, k);
  }
  return candidate;
}
