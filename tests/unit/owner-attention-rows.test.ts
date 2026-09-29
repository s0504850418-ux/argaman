import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { OwnerAttention } from '@argaman/api-client';
import {
  ATTENTION_AUDIENCE_LABELS,
  ATTENTION_KIND_LABELS,
  PHONE_ATTENTION_PATHS,
  WEB_ATTENTION_PATHS,
  attentionAudience,
  ownerAttentionRows,
} from '@argaman/client-core';
import type {
  AttentionFormat,
  AttentionKind,
  AttentionPaths,
  AttentionRow,
} from '@argaman/client-core';

/**
 * "What needs me now", the first layer of the owner's home (owner
 * instruction, 2026-09-27, evening): the rows both surfaces show.
 *
 * What is proven here is the part a screen cannot get wrong on its own: the
 * six kinds come in the owner's order, a kind with nothing in it adds no row
 * (the "a row with no content disappears" rule), and every row opens the
 * record it names — on the web and on the phone — at an address that is a
 * real screen, not a broken link. The lists themselves are proven against a
 * database in tests/integration/business-summary.test.ts.
 */

const FORMAT: AttentionFormat = {
  instant: (iso) => `i:${iso}`,
  money: (amount) => `m:${amount}`,
  date: (date) => `d:${date}`,
  time: (time) => `t:${time}`,
};

const NOW = new Date('2026-09-27T12:00:00Z');

const empty = (): OwnerAttention => ({
  rows_per_list: 20,
  open_sos: { count: 0, items: [] },
  overages_awaiting_review: { count: 0, items: [] },
  unassigned_visits_tomorrow: { date: '2026-09-28', count: 0, items: [] },
  unbilled_work: { count: 0, items: [] },
  late_customers: { count: 0, items: [] },
  overdue_leads: { count: 0, items: [] },
});

const full = (): OwnerAttention => ({
  ...empty(),
  open_sos: {
    count: 1,
    items: [
      {
        id: 'sos-1',
        site_id: 'site-1',
        site_name: 'קפה צפון',
        status: 'open',
        requested_at: '2026-09-27T04:00:00Z',
        arrival_target_at: '2026-09-27T07:00:00Z',
        commitment_starts_at: '2026-09-27T04:00:00Z',
        long_open: true,
      },
    ],
  },
  overages_awaiting_review: {
    count: 1,
    items: [
      {
        id: 'ovr-1',
        site_id: 'site-1',
        site_name: 'קפה צפון',
        reason: 'פירוק',
        estimated_extra_cost: '250.00',
        approved_at: '2026-09-27T09:00:00Z',
      },
    ],
  },
  unassigned_visits_tomorrow: {
    date: '2026-09-28',
    count: 1,
    items: [
      { id: 'visit-1', site_id: 'site-2', site_name: 'מלון', scheduled_start_time: '08:00:00' },
    ],
  },
  // Round 2a item 8 (2026-09-29): a customer asked to move a future visit.
  visit_change_requests: {
    count: 1,
    items: [
      {
        id: 'visit-2',
        site_id: 'site-1',
        site_name: 'קפה צפון',
        scheduled_date: '2026-10-12',
        scheduled_start_time: '09:00:00',
        requested_date: '2026-10-19',
        note: 'סגורים לשיפוץ',
        responded_at: '2026-09-27T08:00:00Z',
        responded_by_name: 'דנה',
      },
    ],
  },
  unbilled_work: {
    count: 2,
    items: [
      {
        kind: 'sos',
        id: 'sos-2',
        site_id: 'site-1',
        site_name: 'קפה צפון',
        finished_at: '2026-09-26T20:00:00Z',
        amount: null,
        awaiting_decision: true,
        needs_the_call: true,
      },
      {
        kind: 'quote',
        id: 'quote-1',
        site_id: 'site-2',
        site_name: 'מלון',
        finished_at: '2026-09-25T10:00:00Z',
        amount: '1500.00',
        awaiting_decision: false,
        needs_the_call: false,
      },
    ],
  },
  late_customers: {
    count: 1,
    items: [
      {
        customer_id: 'cust-1',
        customer_name: 'רשת קפה',
        overdue_amount: '1180.00',
        oldest_charge_at: '2026-08-01T09:00:00Z',
        oldest_charge_due_at: '2026-08-31T09:00:00Z',
        charge_count: 1,
      },
    ],
  },
  overdue_leads: {
    count: 1,
    items: [
      {
        id: 'lead-1',
        business_name: 'מסעדה',
        stage: 'contacted',
        next_follow_up_at: '2026-09-26T08:00:00Z',
      },
    ],
  },
});

const rowsOf = (attention: OwnerAttention, paths: AttentionPaths): AttentionRow[] =>
  ownerAttentionRows(attention, { paths, format: FORMAT, longOpenHours: 6, now: NOW });

describe('the rows of "what needs me now"', () => {
  it('are none on a quiet day: every kind with nothing in it disappears', () => {
    expect(rowsOf(empty(), WEB_ATTENTION_PATHS)).toEqual([]);
  });

  it("come in the owner's order, each kind in the owner's words", () => {
    const kinds = rowsOf(full(), WEB_ATTENTION_PATHS).map((row) => row.kind);
    expect([...new Set(kinds)]).toEqual([
      'open_sos',
      'overage_awaiting_review',
      'unassigned_visit_tomorrow',
      'visit_change_request',
      'unbilled_work',
      'late_customer',
      'overdue_lead',
    ]);
    expect(Object.values(ATTENTION_KIND_LABELS)).toEqual([
      'קריאת חירום פתוחה',
      'חריגה שאושרה וממתינה לך',
      'ביקור מחר בלי טכנאי משובץ',
      'בקשה לשינוי מועד ביקור',
      'עבודה שהסתיימה ולא חויבה',
      'לקוח באיחור בתשלום',
      'ליד שמועד המעקב שלו עבר',
    ]);
  });

  it('leave out only the kind that is empty', () => {
    const attention = { ...full(), overdue_leads: { count: 0, items: [] } };
    const kinds = new Set(rowsOf(attention, WEB_ATTENTION_PATHS).map((row) => row.kind));
    expect(kinds.has('overdue_lead')).toBe(false);
    expect(kinds.size).toBe(6);
  });

  it('leave out the change requests of a server older than the list', () => {
    const older = full();
    delete older.visit_change_requests;
    const kinds = new Set(rowsOf(older, WEB_ATTENTION_PATHS).map((row) => row.kind));
    expect(kinds.has('visit_change_request')).toBe(false);
    expect(kinds.size).toBe(6);
  });

  it('open the record each names, on the web', () => {
    const hrefs = Object.fromEntries(
      rowsOf(full(), WEB_ATTENTION_PATHS).map((row) => [row.key, row.href]),
    );
    expect(hrefs).toEqual({
      'sos-sos-1': '/sos/sos-1',
      'overage-ovr-1': '/approvals/ovr-1',
      'visit-visit-1': '/scheduling/visit-1',
      'change-visit-2': '/scheduling/visit-2',
      // A call closed without a departure is decided on the call (§39) …
      'unbilled-sos-sos-2': '/sos/sos-2',
      // … anything else is issued by the billing run, the site already chosen.
      'unbilled-quote-quote-1': '/finance?run=1&site_id=site-2',
      'late-cust-1': '/customers/c/cust-1',
      'lead-lead-1': '/crm/leads/lead-1',
    });
  });

  it('open the same records on the phone', () => {
    const hrefs = Object.fromEntries(
      rowsOf(full(), PHONE_ATTENTION_PATHS).map((row) => [row.key, row.href]),
    );
    expect(hrefs).toEqual({
      'sos-sos-1': '/staff/sos/sos-1',
      'overage-ovr-1': '/staff/approvals/ovr-1',
      'visit-visit-1': '/staff/visits/visit-1',
      'change-visit-2': '/staff/visits/visit-2',
      'unbilled-sos-sos-2': '/staff/sos/sos-2',
      'unbilled-quote-quote-1': '/staff/finance?run=1&site_id=site-2',
      'late-cust-1': '/staff/customers/c/cust-1',
      'lead-lead-1': '/staff/crm/leads/lead-1',
    });
  });

  it('name the record and say why it is here', () => {
    const rows = rowsOf(full(), WEB_ATTENTION_PATHS);
    const sos = rows.find((row) => row.key === 'sos-sos-1')!;
    expect(sos.label).toBe('קפה צפון');
    // Past its arrival target, and open six hours past its commitment (§39).
    expect(sos.flags).toEqual(['חלף היעד', 'פתוחה מעל 6 שעות']);
    const undecided = rows.find((row) => row.key === 'unbilled-sos-sos-2')!;
    expect(undecided.detail).toContain('נסגרה בלי חתימת יציאה — ממתינה להחלטתך');
    const change = rows.find((row) => row.key === 'change-visit-2')!;
    expect(change.label).toBe('קפה צפון');
    expect(change.detail).toBe(
      'הביקור: d:2026-10-12 · t:09:00:00 · מבוקש: d:2026-10-19 · סגורים לשיפוץ · דנה, i:2026-09-27T08:00:00Z',
    );
    const late = rows.find((row) => row.key === 'late-cust-1')!;
    expect(late.label).toBe('רשת קפה');
    expect(late.detail).toContain('m:1180.00 כולל מע״מ');
    expect(late.detail).toContain('חיוב אחד עבר את מועד התשלום (d:2026-08-31)');
  });

  it('carry whose move each waits on, for the "ממתין לך" / "ממתין ללקוח" split', () => {
    const byKind = new Map(rowsOf(full(), WEB_ATTENTION_PATHS).map((row) => [row.kind, row]));
    // Everything the feed carries today is the owner's move but a late payment.
    for (const kind of [
      'open_sos',
      'overage_awaiting_review',
      'unassigned_visit_tomorrow',
      'visit_change_request',
      'unbilled_work',
      'overdue_lead',
    ] as const) {
      expect(byKind.get(kind)?.audience, kind).toBe('owner');
    }
    expect(byKind.get('late_customer')?.audience).toBe('customer');
  });
});

/**
 * The classification behind the split (DECISIONS.md §28, amended 2026-09-29):
 * whose move a row waits on. The feed's overages are all past the customer's
 * yes — the server reads `status = 'approved'` alone — so the default for an
 * overage is the owner's review; a screen listing one still waiting for the
 * customer says so and gets the customer's group.
 */
describe('whose move a row waits on', () => {
  it('sends the owner every kind but a late payment', () => {
    const expected: Record<AttentionKind, 'owner' | 'customer'> = {
      open_sos: 'owner',
      overage_awaiting_review: 'owner',
      unassigned_visit_tomorrow: 'owner',
      visit_change_request: 'owner',
      unbilled_work: 'owner',
      late_customer: 'customer',
      overdue_lead: 'owner',
    };
    for (const [kind, audience] of Object.entries(expected)) {
      expect(attentionAudience(kind as AttentionKind), kind).toBe(audience);
    }
  });

  it('sends an overage to the group of whoever it waits on', () => {
    expect(attentionAudience('overage_awaiting_review', 'owner_review')).toBe('owner');
    expect(attentionAudience('overage_awaiting_review', 'customer')).toBe('customer');
    // The state matters only for an overage.
    expect(attentionAudience('late_customer', 'owner_review')).toBe('customer');
    expect(attentionAudience('open_sos', 'customer')).toBe('owner');
  });

  it("names the two groups in the owner's words", () => {
    expect(ATTENTION_AUDIENCE_LABELS).toEqual({
      owner: 'ממתין לך',
      customer: 'ממתין ללקוח',
    });
  });
});

describe('the rows, continued', () => {
  it('end a long kind with one row that opens its full list', () => {
    const attention = empty();
    attention.open_sos = {
      count: 9,
      items: Array.from({ length: 9 }, (_, index) => ({
        ...full().open_sos.items[0]!,
        id: `sos-${String(index)}`,
        long_open: false,
      })),
    };
    const rows = rowsOf(attention, WEB_ATTENTION_PATHS);
    expect(rows).toHaveLength(6);
    expect(rows.slice(0, 5).every((row) => !row.more)).toBe(true);
    expect(rows[5]).toMatchObject({ more: true, label: 'ועוד 4', href: '/sos?open=1' });
  });
});

// ---------------------------------------------------------------------------
// Every address a row can open is a screen that exists.
// ---------------------------------------------------------------------------

const WEB_APP = fileURLToPath(new URL('../../apps/admin-web/src/app/', import.meta.url));
const PHONE_APP = fileURLToPath(new URL('../../apps/mobile-app/app/', import.meta.url));

const pathOf = (href: string): string[] =>
  href
    .split(/[?#]/)[0]!
    .split('/')
    .filter((segment) => segment !== '');

const directories = (dir: string): string[] =>
  readdirSync(dir).filter((name) => statSync(join(dir, name)).isDirectory());

/** Next's app router: route groups are transparent, `[x]` matches one segment. */
function webPageExists(dir: string, segments: readonly string[]): boolean {
  if (segments.length === 0) {
    if (existsSync(join(dir, 'page.tsx'))) return true;
    return directories(dir)
      .filter((name) => name.startsWith('('))
      .some((group) => webPageExists(join(dir, group), segments));
  }
  const [head, ...rest] = segments;
  return directories(dir).some((name) => {
    if (name.startsWith('(')) return webPageExists(join(dir, name), segments);
    if (name === head || /^\[[^.]+\]$/.test(name)) return webPageExists(join(dir, name), rest);
    return false;
  });
}

/** expo-router: `a/b.tsx`, `a/b/index.tsx`, and `[x]` for one segment. */
function phoneRouteExists(dir: string, segments: readonly string[]): boolean {
  const [head, ...rest] = segments;
  if (head === undefined) return existsSync(join(dir, 'index.tsx'));
  const candidates = [head, ...readdirSync(dir).filter((name) => /^\[[^.]+\](\.tsx)?$/.test(name))];
  return candidates.some((name) => {
    const base = name.replace(/\.tsx$/, '');
    if (rest.length === 0 && existsSync(join(dir, `${base}.tsx`))) return true;
    const sub = join(dir, base);
    return existsSync(sub) && statSync(sub).isDirectory() && phoneRouteExists(sub, rest);
  });
}

function everyHref(paths: AttentionPaths): string[] {
  return [
    paths.sos('x'),
    paths.sosList,
    paths.overage('x'),
    paths.overageList,
    paths.visit('x'),
    paths.visitList('2026-09-28'),
    paths.changeRequests,
    paths.billingRun('x'),
    paths.billingRun(null),
    paths.balances,
    paths.customer('x'),
    paths.lead('x'),
    paths.overdueLeads,
  ];
}

describe('every address a row opens', () => {
  it('is a page of the web application', () => {
    for (const href of everyHref(WEB_ATTENTION_PATHS)) {
      expect(webPageExists(WEB_APP, pathOf(href)), href).toBe(true);
    }
  });

  it('is a screen of the phone application', () => {
    for (const href of everyHref(PHONE_ATTENTION_PATHS)) {
      expect(phoneRouteExists(PHONE_APP, pathOf(href)), href).toBe(true);
    }
  });

  it('and the resolvers are not vacuous', () => {
    expect(webPageExists(WEB_APP, ['no-such-screen'])).toBe(false);
    expect(phoneRouteExists(PHONE_APP, ['staff', 'no-such-screen'])).toBe(false);
  });
});
