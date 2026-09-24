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
  whatsAppDigits,
} from '@argaman/business-rules';
import {
  LEAD_PIPELINE_STAGES,
  SOS_EXTRA_HOUR_RATE,
  SOS_HOURLY_RATE_OPTIONS,
} from '@argaman/shared-types';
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

  /*
   * The owner's rule of 2026-09-24 (DECISIONS.md section 32, replacing
   * section 1): the package's figure is a call-out fee that includes the first
   * hour of work; every hour beyond it is 300, on every package. The part of
   * an hour beyond the first is priced by the time worked, never rounded up —
   * the owner's explicit decision (an hour and a half = 300 + 150).
   */
  it("bills the owner's three worked examples exactly (the 300 package)", () => {
    expect(sosCallOutPrice({ durationMs: minutes(20), callOutFee: '300.00' })).toMatchObject({
      ok: true,
      amount: '300.00',
    });
    expect(sosCallOutPrice({ durationMs: minutes(60), callOutFee: '300.00' })).toMatchObject({
      ok: true,
      amount: '300.00',
    });
    expect(sosCallOutPrice({ durationMs: minutes(120), callOutFee: '300.00' })).toMatchObject({
      ok: true,
      amount: '600.00',
    });
  });

  it('charges every package its own fee for the first hour, and 300 for each hour after', () => {
    for (const fee of SOS_HOURLY_RATE_OPTIONS) {
      expect(sosCallOutPrice({ durationMs: minutes(60), callOutFee: fee })).toMatchObject({
        amount: fee,
      });
    }
    // The hours beyond the first cost the same whatever the package.
    expect(sosCallOutPrice({ durationMs: minutes(180), callOutFee: '400.00' })).toMatchObject({
      amount: '1000.00',
      extraAmount: '600.00',
    });
    expect(sosCallOutPrice({ durationMs: minutes(180), callOutFee: '200.00' })).toMatchObject({
      amount: '800.00',
      extraAmount: '600.00',
    });
  });

  it('includes the first hour whatever part of it was used, even a single minute', () => {
    expect(sosCallOutPrice({ durationMs: minutes(1), callOutFee: '250.00' })).toMatchObject({
      amount: '250.00',
      extraMs: 0,
    });
    expect(sosCallOutPrice({ durationMs: 0, callOutFee: '250.00' })).toMatchObject({
      amount: '250.00',
    });
  });

  it('prices the time beyond the first hour by the time worked', () => {
    // Ninety minutes on the 300 package: 300 + half of 300.
    expect(sosCallOutPrice({ durationMs: minutes(90), callOutFee: '300.00' })).toMatchObject({
      amount: '450.00',
      extraMs: minutes(30),
      extraAmount: '150.00',
    });
    // Ninety minutes and forty seconds: 300 × 1,840 s ÷ 3,600 s = 153.33.
    expect(
      sosCallOutPrice({ durationMs: minutes(90) + 40_000, callOutFee: '400.00' }),
    ).toMatchObject({ amount: '553.33' });
  });

  it('refuses a negative duration, and a package with no fee rather than choosing one', () => {
    expect(sosCallOutPrice({ durationMs: minutes(-30), callOutFee: '400.00' })).toMatchObject({
      ok: false,
      reason: 'no_billable_time',
    });
    expect(sosCallOutPrice({ durationMs: minutes(90), callOutFee: null })).toMatchObject({
      ok: false,
      reason: 'no_rate_on_plan',
    });
  });

  it('reports the fee it used, so a charge can be explained later', () => {
    expect(sosCallOutPrice({ durationMs: minutes(90), callOutFee: '200.00' })).toMatchObject({
      ok: true,
      callOutFee: '200.00',
      durationMs: minutes(90),
    });
  });

  it('offers the four fees in use without making them the only ones allowed', () => {
    expect([...SOS_HOURLY_RATE_OPTIONS]).toEqual(['400.00', '300.00', '250.00', '200.00']);
    expect(SOS_EXTRA_HOUR_RATE).toBe('300.00');
    expect(sosCallOutPrice({ durationMs: minutes(60), callOutFee: '350.00' })).toMatchObject({
      amount: '350.00',
    });
  });

  it('measures the time the technician was on site', () => {
    const arrived = new Date('2026-09-15T08:00:00.000Z');
    const resolved = new Date('2026-09-15T10:00:00.000Z');
    expect(sosBillableDuration({ arrivedAt: arrived, resolvedAt: resolved })).toBe(minutes(120));
  });

  it('describes the duration on the charge the way it was measured', () => {
    expect(describeSosDuration(minutes(90))).toBe('90 דקות');
    expect(describeSosDuration(minutes(90) + 40_000)).toBe('90 דקות ו־40 שניות');
    expect(describeSosDuration(minutes(1))).toBe('דקה אחת');
    expect(describeSosDuration(1_000)).toBe('שנייה אחת');
  });

  it('cannot price a call-out with no recorded arrival', () => {
    // A gap in what was written down rather than a free call-out. The billing
    // run reports it; nothing here invents an arrival or a working time.
    expect(sosBillableDuration({ arrivedAt: null, resolvedAt: new Date() })).toBeNull();
    expect(sosBillableDuration({ arrivedAt: new Date(), resolvedAt: null })).toBeNull();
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
