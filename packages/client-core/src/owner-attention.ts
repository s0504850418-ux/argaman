import type { OwnerAttention } from '@argaman/api-client';
import { businessDate } from '@argaman/business-rules';
import { LEAD_STAGE_LABELS, labelFor } from '@argaman/shared-types';

/**
 * The rows of "what needs me now", the first layer of the owner's home
 * (owner instruction, 2026-09-27, evening), on either surface.
 *
 * The web and the phone show the same rows from the same endpoint
 * (DECISIONS.md §18: the owner's phone mirrors the web), so the rows are built
 * once, here, and each surface supplies only its own addresses and its own
 * formatting. The kinds come in the owner's order; a kind with nothing in it adds
 * no row — that is the whole of "a row with no content disappears" — and a
 * kind with more than a few ends in a row that opens its full list.
 *
 * Each row opens the record it names:
 *
 *   * an open emergency call → the call;
 *   * an overage approved and waiting for management → the overage, where the
 *     review is given;
 *   * a visit tomorrow with no technician → the visit, where technicians are
 *     assigned;
 *   * a customer's request to move a future visit (round 2a item 8,
 *     2026-09-29) → the visit, where the request is shown;
 *   * finished work not billed → the call, when it lacks the times a charge
 *     is priced from (a closing without a departure waits for management,
 *     §39); otherwise the billing run, with the site already chosen;
 *   * a customer late in paying → the customer card;
 *   * a lead whose follow-up has passed → the lead.
 */

export type AttentionKind =
  | 'open_sos'
  | 'overage_awaiting_review'
  | 'unassigned_visit_tomorrow'
  | 'visit_change_request'
  | 'unbilled_work'
  | 'late_customer'
  | 'overdue_lead';

/** What each kind is called on the screen, in the owner's words. */
export const ATTENTION_KIND_LABELS: Readonly<Record<AttentionKind, string>> = {
  open_sos: 'קריאת חירום פתוחה',
  overage_awaiting_review: 'חריגה שאושרה וממתינה לך',
  unassigned_visit_tomorrow: 'ביקור מחר בלי טכנאי משובץ',
  visit_change_request: 'בקשה לשינוי מועד ביקור',
  unbilled_work: 'עבודה שהסתיימה ולא חויבה',
  late_customer: 'לקוח באיחור בתשלום',
  overdue_lead: 'ליד שמועד המעקב שלו עבר',
};

/** Whose move a row waits on (DECISIONS.md §28, amended 2026-09-29). */
export type AttentionAudience = 'owner' | 'customer';

/** The two group headings of "דורש טיפול" on the owner's home. */
export const ATTENTION_AUDIENCE_LABELS: Readonly<Record<AttentionAudience, string>> = {
  owner: 'ממתין לך',
  customer: 'ממתין ללקוח',
};

/**
 * Which of the two groups a row belongs to — "ממתין לך", the owner's own next
 * move, or "ממתין ללקוח", a move only the customer can make (§28, amended
 * 2026-09-29).
 *
 * A late payment is the customer's move. An overage depends on where it
 * stands: one still waiting for the customer's approval is the customer's,
 * one the customer approved and management has not reviewed is the owner's.
 * The attention feed carries only the latter (`server-core/owner-attention.ts`
 * reads `status = 'approved'` alone), so `overageWaitsOn` defaults to the
 * owner's review; a caller listing a pending customer approval says so.
 * Everything else — an open emergency, a visit with nobody assigned, a change
 * request the office must answer, unbilled work, an overdue lead — is the
 * owner's.
 */
export function attentionAudience(
  kind: AttentionKind,
  overageWaitsOn: 'customer' | 'owner_review' = 'owner_review',
): AttentionAudience {
  if (kind === 'late_customer') return 'customer';
  if (kind === 'overage_awaiting_review' && overageWaitsOn === 'customer') return 'customer';
  return 'owner';
}

/** Where a row leads, on one surface. */
export interface AttentionPaths {
  sos: (id: string) => string;
  sosList: string;
  overage: (id: string) => string;
  overageList: string;
  visit: (id: string) => string;
  visitList: (date: string) => string;
  /** Every open request to move a visit (round 2a item 8). */
  changeRequests: string;
  billingRun: (siteId: string | null) => string;
  balances: string;
  customer: (id: string) => string;
  lead: (id: string) => string;
  overdueLeads: string;
}

export const WEB_ATTENTION_PATHS: AttentionPaths = {
  sos: (id) => `/sos/${id}`,
  sosList: '/sos?open=1',
  overage: (id) => `/approvals/${id}`,
  overageList: '/approvals?status=approved',
  visit: (id) => `/scheduling/${id}`,
  visitList: (date) => `/scheduling?from=${date}&to=${date}`,
  changeRequests: '/scheduling/change-requests',
  billingRun: (siteId) =>
    siteId === null ? '/finance?run=1' : `/finance?run=1&site_id=${encodeURIComponent(siteId)}`,
  balances: '/finance#balances',
  customer: (id) => `/customers/c/${id}`,
  lead: (id) => `/crm/leads/${id}`,
  overdueLeads: '/crm/leads?follow_up=overdue',
};

export const PHONE_ATTENTION_PATHS: AttentionPaths = {
  sos: (id) => `/staff/sos/${id}`,
  sosList: '/staff/sos',
  overage: (id) => `/staff/approvals/${id}`,
  overageList: '/staff/approvals',
  visit: (id) => `/staff/visits/${id}`,
  visitList: () => '/staff/visits',
  // The phone's visit board; each request is opened from its own row.
  changeRequests: '/staff/visits',
  billingRun: (siteId) =>
    siteId === null
      ? '/staff/finance?run=1'
      : `/staff/finance?run=1&site_id=${encodeURIComponent(siteId)}`,
  balances: '/staff/finance',
  customer: (id) => `/staff/customers/c/${id}`,
  lead: (id) => `/staff/crm/leads/${id}`,
  overdueLeads: '/staff/crm/leads?follow_up=overdue',
};

/** The surface's own formatting of the four kinds of value a row shows. */
export interface AttentionFormat {
  instant: (iso: string) => string;
  money: (amount: string) => string;
  /** A business date, `YYYY-MM-DD`. */
  date: (date: string) => string;
  /** A time of day, `HH:MM[:SS]`. */
  time: (time: string) => string;
}

export interface AttentionRow {
  key: string;
  kind: AttentionKind;
  /** "ממתין לך" or "ממתין ללקוח" (§28, amended 2026-09-29). */
  audience: AttentionAudience;
  /** The kind, in words. */
  what: string;
  /** The record: a site, a customer, a lead — or "ועוד N" for the full list. */
  label: string;
  href: string;
  detail: string;
  /** Short warnings that must stand out: a missed target, a call open too long. */
  flags: string[];
  /** The row that opens a kind's full list rather than one record. */
  more: boolean;
}

/** How many rows of one kind are shown before the row that opens the rest. */
export const ATTENTION_ROWS_SHOWN = 5;

type UnbilledKind = OwnerAttention['unbilled_work']['items'][number]['kind'];

const UNBILLED_KIND: Readonly<Record<UnbilledKind, { label: string; finished: string }>> = {
  sos: { label: 'קריאת חירום', finished: 'נסגרה' },
  overage: { label: 'זמן נוסף שנסקר', finished: 'נסקר' },
  quote: { label: 'הצעת מחיר שאושרה', finished: 'אושרה' },
  surcharge: { label: 'תוספת שאושרה', finished: 'אושרה' },
};

const joined = (parts: readonly (string | null)[]): string =>
  parts.filter((part) => part !== null).join(' · ');

export function ownerAttentionRows(
  attention: OwnerAttention,
  options: {
    paths: AttentionPaths;
    format: AttentionFormat;
    /** DECISIONS.md §39's threshold, as the summary reports it. */
    longOpenHours: number;
    now: Date;
    rowsShown?: number;
  },
): AttentionRow[] {
  const { paths, format } = options;
  const shownPerKind = options.rowsShown ?? ATTENTION_ROWS_SHOWN;
  const nowMs = options.now.getTime();
  const rows: AttentionRow[] = [];

  function add<TItem>(
    kind: AttentionKind,
    list: { count: number; items: TItem[] },
    row: (item: TItem) => Pick<AttentionRow, 'key' | 'label' | 'href' | 'detail'> & {
      flags?: string[];
    },
    fullList: string,
  ): void {
    const what = ATTENTION_KIND_LABELS[kind];
    // Every overage the feed carries already has the customer's yes and waits
    // for the owner's review, so the default classification is right for it.
    const audience = attentionAudience(kind);
    const shown = list.items.slice(0, shownPerKind);
    for (const item of shown) {
      const built = row(item);
      rows.push({ kind, what, audience, flags: [], more: false, ...built });
    }
    const rest = list.count - shown.length;
    if (rest > 0) {
      rows.push({
        key: `${kind}-more`,
        kind,
        what,
        audience,
        label: `ועוד ${String(rest)}`,
        href: fullList,
        detail: 'הרשימה המלאה',
        flags: [],
        more: true,
      });
    }
  }

  add(
    'open_sos',
    attention.open_sos,
    (call) => ({
      key: `sos-${call.id}`,
      label: call.site_name,
      href: paths.sos(call.id),
      detail: `נפתחה ${format.instant(call.requested_at)} · יעד הגעה ${format.instant(call.arrival_target_at)}`,
      flags: [
        ...(new Date(call.arrival_target_at).getTime() < nowMs ? ['חלף היעד'] : []),
        // Open six hours past the commitment start: on this list the same day (§39).
        ...(call.long_open ? [`פתוחה מעל ${String(options.longOpenHours)} שעות`] : []),
      ],
    }),
    paths.sosList,
  );

  add(
    'overage_awaiting_review',
    attention.overages_awaiting_review,
    (overage) => ({
      key: `overage-${overage.id}`,
      label: overage.site_name,
      href: paths.overage(overage.id),
      detail: joined([
        overage.reason,
        `${format.money(overage.estimated_extra_cost)} לפני מע״מ`,
        overage.approved_at === null ? null : `אושרה ${format.instant(overage.approved_at)}`,
      ]),
    }),
    paths.overageList,
  );

  const tomorrow = attention.unassigned_visits_tomorrow.date;
  add(
    'unassigned_visit_tomorrow',
    attention.unassigned_visits_tomorrow,
    (visit) => ({
      key: `visit-${visit.id}`,
      label: visit.site_name,
      href: paths.visit(visit.id),
      detail: `${format.date(tomorrow)} · ${format.time(visit.scheduled_start_time)}`,
    }),
    paths.visitList(tomorrow),
  );

  // Optional for a server older than the list (round 2a item 8).
  if (attention.visit_change_requests !== undefined) {
    add(
      'visit_change_request',
      attention.visit_change_requests,
      (visit) => ({
        key: `change-${visit.id}`,
        label: visit.site_name,
        href: paths.visit(visit.id),
        detail: joined([
          `הביקור: ${format.date(visit.scheduled_date)} · ${format.time(visit.scheduled_start_time)}`,
          visit.requested_date === null ? null : `מבוקש: ${format.date(visit.requested_date)}`,
          visit.note,
          `${visit.responded_by_name}, ${format.instant(visit.responded_at)}`,
        ]),
      }),
      paths.changeRequests,
    );
  }

  add(
    'unbilled_work',
    attention.unbilled_work,
    (work) => ({
      key: `unbilled-${work.kind}-${work.id}`,
      label: work.site_name,
      href: work.needs_the_call ? paths.sos(work.id) : paths.billingRun(work.site_id),
      detail: joined([
        UNBILLED_KIND[work.kind].label,
        work.awaiting_decision
          ? 'נסגרה בלי חתימת יציאה — ממתינה להחלטתך'
          : work.needs_the_call
            ? 'נסגרה בלי הגעה רשומה'
            : null,
        work.amount === null ? null : `${format.money(work.amount)} לפני מע״מ`,
        work.finished_at === null
          ? null
          : `${UNBILLED_KIND[work.kind].finished} ${format.instant(work.finished_at)}`,
      ]),
    }),
    paths.billingRun(null),
  );

  add(
    'late_customer',
    attention.late_customers,
    (customer) => {
      const dueDate = format.date(businessDate(new Date(customer.oldest_charge_due_at)));
      return {
        key: `late-${customer.customer_id}`,
        label: customer.customer_name,
        href: paths.customer(customer.customer_id),
        detail: joined([
          `${format.money(customer.overdue_amount)} כולל מע״מ`,
          customer.charge_count === 1
            ? `חיוב אחד עבר את מועד התשלום (${dueDate})`
            : `${String(customer.charge_count)} חיובים עברו את מועד התשלום, הוותיק ${dueDate}`,
          `הוותיק מ-${format.date(businessDate(new Date(customer.oldest_charge_at)))}`,
        ]),
      };
    },
    paths.balances,
  );

  add(
    'overdue_lead',
    attention.overdue_leads,
    (lead) => ({
      key: `lead-${lead.id}`,
      label: lead.business_name,
      href: paths.lead(lead.id),
      detail: joined([
        `מועד המעקב: ${format.instant(lead.next_follow_up_at)}`,
        labelFor(LEAD_STAGE_LABELS, lead.stage),
      ]),
    }),
    paths.overdueLeads,
  );

  return rows;
}
