import {
  API_ERROR_CODES,
  TICKET_CUSTOMER_CANCELLATION_CUTOFF_LOCAL_HOUR,
  TICKET_CUSTOMER_CANCELLATION_DAYS_AHEAD,
  VISIT_CUSTOMER_CANCELLATION_MIN_DAYS_AHEAD,
} from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';

import { RULE_OK, ruleFailure } from './rule-result.ts';
import type { RuleResult } from './rule-result.ts';
import {
  addDaysToIsoDate,
  businessDate,
  businessLocalToInstant,
  daysBetweenIsoDates,
} from './time.ts';

/**
 * Customer-side cancellation windows.
 *
 * Both are confirmed hard cutoffs with no override path, so they are computed
 * here from the business clock rather than trusted from a client: a device
 * whose clock is wrong, or set deliberately, must not be able to cancel
 * outside the window.
 *
 * Staff cancellation is not governed by these windows at all — the office may
 * cancel at any time — so it never reaches these functions.
 */

/**
 * A customer may cancel a visit only seven or more days ahead.
 *
 * Measured in whole business-local calendar days, not in elapsed hours: seven
 * days ahead means seven dates on the calendar, which is what the customer and
 * the office both mean by it, and it stays true across a DST change.
 */
export function canCustomerCancelVisit(input: { scheduledDate: IsoDate; now: Date }): RuleResult {
  const today = businessDate(input.now);
  const daysAhead = daysBetweenIsoDates(today, input.scheduledDate);

  if (daysAhead < VISIT_CUSTOMER_CANCELLATION_MIN_DAYS_AHEAD) {
    return ruleFailure(
      API_ERROR_CODES.CANCELLATION_WINDOW_CLOSED,
      `ניתן לבטל ביקור עד ${VISIT_CUSTOMER_CANCELLATION_MIN_DAYS_AHEAD} ימים מראש. פנו למשרד לביטול מאוחר יותר.`,
    );
  }

  return RULE_OK;
}

/**
 * The instant a ticket's cancellation window closes: 16:00 business time on
 * the day before the visit.
 *
 * Resolved through the timezone rather than by subtracting a fixed offset,
 * because the deadline is a wall-clock time and Israel changes its offset
 * twice a year.
 */
export function ticketCancellationDeadline(visitDate: IsoDate): Date {
  const dayBefore = addDaysToIsoDate(visitDate, -TICKET_CUSTOMER_CANCELLATION_DAYS_AHEAD);
  return businessLocalToInstant(dayBefore, TICKET_CUSTOMER_CANCELLATION_CUTOFF_LOCAL_HOUR, 0, 0);
}

/**
 * A customer may cancel a ticket until 16:00 the day before its visit.
 *
 * A ticket with no visit yet has nothing to be late for, so it stays
 * cancellable.
 */
export function canCustomerCancelTicket(input: {
  visitDate: IsoDate | null;
  now: Date;
}): RuleResult {
  if (input.visitDate === null) return RULE_OK;

  const deadline = ticketCancellationDeadline(input.visitDate);
  if (input.now.getTime() >= deadline.getTime()) {
    return ruleFailure(
      API_ERROR_CODES.CANCELLATION_WINDOW_CLOSED,
      `ניתן לבטל קריאה עד השעה ${TICKET_CUSTOMER_CANCELLATION_CUTOFF_LOCAL_HOUR}:00 ביום שלפני הביקור. פנו למשרד לביטול מאוחר יותר.`,
    );
  }

  return RULE_OK;
}

/**
 * A visit cancelled far enough ahead puts the site on the waitlist for a
 * replacement slot. Cancelling at short notice, or by the office, does not.
 */
export function shouldCreateWaitlistEntry(input: {
  scheduledDate: IsoDate;
  now: Date;
  cancelledByCustomer: boolean;
}): boolean {
  if (!input.cancelledByCustomer) return false;
  return canCustomerCancelVisit({ scheduledDate: input.scheduledDate, now: input.now }).ok;
}
