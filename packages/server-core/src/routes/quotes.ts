import { evaluateQuoteTransition } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { QuoteOutcome, QuoteSource, RequestContext, SiteId } from '@argaman/shared-types';
import {
  approveQuoteSchema,
  createQuoteSchema,
  listQuotesQuerySchema,
  recordQuoteOutcomeSchema,
} from '@argaman/shared-validation';
import type {
  ApproveQuoteInput,
  CreateQuoteInput,
  ListQuotesQuery,
  RecordQuoteOutcomeInput,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { recordBusinessEvent } from '../events.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { decodeInstantCursor, nextInstantCursor, toIsoString } from '../pagination.ts';
import { loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Quotes.
 *
 * The shortest way to say what this is: **the system never negotiates a quote
 * and never digitally approves one.** STATE_MACHINES.md section 5 has the deal
 * closed by telephone or WhatsApp and merely recorded here, so there is no
 * send, no customer decision and no acceptance link anywhere in this file —
 * only who recorded what, and when.
 *
 * Two rules carry the weight:
 *
 *   * **A non-standard price needs management approval before the quote can be
 *     recorded as closed.** Section 5 says "before", and means it: the
 *     approval precedes the deal rather than ratifying it afterwards. Enforced
 *     by the shared evaluator, by the check below, and by a table constraint —
 *     three layers, because this is the one place where office staff could
 *     otherwise commit the business to a price nobody senior agreed.
 *   * **An accepted quote has a price.** Otherwise the billing run has an
 *     accepted quote it can never turn into a charge.
 *
 * Customers never see quotes at all: PERMISSION_MATRIX.md has no quote row on
 * the customer side, so default-deny applies, and the RLS policy grants select
 * to owner_admin and office_staff alone.
 */

interface QuoteRow {
  id: string;
  site_id: string | null;
  site_name: string | null;
  lead_id: string | null;
  lead_business_name: string | null;
  source: QuoteSource;
  description: string;
  is_standard: boolean;
  management_approved_by: string | null;
  management_approved_at: Date | null;
  closed_outside_system: boolean;
  closed_by_employee_id: string | null;
  closed_at: Date | null;
  outcome: QuoteOutcome;
  agreed_price: string | null;
  created_by_employee_id: string;
  created_at: Date;
}

const QUOTE_COLUMNS = `q.id, q.site_id, s.name as site_name,
        q.lead_id, l.business_name as lead_business_name, q.source::text as source,
        q.description, q.is_standard, q.management_approved_by, q.management_approved_at,
        q.closed_outside_system, q.closed_by_employee_id, q.closed_at,
        q.outcome::text as outcome, q.agreed_price::text as agreed_price,
        q.created_by_employee_id, q.created_at`;

async function loadQuote(sql: SqlExecutor, id: string): Promise<QuoteRow> {
  const rows = await sql.query<QuoteRow>(
    `select ${QUOTE_COLUMNS}
       from public.quotes q
       left join public.sites s on s.id = q.site_id
       left join public.leads l on l.id = q.lead_id
      where q.id = $1 and q.deleted_at is null`,
    [id],
  );
  const quote = rows[0];
  if (quote === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הצעת המחיר לא נמצאה.');
  }
  return quote;
}

function serialiseQuote(quote: QuoteRow) {
  return {
    id: quote.id,
    site_id: quote.site_id,
    site_name: quote.site_name,
    lead_id: quote.lead_id,
    lead_business_name: quote.lead_business_name,
    source: quote.source,
    description: quote.description,
    is_standard: quote.is_standard,
    management_approved_by: quote.management_approved_by,
    management_approved_at:
      quote.management_approved_at === null ? null : toIsoString(quote.management_approved_at),
    closed_outside_system: quote.closed_outside_system,
    closed_by_employee_id: quote.closed_by_employee_id,
    closed_at: quote.closed_at === null ? null : toIsoString(quote.closed_at),
    outcome: quote.outcome,
    agreed_price: quote.agreed_price,
    created_by_employee_id: quote.created_by_employee_id,
    created_at: toIsoString(quote.created_at),
  };
}

function employeeIdOf(context: RequestContext): string {
  if (context.actor.kind !== 'employee') {
    throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
  }
  return context.actor.employeeId;
}

export const createQuoteRoute: RouteDefinition<CreateQuoteInput, never> = {
  method: 'POST',
  pattern: '/quotes',
  bodySchema: createQuoteSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    /*
     * A quote belongs to a site or to a pre-customer lead.
     *
     * The schema refuses both and refuses neither, so exactly one of these two
     * branches runs. A lead-owned quote carries no `siteId` into the
     * authorization check — not as an omission, but because a lead has no
     * tenant to be checked against, and CRM is confined to the same two roles
     * that hold the quote rows anyway.
     */
    const siteId = body.site_id == null ? null : asBranded<SiteId>(body.site_id);
    const leadId = body.lead_id ?? null;

    // The matrix separates standard from non-standard creation, so the check
    // asks about the one actually being made rather than collapsing them.
    // Checked before the site is loaded, so that somebody with no right to
    // quote anything cannot learn which site ids exist by the answer they get.
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'quotes',
      action: body.is_standard ? 'create_standard' : 'create_non_standard',
      ...(siteId === null ? {} : { siteId }),
    });

    if (siteId !== null) {
      await loadSite(database, siteId);
    } else {
      // Raising a quote against a lead is a CRM act as well as a quote act, so
      // it needs both authorities rather than either one alone.
      assertAuthorized({
        actor: context.actor,
        tenant: context.tenant,
        resource: 'leads',
        action: 'update',
      });
      await assertLeadIsOpen(database, leadId!);
    }

    const employeeId = employeeIdOf(context);

    const created = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `insert into public.quotes
           (site_id, lead_id, source, description, is_standard, agreed_price, outcome,
            created_by_employee_id, client_change_id)
         values ($1, $2, $3::public.quote_source, $4, $5, $6::numeric, 'pending', $7, $8)
         returning id`,
        [
          siteId,
          leadId,
          body.source,
          body.description,
          body.is_standard,
          body.agreed_price ?? null,
          employeeId,
          body.client_change_id ?? null,
        ],
      );

      const quoteId = rows[0]!.id;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.QUOTE_CREATED,
        entityType: 'quotes',
        entityId: quoteId,
        siteId,
        newValue: {
          source: body.source,
          is_standard: body.is_standard,
          agreed_price: body.agreed_price ?? null,
          lead_id: leadId,
        },
      });

      if (leadId !== null) {
        // The lead's own timeline says a quote was raised, so somebody reading
        // the conversation sees it beside the calls and the notes rather than
        // having to know that quotes are a separate screen.
        await tx.query(
          `insert into public.lead_activities
             (lead_id, activity_type, actor_employee_id, new_value)
           values ($1, 'quote_linked', $2, $3)`,
          [
            leadId,
            employeeId,
            JSON.stringify({ quote_id: quoteId, is_standard: body.is_standard }),
          ],
        );
      }

      return loadQuote(tx, quoteId);
    });

    return { status: 201, body: success(serialiseQuote(created), meta) };
  },
};

/**
 * A lead that can still be quoted.
 *
 * Refused for a lead that is lost or already converted: the first has no deal
 * to price, and the second is a customer, so the quote belongs to their site.
 */
async function assertLeadIsOpen(sql: SqlExecutor, leadId: string): Promise<void> {
  const rows = await sql.query<{ id: string; stage: string; converted_at: Date | null }>(
    `select id, stage::text as stage, converted_at
       from public.leads where id = $1 and deleted_at is null`,
    [leadId],
  );
  const lead = rows[0];
  if (lead === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הליד לא נמצא.', { field: 'lead_id' });
  }
  if (lead.stage === 'lost') {
    throw new ApiError(
      API_ERROR_CODES.INVALID_STATUS_TRANSITION,
      'לא ניתן לפתוח הצעת מחיר לליד שנסגר ללא עסקה.',
      { field: 'lead_id' },
    );
  }
  if (lead.converted_at !== null) {
    throw new ApiError(
      API_ERROR_CODES.CONFLICT,
      'הליד כבר הומר ללקוח. פתחו את ההצעה על הסניף שנוצר.',
      { field: 'lead_id' },
    );
  }
}

/**
 * Management approval for a non-standard price.
 *
 * `owner_admin` only — PERMISSION_MATRIX.md gives office_staff the create rows
 * for a non-standard quote but explicitly withholds the approval, which is the
 * whole point of separating them: the person who writes the price is not the
 * person who sanctions it.
 *
 * Added under the additive rule in API_CONTRACTS.md section 7. Section 4 names
 * no endpoint, but the matrix has the row and the table requires the value
 * before a non-standard quote can close, so there has to be a way to set it.
 */
export const approveQuoteRoute: RouteDefinition<ApproveQuoteInput, never> = {
  method: 'POST',
  pattern: '/quotes/:id/approve',
  bodySchema: approveQuoteSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const quote = await loadQuote(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'quotes',
      action: 'approve_non_standard',
      ...(quote.site_id === null ? {} : { siteId: asBranded<SiteId>(quote.site_id) }),
    });

    const employeeId = employeeIdOf(context);

    if (quote.is_standard) {
      // Nothing to sanction. Saying so is better than recording an approval
      // that means nothing and muddies the audit trail.
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'הצעת מחיר לפי מחירון אינה דורשת אישור הנהלה.',
      );
    }

    if (quote.outcome !== 'pending') {
      throw new ApiError(
        API_ERROR_CODES.INVALID_STATUS_TRANSITION,
        'לא ניתן לאשר הצעת מחיר שכבר נסגרה.',
      );
    }

    const approved = await database.transaction(async (tx) => {
      await tx.query(
        `update public.quotes
            set management_approved_by = $2, management_approved_at = now()
          where id = $1 and management_approved_by is null`,
        [quote.id, employeeId],
      );

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.QUOTE_APPROVED,
        entityType: 'quotes',
        entityId: quote.id,
        siteId: quote.site_id === null ? null : asBranded<SiteId>(quote.site_id),
        previousValue: { management_approved_by: quote.management_approved_by },
        newValue: { management_approved_by: employeeId, note: body.note },
      });

      return loadQuote(tx, quote.id);
    });

    return { status: 200, body: success(serialiseQuote(approved), meta) };
  },
};

/**
 * Recording what was agreed.
 *
 * Authorized under the same create row the quote was opened with. The matrix
 * names no separate "record outcome" action, and STATE_MACHINES.md section 5
 * says the outcome is "recorded by any authorized staff member" — which is
 * exactly the two roles that hold those rows. Reusing the row adds no
 * permission; inventing one would.
 */
export const recordQuoteOutcomeRoute: RouteDefinition<RecordQuoteOutcomeInput, never> = {
  method: 'POST',
  pattern: '/quotes/:id/record-outcome',
  bodySchema: recordQuoteOutcomeSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const quote = await loadQuote(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'quotes',
      action: quote.is_standard ? 'create_standard' : 'create_non_standard',
      ...(quote.site_id === null ? {} : { siteId: asBranded<SiteId>(quote.site_id) }),
    });

    // Narrowed here rather than through a helper, because the evaluator needs
    // the employee role and not only the id.
    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    const employeeId = context.actor.employeeId;

    const verdict = evaluateQuoteTransition({
      from: quote.outcome,
      to: body.outcome,
      actor: { kind: 'employee', role: context.actor.role, isAssignedToRecord: true },
      isStandard: quote.is_standard,
      hasManagementApproval: quote.management_approved_by !== null,
    });

    if (!verdict.ok) {
      throw new ApiError(verdict.code, verdict.message, {
        ...(verdict.field ? { field: verdict.field } : {}),
      });
    }

    const agreedPrice = body.agreed_price ?? quote.agreed_price;

    if (body.outcome === 'accepted' && agreedPrice === null) {
      // An accepted quote with no figure is one the billing run could never
      // turn into a charge. The table refuses it too.
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'יש לציין את המחיר שסוכם.', {
        field: 'agreed_price',
      });
    }

    const recorded = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `update public.quotes
            set outcome = $2::public.quote_outcome,
                agreed_price = $3::numeric,
                closed_by_employee_id = $4,
                closed_at = now()
          where id = $1 and outcome = 'pending'
          returning id`,
        [quote.id, body.outcome, agreedPrice, employeeId],
      );

      if (rows[0] === undefined) {
        // Somebody recorded it between the load and this statement.
        throw new ApiError(
          API_ERROR_CODES.INVALID_STATUS_TRANSITION,
          'תוצאת הצעת המחיר כבר נרשמה.',
        );
      }

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.QUOTE_RECORDED,
        entityType: 'quotes',
        entityId: quote.id,
        siteId: quote.site_id === null ? null : asBranded<SiteId>(quote.site_id),
        previousValue: { outcome: quote.outcome },
        newValue: { outcome: body.outcome, agreed_price: agreedPrice, note: body.note },
      });

      await recordBusinessEvent(tx, {
        type: 'quote_recorded',
        relatedEntityType: 'quotes',
        relatedEntityId: quote.id,
        siteId: quote.site_id === null ? null : asBranded<SiteId>(quote.site_id),
        payload: { outcome: body.outcome, agreed_price: agreedPrice },
      });

      return loadQuote(tx, quote.id);
    });

    return { status: 200, body: success(serialiseQuote(recorded), meta) };
  },
};

export const listQuotesRoute: RouteDefinition<never, ListQuotesQuery> = {
  method: 'GET',
  pattern: '/quotes',
  querySchema: listQuotesQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'quotes',
      action: 'read',
      ...(query.site_id ? { siteId: asBranded<SiteId>(query.site_id) } : {}),
    });

    const cursor = decodeInstantCursor(query.cursor);
    const rows = await database.query<QuoteRow>(
      `select ${QUOTE_COLUMNS}
         from public.quotes q
         left join public.sites s on s.id = q.site_id
         left join public.leads l on l.id = q.lead_id
        where q.deleted_at is null${demoFilter(context, 'q')}
          and ($1::uuid is null or q.site_id = $1::uuid)
          and ($2::text is null or q.outcome::text = $2::text)
          and ($3::boolean is not true or q.outcome = 'pending')
          -- Tenant scope. A lead quote has no site, so a caller without
          -- tenant-wide reach sees none of them — which is correct rather
          -- than incidental: the matrix gives no customer role a quote row
          -- at all, and CRM is management and the office alone.
          and ($4::boolean or (q.site_id is not null and q.site_id = any($5::uuid[])))
          and ($6::uuid is null or q.lead_id = $6::uuid)
          and ($7::timestamptz is null or (q.created_at, q.id) < ($7::timestamptz, $9::uuid))
        order by q.created_at desc, q.id desc
        limit $8`,
      [
        query.site_id ?? null,
        query.outcome ?? null,
        query.pending_only ?? null,
        context.tenant.allSites,
        context.tenant.allSites ? [] : context.tenant.siteIds,
        query.lead_id ?? null,
        cursor?.instant ?? null,
        query.limit,
        cursor?.id ?? null,
      ],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? await nextInstantCursor(
            database,
            { table: 'public.quotes', column: 'created_at' },
            last.id,
          )
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map(serialiseQuote) },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const getQuoteRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/quotes/:id',
  handle: async ({ context, database, params, meta }) => {
    const quote = await loadQuote(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'quotes',
      action: 'read',
      ...(quote.site_id === null ? {} : { siteId: asBranded<SiteId>(quote.site_id) }),
    });

    return { status: 200, body: success(serialiseQuote(quote), meta) };
  },
};

export const quoteRoutes = [
  createQuoteRoute,
  listQuotesRoute,
  getQuoteRoute,
  approveQuoteRoute,
  recordQuoteOutcomeRoute,
];
