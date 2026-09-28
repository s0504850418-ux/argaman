import {
  businessDate,
  canCustomerRequestVisitChange,
  canCustomerRespondToVisit,
  settlementAmount,
} from '@argaman/business-rules';
import { API_ERROR_CODES, CHARGE_TYPE_LABELS, asBranded } from '@argaman/shared-types';
import type { ChargeType, MoneyString, SiteId } from '@argaman/shared-types';
import { listPortalDocumentsQuerySchema, respondToVisitSchema } from '@argaman/shared-validation';
import type { ListPortalDocumentsQuery, RespondToVisitInput } from '@argaman/shared-validation';

import { assertAuthorized, checkAuthorization } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { ApiError } from '../errors.ts';
import { queueNotifications, recordBusinessEvent } from '../events.ts';
import { success } from '../http.ts';
import { decodeCursor, encodeCursor } from '../pagination.ts';
import { loadVisit } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';
import { businessDateSql } from '../versions-sql.ts';
import { serialiseCustomerResponse } from '../visit-responses.ts';

/**
 * The customer portal's own two endpoints (owner instruction, round 2a item
 * 8, 2026-09-29).
 *
 *   * `POST /portal/visits/:id/respond` — the customer answers their next
 *     visit: "אישור" (it suits us) or "שינוי מועד" (please move it, maybe to
 *     a date, with a note). A change request is allowed only while the visit
 *     is at least seven days away — the customer visit window — and moves
 *     nothing by itself: it puts the visit on the owner's and the office's
 *     "needs attention" lists, and a person decides.
 *   * `GET /portal/documents` — "מסמכים אחרונים": the records the portal
 *     already shows, listed together newest first. There is no document file
 *     behind any of them — the system issues charges, not tax invoices, and
 *     keeps no PDF — so a "document" here is a completed visit (its report),
 *     and for the account owner a charge and a payment.
 *
 * Staff never reach either: the answer is the customer's, and the documents
 * are the customer's view of records staff read on their own screens.
 */

// ---------------------------------------------------------------------------
// POST /portal/visits/:id/respond
// ---------------------------------------------------------------------------

interface InsertedResponseRow {
  id: string;
  visit_id: string;
  action: 'confirm' | 'request_change';
  requested_date: string | null;
  note: string | null;
  responded_at: Date;
  responded_by_name: string;
  site_name: string;
}

/** DD/MM/YYYY, the way every screen shows a date, for a notification's text. */
function displayDate(iso: string): string {
  const [year, month, day] = iso.split('-');
  return `${day ?? ''}/${month ?? ''}/${year ?? ''}`;
}

export const respondToVisitRoute: RouteDefinition<RespondToVisitInput, never> = {
  method: 'POST',
  pattern: '/portal/visits/:id/respond',
  bodySchema: respondToVisitSchema,
  // An answer is a record the office acts on; a double tap must not be two.
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const visit = await loadVisit(database, params['id']!);

    // `visits` (respond) is a customer row only, so staff are refused here,
    // and a customer is held to the sites their access list reaches.
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'visits',
      action: 'respond',
      siteId: asBranded<SiteId>(visit.site_id),
    });
    if (context.actor.kind !== 'customer_user') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    const customerUserId = context.actor.customerUserId;

    const answerable = canCustomerRespondToVisit({
      status: visit.status,
      scheduledDate: visit.scheduled_date,
      now: context.now,
    });
    if (!answerable.ok) throw new ApiError(answerable.code, answerable.message);

    const today = businessDate(context.now);
    if (body.action === 'request_change') {
      // The seven-day window, from the shared rule both portals also read.
      const window = canCustomerRequestVisitChange({
        scheduledDate: visit.scheduled_date,
        now: context.now,
      });
      if (!window.ok) throw new ApiError(window.code, window.message);

      if (body.requested_date != null && body.requested_date <= today) {
        throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'יש לבחור תאריך עתידי.', {
          field: 'requested_date',
        });
      }
    }

    const created = await database.transaction(async (tx) => {
      const rows = await tx.query<InsertedResponseRow>(
        `with inserted as (
           insert into public.visit_customer_responses
             (visit_id, site_id, customer_user_id, action, requested_date, note)
           values ($1, $2, $3, $4, $5::date, $6)
           returning id, visit_id, site_id, customer_user_id, action, requested_date, note, created_at
         )
         select i.id, i.visit_id, i.action, i.requested_date::text as requested_date, i.note,
                i.created_at as responded_at, cu.full_name as responded_by_name,
                s.name as site_name
           from inserted i
           join public.customer_users cu on cu.id = i.customer_user_id
           join public.sites s on s.id = i.site_id`,
        [
          visit.id,
          visit.site_id,
          customerUserId,
          body.action,
          body.action === 'request_change' ? (body.requested_date ?? null) : null,
          body.note ?? null,
        ],
      );
      const row = rows[0]!;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.VISIT_CUSTOMER_RESPONDED,
        entityType: 'visits',
        entityId: visit.id,
        siteId: asBranded<SiteId>(visit.site_id),
        newValue: {
          response_id: row.id,
          action: row.action,
          requested_date: row.requested_date,
          note: row.note,
          scheduled_date: visit.scheduled_date,
        },
      });

      /*
       * A change request is the one answer somebody has to act on, so the
       * owner and the office are told in their inbox as well as finding it on
       * their "needs attention" lists. A confirmation changes nobody's work
       * and tells nobody.
       */
      if (row.action === 'request_change') {
        const eventId = await recordBusinessEvent(tx, {
          type: 'visit_change_requested',
          relatedEntityType: 'visits',
          relatedEntityId: visit.id,
          siteId: asBranded<SiteId>(visit.site_id),
          payload: {
            response_id: row.id,
            scheduled_date: visit.scheduled_date,
            requested_date: row.requested_date,
          },
        });
        const office = await tx.query<{ id: string }>(
          `select id from public.employees
            where status = 'active' and deleted_at is null
              and role in ('owner_admin', 'office_staff')`,
        );
        await queueNotifications(tx, {
          businessEventId: eventId,
          title: 'בקשה לשינוי מועד ביקור',
          body:
            `${row.site_name} · הביקור ב-${displayDate(visit.scheduled_date)}` +
            (row.requested_date === null ? '' : ` · מבוקש: ${displayDate(row.requested_date)}`),
          recipients: office.map((employee) => ({
            type: 'employee' as const,
            id: employee.id,
            channels: ['in_app' as const],
          })),
        });
      }

      return row;
    });

    return {
      status: 201,
      body: success(
        {
          id: created.id,
          visit_id: created.visit_id,
          ...serialiseCustomerResponse(created),
        },
        meta,
      ),
    };
  },
};

// ---------------------------------------------------------------------------
// GET /portal/documents
// ---------------------------------------------------------------------------

/** Newest first; within one day the kinds sort in this (descending) order. */
const DOCUMENT_KINDS = ['visit_report', 'payment', 'charge'] as const;
type DocumentKind = (typeof DOCUMENT_KINDS)[number];

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where the next page starts: the last row's (date, kind, id), the order the
 * list is sorted in. Anything malformed starts from the beginning, like every
 * other list.
 */
function decodeDocumentCursor(
  cursor: string | null | undefined,
): { date: string; kind: DocumentKind; id: string } | null {
  const parts = decodeCursor(cursor, 3);
  if (parts === null) return null;
  const [date = '', kind = '', id = ''] = parts;
  const known = (DOCUMENT_KINDS as readonly string[]).includes(kind);
  return DATE_PATTERN.test(date) && known && ID_PATTERN.test(id)
    ? { date, kind: kind as DocumentKind, id }
    : null;
}

interface DocumentRow {
  kind: DocumentKind;
  id: string;
  document_date: string;
  site_id: string;
  site_name: string;
  charge_type: ChargeType | null;
  amount: string | null;
  vat_amount: string | null;
  charge_id: string | null;
}

function titleOf(row: DocumentRow): string {
  const chargeLabel = row.charge_type === null ? '' : CHARGE_TYPE_LABELS[row.charge_type];
  switch (row.kind) {
    case 'visit_report':
      return `דוח ביקור — ${row.site_name}`;
    case 'charge':
      return `חיוב — ${chargeLabel}`;
    case 'payment':
      return `תשלום שהתקבל — ${chargeLabel}`;
  }
}

function serialiseDocument(row: DocumentRow) {
  return {
    kind: row.kind,
    id: row.id,
    date: row.document_date,
    site_id: row.site_id,
    site_name: row.site_name,
    title: titleOf(row),
    // A charge's amount is its total with VAT — the figure the portal's
    // finance screens show and the customer pays; a payment is what was paid.
    ...(row.kind === 'charge'
      ? {
          amount: settlementAmount({
            amount: asBranded<MoneyString>(row.amount ?? '0'),
            vatAmount: asBranded<MoneyString>(row.vat_amount ?? '0'),
            status: 'unpaid',
          }),
        }
      : {}),
    ...(row.kind === 'payment' ? { amount: row.amount, charge_id: row.charge_id } : {}),
  };
}

/*
 * One read over three sources, each already cut to one page in its own
 * order before they are merged, so a page costs three short index walks and
 * never a scan of a customer's history:
 *
 *   * a completed visit, dated by its day (visits (site_id, scheduled_date));
 *   * a charge, dated by the business day it was issued;
 *   * a payment, dated by the business day it was paid.
 *
 * The money two only when `$2` — the caller holds charges and payments (R),
 * which on the customer side is the account owner alone.
 */
const DOCUMENTS_SQL = `
  with documents as (
    (select 'visit_report'::text as kind, v.id, v.scheduled_date as document_date, v.site_id,
            null::text as charge_type, null::text as amount, null::text as vat_amount,
            null::uuid as charge_id
       from public.visits v
      where v.deleted_at is null and v.status = 'completed'
        and v.site_id = any($1::uuid[])
        and ($3::date is null
             or (v.scheduled_date, 'visit_report'::text, v.id) < ($3::date, $4::text, $5::uuid))
      order by v.scheduled_date desc, v.id desc
      limit $6)
    union all
    (select 'charge'::text, c.id, ${businessDateSql('c.created_at')}, c.site_id,
            c.charge_type::text, c.amount::text, c.vat_amount::text, null::uuid
       from public.charges c
      where $2::boolean and c.site_id = any($1::uuid[])
        and ($3::date is null
             or (${businessDateSql('c.created_at')}, 'charge'::text, c.id)
                < ($3::date, $4::text, $5::uuid))
      order by ${businessDateSql('c.created_at')} desc, c.id desc
      limit $6)
    union all
    (select 'payment'::text, p.id, ${businessDateSql('p.paid_at')}, c.site_id,
            c.charge_type::text, p.amount::text, null::text, c.id
       from public.payments p
       join public.charges c on c.id = p.charge_id
      where $2::boolean and c.site_id = any($1::uuid[])
        and ($3::date is null
             or (${businessDateSql('p.paid_at')}, 'payment'::text, p.id)
                < ($3::date, $4::text, $5::uuid))
      order by ${businessDateSql('p.paid_at')} desc, p.id desc
      limit $6)
  )
  select d.kind, d.id, d.document_date::text as document_date, d.site_id, s.name as site_name,
         d.charge_type, d.amount, d.vat_amount, d.charge_id
    from documents d
    join public.sites s on s.id = d.site_id
   order by d.document_date desc, d.kind desc, d.id desc
   limit $6`;

export const listPortalDocumentsRoute: RouteDefinition<never, ListPortalDocumentsQuery> = {
  method: 'GET',
  pattern: '/portal/documents',
  querySchema: listPortalDocumentsQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    // The customer's own view of their records. Staff read the same records
    // on their own screens; this list is not one of them.
    if (context.actor.kind !== 'customer_user') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }

    const siteId = query.site_id == null ? null : asBranded<SiteId>(query.site_id);
    // Visit reports are `visits` (R); a site named is held to the access list.
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'visits',
      action: 'read',
      ...(siteId === null ? {} : { siteId }),
      ownership: { isOwnRecord: true },
    });

    // Charges and payments are the account owner's (PERMISSION_MATRIX.md,
    // customer side); a site employee's list simply has none, it is not refused.
    const mayReadMoney = (['charges', 'payments'] as const).every(
      (resource) =>
        checkAuthorization({
          actor: context.actor,
          tenant: context.tenant,
          resource,
          action: 'read',
          ownership: { isOwnRecord: true },
        }).allowed,
    );

    const siteIds = siteId === null ? context.tenant.siteIds : [siteId];
    const cursor = decodeDocumentCursor(query.cursor);
    const rows = await database.query<DocumentRow>(DOCUMENTS_SQL, [
      siteIds,
      mayReadMoney,
      cursor?.date ?? null,
      cursor?.kind ?? null,
      cursor?.id ?? null,
      query.limit,
    ]);

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? encodeCursor(last.document_date, last.kind, last.id)
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map(serialiseDocument) },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const portalRoutes = [respondToVisitRoute, listPortalDocumentsRoute];
