import { describe, expect, it } from 'vitest';

import {
  LEAD_MACHINE,
  SOS_PARTIAL_HOUR_POLICY,
  advanceBillingPeriodFor,
  evaluateLeadConversion,
  evaluateLeadStageTransition,
  followUpBucket,
  isClosedStage,
  needsAttention,
  nextStagesFrom,
  pipelinePosition,
  previousBillingPeriod,
  sosBillableMinutes,
  sosCallOutPrice,
  whatsAppDigits,
} from '@argaman/business-rules';
import { LEAD_PIPELINE_STAGES, SOS_HOURLY_RATE, SOS_MINIMUM_CHARGE } from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';

/**
 * The pure rules behind CRM and SOS pricing.
 *
 * Everything here answers a question with no database and no clock of its own,
 * which is what lets the same answer be reached by the API, by the Admin
 * screens and by a report — and what makes it worth pinning down separately
 * from the endpoints that use it.
 */

const OFFICE = { kind: 'employee', role: 'office_staff', isAssignedToRecord: true } as const;
const TECHNICIAN = { kind: 'employee', role: 'technician', isAssignedToRecord: true } as const;
const CUSTOMER = { kind: 'customer_user', role: 'primary_account_owner' } as const;

describe('the lead pipeline', () => {
  it('offers exactly the stages ahead, plus the two outcomes', () => {
    expect(nextStagesFrom('needs_discovery')).toEqual([
      'visit_meeting',
      'quote_sent',
      'negotiation',
      'won',
      'lost',
    ]);
  });

  it('offers nothing at all once a lead is closed', () => {
    expect(nextStagesFrom('won')).toEqual([]);
    expect(nextStagesFrom('lost')).toEqual([]);
  });

  it('agrees with the state machine about every move it offers', () => {
    // Two ways of saying the same thing, kept from drifting: a screen that
    // offers a move the server would refuse teaches people to distrust it.
    for (const stage of LEAD_PIPELINE_STAGES) {
      for (const next of nextStagesFrom(stage)) {
        expect(LEAD_MACHINE.transitions[stage]).toContain(next);
      }
      expect(nextStagesFrom(stage)).toHaveLength(LEAD_MACHINE.transitions[stage].length);
    }
  });

  it('places every pipeline stage in order and neither outcome', () => {
    expect(pipelinePosition('new')).toBe(0);
    expect(pipelinePosition('negotiation')).toBe(LEAD_PIPELINE_STAGES.length - 1);
    expect(pipelinePosition('won')).toBe(-1);
    expect(pipelinePosition('lost')).toBe(-1);
  });

  it('knows which stages are closed', () => {
    expect(isClosedStage('won')).toBe(true);
    expect(isClosedStage('lost')).toBe(true);
    expect(isClosedStage('quote_sent')).toBe(false);
  });
});

describe('moving a lead', () => {
  it('accepts a forward move by the office', () => {
    const verdict = evaluateLeadStageTransition({
      from: 'contacted',
      to: 'quote_sent',
      actor: OFFICE,
      lostReason: null,
    });

    expect(verdict.ok).toBe(true);
  });

  it('refuses a backward move whoever makes it', () => {
    const verdict = evaluateLeadStageTransition({
      from: 'negotiation',
      to: 'contacted',
      actor: OFFICE,
      lostReason: null,
    });

    expect(verdict).toMatchObject({ ok: false, code: 'INVALID_STATUS_TRANSITION' });
  });

  it('refuses a technician and a customer, who hold no CRM row', () => {
    for (const actor of [TECHNICIAN, CUSTOMER]) {
      const verdict = evaluateLeadStageTransition({
        from: 'new',
        to: 'contacted',
        actor,
        lostReason: null,
      });
      expect(verdict).toMatchObject({ ok: false, code: 'ROLE_NOT_PERMITTED' });
    }
  });

  it('refuses lost without a reason, and names the field', () => {
    const verdict = evaluateLeadStageTransition({
      from: 'new',
      to: 'lost',
      actor: OFFICE,
      lostReason: '   ',
    });

    expect(verdict).toMatchObject({ ok: false, field: 'lost_reason' });
  });

  it('accepts lost with one', () => {
    const verdict = evaluateLeadStageTransition({
      from: 'quote_sent',
      to: 'lost',
      actor: OFFICE,
      lostReason: 'בחרו בספק אחר',
    });

    expect(verdict.ok).toBe(true);
  });
});

describe('converting a lead', () => {
  it('needs a won lead', () => {
    expect(evaluateLeadConversion({ stage: 'won', actor: OFFICE }).ok).toBe(true);
    expect(evaluateLeadConversion({ stage: 'negotiation', actor: OFFICE })).toMatchObject({
      ok: false,
      code: 'INVALID_STATUS_TRANSITION',
    });
  });

  it('is refused to anybody without the CRM authority', () => {
    for (const actor of [TECHNICIAN, CUSTOMER]) {
      expect(evaluateLeadConversion({ stage: 'won', actor })).toMatchObject({
        ok: false,
        code: 'ROLE_NOT_PERMITTED',
      });
    }
  });
});

describe('follow-up buckets', () => {
  const NOON = new Date('2026-09-15T09:00:00.000Z');

  it('says nothing when there is no follow-up', () => {
    expect(followUpBucket(null, NOON)).toBe('none');
  });

  it('keeps this morning as today, not overdue', () => {
    // A follow-up set for nine is still today's work at noon. Calling it
    // overdue the moment the hour passes would empty the "today" list by
    // lunchtime and fill the overdue one with things nobody is late on.
    expect(followUpBucket(new Date('2026-09-15T06:00:00.000Z'), NOON)).toBe('today');
  });

  it('calls yesterday overdue', () => {
    expect(followUpBucket(new Date('2026-09-14T20:00:00.000Z'), NOON)).toBe('overdue');
  });

  it('calls tomorrow scheduled', () => {
    expect(followUpBucket(new Date('2026-09-16T05:00:00.000Z'), NOON)).toBe('scheduled');
  });

  it('reads the day in the business timezone, not in UTC', () => {
    /*
     * Ten in the evening Jerusalem time on the 15th is 19:00 UTC on the 15th,
     * but eleven at night is 20:00 UTC — still the 15th. The case that
     * actually separates the two calendars is just after midnight local: 00:30
     * on the 16th in Jerusalem is 21:30 UTC on the 15th. Read in UTC that is
     * "today"; read in the business timezone it is tomorrow, which is what the
     * office means.
     */
    const justAfterLocalMidnight = new Date('2026-09-15T21:30:00.000Z');

    expect(followUpBucket(justAfterLocalMidnight, NOON)).toBe('scheduled');
  });

  it('stops chasing a lead that is closed', () => {
    const overdue = new Date('2026-09-01T06:00:00.000Z');

    expect(needsAttention({ stage: 'negotiation', nextFollowUpAt: overdue }, NOON)).toBe(true);
    expect(needsAttention({ stage: 'won', nextFollowUpAt: overdue }, NOON)).toBe(false);
    expect(needsAttention({ stage: 'lost', nextFollowUpAt: overdue }, NOON)).toBe(false);
  });
});

describe('a WhatsApp link', () => {
  it('turns an Israeli mobile number into an international one', () => {
    expect(whatsAppDigits('052-555-1234')).toBe('972525551234');
  });

  it('leaves a number that is already international alone', () => {
    expect(whatsAppDigits('+972 52 555 1234')).toBe('972525551234');
    expect(whatsAppDigits('972525551234')).toBe('972525551234');
  });

  it('gives nothing rather than a broken link', () => {
    // A screen shows no button at all instead of one that opens a chat with
    // whoever happens to own the mangled number.
    expect(whatsAppDigits(null)).toBeNull();
    expect(whatsAppDigits('שלוחה 4')).toBeNull();
    expect(whatsAppDigits('')).toBeNull();
  });
});

describe('what an SOS call-out costs', () => {
  it('charges the minimum for anything up to an hour', () => {
    for (const minutes of [1, 25, 59, 60]) {
      const price = sosCallOutPrice(minutes);
      expect(price).toMatchObject({ ok: true, amount: SOS_MINIMUM_CHARGE, minimumApplied: true });
    }
  });

  it('charges the rate for whole hours', () => {
    expect(sosCallOutPrice(120)).toMatchObject({ ok: true, amount: '1000.00', billableHours: 2 });
    expect(sosCallOutPrice(300)).toMatchObject({ ok: true, amount: '2500.00', billableHours: 5 });
  });

  it('refuses a partial hour rather than choosing a rounding rule nobody decided', () => {
    /*
     * Ninety minutes is 750 billed as it runs, 1000 rounded up, 875 rounded to
     * the nearest quarter. All three are ordinary practice and no document
     * chooses one, so this returns the refusal by name.
     */
    const price = sosCallOutPrice(90);

    expect(price).toMatchObject({ ok: false, reason: 'partial_hour_rule_undecided' });
    expect(SOS_PARTIAL_HOUR_POLICY.status).toBe('undecided');
  });

  it('refuses a call-out with no time on it', () => {
    expect(sosCallOutPrice(0)).toMatchObject({ ok: false, reason: 'no_billable_time' });
    expect(sosCallOutPrice(-30)).toMatchObject({ ok: false, reason: 'no_billable_time' });
  });

  it('quotes the confirmed rate and nothing derived from it', () => {
    expect(SOS_HOURLY_RATE).toBe('500.00');
    expect(SOS_MINIMUM_CHARGE).toBe('500.00');
  });

  it('measures the time the technician was on site', () => {
    const arrived = new Date('2026-09-15T08:00:00.000Z');
    const resolved = new Date('2026-09-15T10:00:00.000Z');

    expect(sosBillableMinutes({ arrivedAt: arrived, resolvedAt: resolved })).toBe(120);
  });

  it('cannot price a call-out with no recorded arrival', () => {
    // A gap in what was written down rather than a free call-out. The billing
    // run reports it; nothing here guesses at travel time.
    expect(sosBillableMinutes({ arrivedAt: null, resolvedAt: new Date() })).toBeNull();
    expect(sosBillableMinutes({ arrivedAt: new Date(), resolvedAt: null })).toBeNull();
  });
});

describe('which month the billing run bills', () => {
  it('bills the month in progress, because billing is in advance', () => {
    expect(advanceBillingPeriodFor('2026-10-01' as IsoDate)).toEqual({
      start: '2026-10-01',
      end: '2026-10-31',
    });
    expect(advanceBillingPeriodFor('2026-10-18' as IsoDate)).toEqual({
      start: '2026-10-01',
      end: '2026-10-31',
    });
  });

  it('is not the arrears reading, which is kept only so the choice is legible', () => {
    expect(previousBillingPeriod('2026-10-01' as IsoDate)).toEqual({
      start: '2026-09-01',
      end: '2026-09-30',
    });
  });
});
