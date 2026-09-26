import { describe, expect, it } from 'vitest';

import {
  LEAD_MACHINE,
  advanceBillingPeriodFor,
  evaluateLeadConversion,
  evaluateLeadStageTransition,
  followUpBucket,
  isClosedStage,
  needsAttention,
  nextStagesFrom,
  pipelinePosition,
  previousBillingPeriod,
  describeSosDuration,
  sosBillableDuration,
  sosCallOutPrice,
  sosRateFor,
  whatsAppDigits,
} from '@argaman/business-rules';
import { LEAD_PIPELINE_STAGES, SOS_HOURLY_RATE_OPTIONS } from '@argaman/shared-types';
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
  const minutes = (count: number): number => count * 60_000;
  const price = (rate: string | null, durationMs: number) => sosCallOutPrice({ durationMs, rate });

  /*
   * The owner's rule of 2026-09-27 (DECISIONS.md section 32 as amended): one
   * rate for the whole call. The site's rate is the call-out fee, which
   * includes the first hour, and the rate of every hour beyond it, by the
   * second. No fixed second rate, no rounding to the hour.
   */
  it("bills the owner's six acceptance rows exactly, before VAT", () => {
    // Rate 250, an hour and a half: 375.
    expect(price('250.00', minutes(90))).toMatchObject({ ok: true, amount: '375.00' });
    // Rate 400, three hours: 1,200.
    expect(price('400.00', minutes(180))).toMatchObject({ ok: true, amount: '1200.00' });
    // Rate 200, three hours: 600.
    expect(price('200.00', minutes(180))).toMatchObject({ ok: true, amount: '600.00' });
    // Rate 300, half an hour: 300 (the call-out fee covers the first hour).
    expect(price('300.00', minutes(30))).toMatchObject({ ok: true, amount: '300.00' });
    // Rate 300, an hour and twenty minutes: 400.
    expect(price('300.00', minutes(80))).toMatchObject({ ok: true, amount: '400.00' });
    // Agreed 500 on a plan whose rate is 200, two hours: 1,000 — the contract wins.
    const rate = sosRateFor({ contractRate: '500.00', planRate: '200.00' });
    expect(rate).toEqual({ rate: '500.00', source: 'contract' });
    expect(price(rate!.rate, minutes(120))).toMatchObject({ ok: true, amount: '1000.00' });
  });

  it('reads the contract rate first, and the plan rate only when the contract sets none', () => {
    expect(sosRateFor({ contractRate: null, planRate: '200.00' })).toEqual({
      rate: '200.00',
      source: 'plan',
    });
    expect(sosRateFor({ contractRate: '350.00', planRate: null })).toEqual({
      rate: '350.00',
      source: 'contract',
    });
    // An empty agreed rate is "the price list", never zero; with neither there is no rate.
    expect(sosRateFor({ contractRate: null, planRate: null })).toBeNull();
  });

  it('charges the hours after the first at the same rate, never a fixed one', () => {
    // The premium plan's 200 stays 200 for every hour: the inversion of the
    // 2026-09-24 rule (200 and then 300) is gone.
    expect(price('200.00', minutes(180))).toMatchObject({
      amount: '600.00',
      rate: '200.00',
      extraAmount: '400.00',
    });
    for (const rate of SOS_HOURLY_RATE_OPTIONS) {
      expect(price(rate, minutes(60))).toMatchObject({ amount: rate, extraMs: 0 });
    }
  });

  it('includes the first hour whatever part of it was used, even a single minute', () => {
    expect(price('250.00', minutes(1))).toMatchObject({ amount: '250.00', extraMs: 0 });
    expect(price('250.00', 0)).toMatchObject({ amount: '250.00' });
  });

  it('prices the time beyond the first hour by the second', () => {
    // Ninety minutes and forty seconds at 400: 400 + 400 × 1,840 s ÷ 3,600 s = 604.44.
    expect(price('400.00', minutes(90) + 40_000)).toMatchObject({
      amount: '604.44',
      extraMs: minutes(30) + 40_000,
      extraAmount: '204.44',
    });
  });

  it('refuses a negative duration, and a call with no rate rather than choosing one', () => {
    expect(price('400.00', minutes(-30))).toMatchObject({ ok: false, reason: 'no_billable_time' });
    expect(price(null, minutes(90))).toMatchObject({ ok: false, reason: 'no_rate' });
  });

  it('offers the four plan rates in use without making them the only ones allowed', () => {
    expect([...SOS_HOURLY_RATE_OPTIONS]).toEqual(['400.00', '300.00', '250.00', '200.00']);
    expect(price('350.00', minutes(60))).toMatchObject({ amount: '350.00' });
  });

  it('measures the time from arrival to departure, not to the closing of the call', () => {
    const arrived = new Date('2026-09-15T08:00:00.000Z');
    const departed = new Date('2026-09-15T10:00:00.000Z');
    expect(sosBillableDuration({ arrivedAt: arrived, departedAt: departed })).toBe(minutes(120));
  });

  it('describes the duration on the charge the way it was measured', () => {
    expect(describeSosDuration(minutes(90))).toBe('90 דקות');
    expect(describeSosDuration(minutes(90) + 40_000)).toBe('90 דקות ו־40 שניות');
    expect(describeSosDuration(minutes(1))).toBe('דקה אחת');
    expect(describeSosDuration(1_000)).toBe('שנייה אחת');
  });

  it('cannot price a call with no recorded arrival or no recorded departure', () => {
    // A missing arrival is a gap, reported. A missing departure waits for a
    // management decision (DECISIONS.md section 39). Nothing invents either.
    expect(sosBillableDuration({ arrivedAt: null, departedAt: new Date() })).toBeNull();
    expect(sosBillableDuration({ arrivedAt: new Date(), departedAt: null })).toBeNull();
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
