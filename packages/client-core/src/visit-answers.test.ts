import { describe, expect, it } from 'vitest';

import type { PortalDocument, VisitCustomerResponse } from '@argaman/api-client';
import { businessLocalToInstant } from '@argaman/business-rules';
import type { IsoDate } from '@argaman/shared-types';

import {
  portalDocumentHref,
  visitAnswerOptions,
  visitAnswerSummary,
  visitResolutionSummary,
} from './visit-answers.ts';

/**
 * What the portal offers on the next visit (owner instruction, round 2a item
 * 8, 2026-09-29), read from the rules the API enforces: the seven-day line in
 * whole business days, no second confirmation, nothing on a visit that is
 * past or no longer scheduled.
 */

/** 10:00 in Jerusalem on 2026-10-01. */
const NOW = businessLocalToInstant('2026-10-01' as IsoDate, 10, 0, 0);

const visit = (
  scheduled_date: string,
  customer_response: VisitCustomerResponse | null = null,
  status: 'scheduled' | 'completed' | 'cancelled' | 'in_progress' = 'scheduled',
) => ({ scheduled_date, status, customer_response });

const answer = (action: 'confirm' | 'request_change'): VisitCustomerResponse => ({
  action,
  requested_date: action === 'request_change' ? '2026-10-20' : null,
  note: null,
  responded_at: '2026-09-30T08:00:00Z',
  responded_by_name: 'דנה',
});

describe('the answers offered on the next visit', () => {
  it('offers both a week or more ahead', () => {
    expect(visitAnswerOptions(visit('2026-10-08'), NOW)).toEqual({
      mayConfirm: true,
      mayRequestChange: true,
      changeClosedMessage: null,
    });
  });

  it('closes the change six days ahead, and says so in the owner’s words', () => {
    expect(visitAnswerOptions(visit('2026-10-07'), NOW)).toEqual({
      mayConfirm: true,
      mayRequestChange: false,
      changeClosedMessage: 'לא ניתן לשנות ביקור בפחות משבוע — פנו למשרד',
    });
  });

  it('does not offer a second confirmation, and lets a change request be withdrawn', () => {
    expect(visitAnswerOptions(visit('2026-10-20', answer('confirm')), NOW).mayConfirm).toBe(false);
    expect(visitAnswerOptions(visit('2026-10-20', answer('request_change')), NOW).mayConfirm).toBe(
      true,
    );
  });

  it('offers nothing on a visit that is past or no longer scheduled', () => {
    const none = { mayConfirm: false, mayRequestChange: false, changeClosedMessage: null };
    expect(visitAnswerOptions(visit('2026-09-30'), NOW)).toEqual(none);
    expect(visitAnswerOptions(visit('2026-10-20', null, 'cancelled'), NOW)).toEqual(none);
    expect(visitAnswerOptions(visit('2026-10-20', null, 'in_progress'), NOW)).toEqual(none);
    // Today's visit has not happened yet.
    expect(visitAnswerOptions(visit('2026-10-01'), NOW).mayConfirm).toBe(true);
  });
});

describe('the answer in words', () => {
  const date = (iso: string) => `d:${iso}`;

  it('speaks to the customer', () => {
    expect(visitAnswerSummary(answer('confirm'), 'customer', date)).toBe('אישרתם את הביקור');
    expect(visitAnswerSummary(answer('request_change'), 'customer', date)).toBe(
      'ביקשתם לשנות את מועד הביקור ל-d:2026-10-20. המשרד יחזור אליכם.',
    );
  });

  it('tells the office who asked', () => {
    expect(visitAnswerSummary(answer('request_change'), 'staff', date)).toBe(
      'הלקוח ביקש לשנות את המועד ל-d:2026-10-20 (דנה)',
    );
  });
});

describe('the "handled" mark in words (round 2b item 8)', () => {
  const resolution = (note: string | null) => ({
    resolved_at: '2026-10-02T08:00:00Z',
    resolved_by_name: 'רות',
    note,
  });

  it('tells the customer the office handled the request, with the note when there is one', () => {
    expect(visitResolutionSummary(resolution(null), 'customer')).toBe('המשרד טיפל בבקשה');
    expect(visitResolutionSummary(resolution('נדחה בשבוע בתיאום'), 'customer')).toBe(
      'המשרד טיפל בבקשה: נדחה בשבוע בתיאום',
    );
  });

  it('tells the staff who marked it', () => {
    expect(visitResolutionSummary(resolution(null), 'staff')).toBe('הבקשה טופלה על ידי רות');
  });
});

describe('where a document opens', () => {
  const base = { date: '2026-09-01', site_id: 'site-1', site_name: 'סניף', title: 'x' };

  it('a visit report at the visit, a charge under its site, a payment at its charge', () => {
    const report: PortalDocument = { ...base, kind: 'visit_report', id: 'v-1' };
    const charge: PortalDocument = { ...base, kind: 'charge', id: 'c-1', amount: '1.00' };
    const payment: PortalDocument = {
      ...base,
      kind: 'payment',
      id: 'p-1',
      amount: '1.00',
      charge_id: 'c-1',
    };
    expect(portalDocumentHref(report)).toBe('/portal/visits/v-1');
    expect(portalDocumentHref(charge)).toBe('/portal/finance/site-1/c-1');
    expect(portalDocumentHref(payment)).toBe('/portal/finance/site-1/c-1');
    expect(portalDocumentHref({ ...payment, charge_id: null })).toBeNull();
  });
});
