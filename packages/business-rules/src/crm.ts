import { LEAD_PIPELINE_STAGES, LEAD_STAGES } from '@argaman/shared-types';
import type { IsoDate, LeadStage } from '@argaman/shared-types';

import { businessDate } from './time.ts';

/**
 * CRM rules that are neither a state transition nor a permission.
 *
 * Two things live here, and both are shared rather than screen-local because
 * the Admin list, the CRM dashboard and the API filter must agree on them. A
 * lead that the list calls overdue and the dashboard does not count is worse
 * than either answer alone.
 */

/**
 * Where a follow-up falls, decided by **business date** rather than by the
 * clock.
 *
 * A follow-up set for nine this morning is still today's work at two in the
 * afternoon; calling it overdue the moment the hour passes would empty the
 * "today" list by lunchtime and fill the overdue one with things nobody is
 * late on. Overdue therefore means the day has passed, which is also how the
 * office would say it out loud.
 */
export type FollowUpBucket = 'none' | 'overdue' | 'today' | 'scheduled';

export function followUpBucket(nextFollowUpAt: Date | null, now: Date): FollowUpBucket {
  if (nextFollowUpAt === null) return 'none';

  const due = businessDate(nextFollowUpAt);
  const today = businessDate(now);

  if (due < today) return 'overdue';
  if (due === today) return 'today';
  return 'scheduled';
}

/** True when this lead is owed attention today or was owed it earlier. */
export function needsAttention(
  lead: { stage: LeadStage; nextFollowUpAt: Date | null },
  now: Date,
): boolean {
  if (isClosedStage(lead.stage)) return false;
  const bucket = followUpBucket(lead.nextFollowUpAt, now);
  return bucket === 'overdue' || bucket === 'today';
}

/** The two outcomes. A closed lead is not chased and not counted as work. */
export function isClosedStage(stage: LeadStage): boolean {
  return stage === 'won' || stage === 'lost';
}

/**
 * Where a stage sits in the pipeline, or -1 for the two outcomes.
 *
 * The order is the rule the state machine enforces; this is the same order
 * expressed as a number, for a screen that wants to draw the pipeline in
 * sequence without re-deciding what the sequence is.
 */
export function pipelinePosition(stage: LeadStage): number {
  return (LEAD_PIPELINE_STAGES as readonly string[]).indexOf(stage);
}

/**
 * The stages a lead may move to next.
 *
 * Derived from the same order, so a screen offering choices and the server
 * judging them cannot disagree. `won` and `lost` are appended because both are
 * reachable from anywhere in the pipeline.
 */
export function nextStagesFrom(stage: LeadStage): readonly LeadStage[] {
  if (isClosedStage(stage)) return [];
  const position = pipelinePosition(stage);
  const forward = LEAD_PIPELINE_STAGES.slice(position + 1) as readonly LeadStage[];
  return [...forward, 'won', 'lost'];
}

/** Every stage, in the order the pipeline runs. Outcomes last. */
export const LEAD_STAGE_ORDER: readonly LeadStage[] = LEAD_STAGES;

/**
 * A telephone number reduced to digits, for a `wa.me` link.
 *
 * Israeli numbers are written with a leading zero and the country code is 972,
 * so `052-555-1234` becomes `972525551234`. A number already in international
 * form is left as it is. Returns null when there is nothing usable, so a
 * screen shows no link rather than a broken one.
 *
 * Deliberately not a validator: the office types what the customer told them,
 * and refusing to store an unusual number would lose the lead.
 */
export function whatsAppDigits(phone: string | null): string | null {
  if (phone === null) return null;

  const trimmed = phone.trim();
  const international = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7) return null;

  if (international || digits.startsWith('972')) return digits;
  if (digits.startsWith('0')) return `972${digits.slice(1)}`;
  return digits;
}

/** The business date a follow-up is due on, for grouping and display. */
export function followUpDate(nextFollowUpAt: Date | null): IsoDate | null {
  return nextFollowUpAt === null ? null : businessDate(nextFollowUpAt);
}
