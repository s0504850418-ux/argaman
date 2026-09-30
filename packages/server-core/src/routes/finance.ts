import {
  addDaysToIsoDate,
  businessLocalToInstant,
  compare,
  creditCeiling,
  formatForDisplay,
  isFullSettlement,
  outstandingBalance,
  settlementAmount,
  sum,
  toMoneyString,
} from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { ChargeStatus, ChargeType, IsoDate, MoneyString, SiteId } from '@argaman/shared-types';
import {
  createCreditNoteSchema,
  listAllChargesQuerySchema,
  listChargesQuerySchema,
  listCreditNotesQuerySchema,
  recordPaymentSchema,
} from '@argaman/shared-validation';
import type {
  CreateCreditNoteInput,
  ListAllChargesQuery,
  ListChargesQuery,
  ListCreditNotesQuery,
  RecordPaymentInput,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { demoFilter } from '../demo.ts';
import { ApiError } from '../errors.ts';
import { recordBusinessEvent } from '../events.ts';
import { success } from '../http.ts';
import { decodeInstantCursor, nextInstantCursor, toIsoString } from '../pagination.ts';
import { loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Charges, payments and credit notes.
 *
 * Three invariants run through every handler here, and each is enforced twice —
 * once in this layer with a message a person can act on, and once in the
 * database where nothing can route around it.
 *
 * A charge is never recalculated. `plan_snapshot` froze the terms at the moment
 * it was issued, and this file reads that snapshot rather than the plan, so a
 * price change next month cannot alter an invoice already sent.
 *
 * A payment settles its charge in full or it does not exist. There is no
 * partially-paid state to fall into, one payment row per charge, and the
 * amount must match exactly — a mismatch is refused rather than quietly
 * corrected into a balance the rest of the system has no concept of.
 *
 * Money is a decimal string end to end. Nothing here parses one into a number.
 */

interface ChargeRow {
  id: string;
  site_id: string;
  charge_type: ChargeType;
  source_id: string;
  amount: string;
  vat_amount: string;
  plan_snapshot: unknown;
  description: string | null;
  billing_period_start: string | null;
  billing_period_end: string | null;
  status: ChargeStatus;
  payment_method: string | null;
  paid_at: Date | null;
  /** A business date; the column default is +30 days (20260927500000). */
  due_date: string;
  created_at: Date;
}

const CHARGE_COLUMNS = `id, site_id, charge_type::text as charge_type, source_id,
        amount::text as amount, vat_amount::text as vat_amount, plan_snapshot, description,
        billing_period_start, billing_period_end, status::text as status, payment_method,
        paid_at, due_date::text as due_date, created_at`;

async function loadCharge(sql: SqlExecutor, chargeId: string): Promise<ChargeRow> {
  const rows = await sql.query<ChargeRow>(
    `select ${CHARGE_COLUMNS} from public.charges where id = $1`,
    [chargeId],
  );
  const charge = rows[0];
  if (charge === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'החיוב לא נמצא.');
  }
  return charge;
}

function serialiseCharge(charge: ChargeRow) {
  return {
    id: charge.id,
    site_id: charge.site_id,
    charge_type: charge.charge_type,
    source_id: charge.source_id,
    amount: charge.amount,
    vat_amount: charge.vat_amount,
    // The figure a customer checks by hand, computed from the two stored
    // components rather than stored a third time.
    total: settlementAmount({
      amount: asBranded<MoneyString>(charge.amount),
      vatAmount: asBranded<MoneyString>(charge.vat_amount),
      status: charge.status,
    }),
    plan_snapshot: charge.plan_snapshot,
    description: charge.description,
    billing_period_start: charge.billing_period_start,
    billing_period_end: charge.billing_period_end,
    status: charge.status,
    payment_method: charge.payment_method,
    paid_at: charge.paid_at === null ? null : toIsoString(charge.paid_at),
    /*
     * Held out of the wire shape until round 2d part 3 (item ד), although the
     * column has existed — and been NOT NULL — since 20260927500000. The staff
     * screens tag an unpaid charge past it "באיחור"; the customer portal shows
     * the date alone, never the tag (owner ruling, 2026-09-30).
     */
    due_date: charge.due_date,
    created_at: toIsoString(charge.created_at),
  };
}

/**
 * A site's charges, with the balance underneath them.
 *
 * The balance is computed here rather than stored, per ERD.md section 8:
 * storing it would create a second source of truth for the same number, and
 * the stored one would eventually be the wrong one.
 */
export const listSiteChargesRoute: RouteDefinition<never, ListChargesQuery> = {
  method: 'GET',
  pattern: '/sites/:id/charges',
  querySchema: listChargesQuerySchema,
  handle: async ({ context, database, params, query, meta }) => {
    const siteId = params['id']!;
    await loadSite(database, siteId);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'charges',
      action: 'read',
      siteId: asBranded<SiteId>(siteId),
      // On the customer side the matrix gives charges to the account owner
      // alone; the site is already inside their tenant scope.
      ownership: { isOwnRecord: true },
    });

    /*
     * `from` and `to` are business days; `created_at` is an instant. Comparing
     * the two in SQL lets Postgres read the date at midnight of the session's
     * timezone, which is UTC, so a charge issued at 00:30 on the first in
     * Jerusalem fell into the previous month. The day is turned into its
     * Jerusalem midnight here, as the financial dashboard does.
     */
    const cursor = decodeInstantCursor(query.cursor);
    const rows = await database.query<ChargeRow>(
      `select ${CHARGE_COLUMNS} from public.charges
        where site_id = $1
          and ($2::text is null or status::text = $2::text)
          and ($3::timestamptz is null or created_at >= $3::timestamptz)
          and ($4::timestamptz is null or created_at < $4::timestamptz)
          and ($5::timestamptz is null or (created_at, id) < ($5::timestamptz, $7::uuid))
        order by created_at desc, id desc
        limit $6`,
      [
        siteId,
        query.status ?? null,
        query.from == null
          ? null
          : businessLocalToInstant(asBranded<IsoDate>(query.from)).toISOString(),
        query.to == null
          ? null
          : businessLocalToInstant(addDaysToIsoDate(asBranded<IsoDate>(query.to), 1)).toISOString(),
        cursor?.instant ?? null,
        query.limit,
        cursor?.id ?? null,
      ],
    );

    // The balance covers the whole site, not the filtered page: a customer
    // asking what they owe is not asking about one screen of it.
    const all = await database.query<{ amount: string; vat_amount: string; status: ChargeStatus }>(
      `select amount::text as amount, vat_amount::text as vat_amount, status::text as status
         from public.charges where site_id = $1`,
      [siteId],
    );
    const credits = await database.query<{ amount: string }>(
      `select amount::text as amount from public.credit_notes where site_id = $1`,
      [siteId],
    );

    const balance = outstandingBalance({
      charges: all.map((charge) => ({
        amount: asBranded<MoneyString>(charge.amount),
        vatAmount: asBranded<MoneyString>(charge.vat_amount),
        status: charge.status,
      })),
      creditNotes: credits.map((note) => ({ amount: asBranded<MoneyString>(note.amount) })),
    });

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? await nextInstantCursor(
            database,
            { table: 'public.charges', column: 'created_at' },
            last.id,
          )
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map(serialiseCharge), outstanding_balance: balance },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

/**
 * Every customer's charges in one list (round 2d part 3, item ב): keyset on
 * (created_at, id), each row carrying its site and customer names, so the
 * cross-customer screens read one paged list instead of sweeping up to
 * thirty per-site reads and captioning what fell off. Employee-only by
 * construction — the portal reads its own sites' lists, never a
 * cross-customer path — and the matrix's charges row then leaves it with
 * the owner alone. No balance here: a balance belongs to a site or a
 * customer, not to a page of everyone's charges.
 */
export const listAllChargesRoute: RouteDefinition<never, ListAllChargesQuery> = {
  method: 'GET',
  pattern: '/charges',
  querySchema: listAllChargesQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'charges',
      action: 'read',
    });

    const cursor = decodeInstantCursor(query.cursor);
    const rows = await database.query<
      ChargeRow & { site_name: string; customer_id: string; customer_name: string }
    >(
      `select ch.*, s.name as site_name, s.customer_id, c.name as customer_name
         from (select ${CHARGE_COLUMNS}, is_demo from public.charges) ch
         join public.sites s on s.id = ch.site_id
         join public.customers c on c.id = s.customer_id
        where ($1::text is null or ch.status = $1::text)
          and ($2::text is null or ch.charge_type = $2::text)
          and ($3::uuid is null or s.customer_id = $3::uuid)
          and ($4::uuid is null or ch.site_id = $4::uuid)
          and ($5::timestamptz is null or ch.created_at >= $5::timestamptz)
          and ($6::timestamptz is null or ch.created_at < $6::timestamptz)
          and ($7::timestamptz is null or (ch.created_at, ch.id) < ($7::timestamptz, $9::uuid))${demoFilter(context, 'ch')}
        order by ch.created_at desc, ch.id desc
        limit $8`,
      [
        query.status ?? null,
        query.charge_type ?? null,
        query.customer_id ?? null,
        query.site_id ?? null,
        query.from == null
          ? null
          : businessLocalToInstant(asBranded<IsoDate>(query.from)).toISOString(),
        query.to == null
          ? null
          : businessLocalToInstant(addDaysToIsoDate(asBranded<IsoDate>(query.to), 1)).toISOString(),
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
            { table: 'public.charges', column: 'created_at' },
            last.id,
          )
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: rows.map((charge) => ({
            ...serialiseCharge(charge),
            site_name: charge.site_name,
            customer_id: charge.customer_id,
            customer_name: charge.customer_name,
          })),
        },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

/** One charge, with the snapshot it was issued against and anything credited. */
export const getSiteChargeRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/sites/:id/charges/:chargeId',
  handle: async ({ context, database, params, meta }) => {
    const siteId = params['id']!;
    const charge = await loadCharge(database, params['chargeId']!);

    if (charge.site_id !== siteId) {
      // Reading as not-found rather than as a mismatch: confirming that the
      // charge exists under another site is itself a disclosure.
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'החיוב לא נמצא.');
    }

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'charges',
      action: 'view_financials',
      siteId: asBranded<SiteId>(siteId),
      ownership: { isOwnRecord: true },
    });

    const payments = await database.query<{
      amount: string;
      method: string;
      paid_at: Date;
      note: string | null;
    }>(
      `select amount::text as amount, method, paid_at, note
         from public.payments where charge_id = $1`,
      [charge.id],
    );

    const credits = await database.query<{ amount: string; reason: string; issued_at: Date }>(
      `select amount::text as amount, reason, issued_at
         from public.credit_notes where related_charge_id = $1 order by issued_at`,
      [charge.id],
    );

    // What is already credited, against the ceiling (DECISIONS.md section 31):
    // a remainder below zero means the credits are larger than the charge.
    const ceiling = creditCeiling({
      charge: { amount: charge.amount, vatAmount: charge.vat_amount, status: charge.status },
      alreadyCredited: credits.map((note) => note.amount),
      proposed: '0',
    });
    const creditedTotal = toMoneyString(sum(credits.map((note) => note.amount)));

    return {
      status: 200,
      body: success(
        {
          ...serialiseCharge(charge),
          payments: payments.map((payment) => ({
            amount: payment.amount,
            method: payment.method,
            paid_at: toIsoString(payment.paid_at),
            note: payment.note,
          })),
          credit_notes: credits.map((note) => ({
            amount: note.amount,
            reason: note.reason,
            issued_at: toIsoString(note.issued_at),
          })),
          credited_total: creditedTotal,
          credits_exceed_charge: ceiling.remaining.startsWith('-'),
        },
        meta,
      ),
    };
  },
};

/**
 * Records a payment against a charge.
 *
 * `owner_admin` only — PERMISSION_MATRIX.md keeps every financial row to
 * management, explicitly including it in the list of things `office_staff`
 * cannot do despite their breadth elsewhere.
 */
export const recordPaymentRoute: RouteDefinition<RecordPaymentInput, never> = {
  method: 'POST',
  pattern: '/charges/:id/payment',
  bodySchema: recordPaymentSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const charge = await loadCharge(database, params['id']!);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'payments',
      action: 'record_payment',
      siteId: asBranded<SiteId>(charge.site_id),
    });

    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }

    if (charge.status === 'paid') {
      throw new ApiError(API_ERROR_CODES.CONFLICT, 'החיוב כבר שולם.');
    }

    const chargeLike = {
      amount: asBranded<MoneyString>(charge.amount),
      vatAmount: asBranded<MoneyString>(charge.vat_amount),
      status: charge.status,
    };

    /*
     * The amount must match the charge exactly.
     *
     * The database refuses anything else too, but a constraint violation is not
     * a message anyone can act on: this says which figure was expected, so the
     * person recording a bank transfer can see what they mistyped.
     */
    if (!isFullSettlement(chargeLike, body.amount)) {
      throw new ApiError(
        API_ERROR_CODES.PARTIAL_PAYMENT_NOT_SUPPORTED,
        `יש לרשום תשלום מלא בסך ${settlementAmount(chargeLike)}.`,
        { field: 'amount' },
      );
    }

    const updated = await database.transaction(async (tx) => {
      const site = await tx.query<{ customer_id: string }>(
        `select customer_id from public.sites where id = $1`,
        [charge.site_id],
      );
      const customerId = site[0]!.customer_id;
      // Same lock domain as a credit note (DECISIONS.md §31): the two are the
      // only writes that move a customer's balance, so they are decided one
      // after the other rather than both reading it stale.
      await tx.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `customer-balance:${customerId}`,
      ]);

      /*
       * Conservative default, night round 2026-09-28: DECISIONS.md §31 means
       * Argaman never owes a customer money. A full-settlement payment on a
       * charge already reduced by a credit note would pay the charge's full
       * face value while the credit permanently subtracts from the same
       * customer's balance — exactly the combination that produced a negative
       * balance on Staging (a credit, then a full payment of the original
       * amount). This is a backstop, not a loosening of "full payment only":
       * it never lets a payment through the exact-match check above did not
       * already allow, and it never rewrites an existing payment or credit.
       */
      const balance = await customerOpenBalance(tx, customerId);
      if (compare(body.amount, balance) > 0) {
        throw new ApiError(
          API_ERROR_CODES.PAYMENT_EXCEEDS_BALANCE,
          `התשלום (${formatForDisplay(body.amount)}) גדול מהיתרה הפתוחה של הלקוח (${formatForDisplay(balance)}, כולל מע״מ). תשלום מסלק חוב של הלקוח, ואינו יוצר חוב של ארגמן כלפיו.`,
          { field: 'amount', current: { open_balance: balance } },
        );
      }

      await tx.query(
        `insert into public.payments (charge_id, amount, method, recorded_by_employee_id, note)
         values ($1, $2::numeric, $3, $4, $5)`,
        [
          charge.id,
          body.amount,
          body.method,
          context.actor.kind === 'employee' ? context.actor.employeeId : null,
          body.note,
        ],
      );

      await tx.query(
        `update public.charges
            set status = 'paid', paid_at = now(), payment_method = $2
          where id = $1`,
        [charge.id, body.method],
      );

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.CHARGE_PAID,
        entityType: 'charges',
        entityId: charge.id,
        siteId: asBranded<SiteId>(charge.site_id),
        previousValue: { status: charge.status },
        newValue: { status: 'paid', amount: body.amount, method: body.method },
      });

      await recordBusinessEvent(tx, {
        type: 'charge_paid',
        relatedEntityType: 'charges',
        relatedEntityId: charge.id,
        siteId: asBranded<SiteId>(charge.site_id),
        payload: { amount: body.amount, method: body.method },
      });

      return loadCharge(tx, charge.id);
    });

    return { status: 201, body: success(serialiseCharge(updated), meta) };
  },
};

/**
 * What a customer owes right now, across all of its sites: every unpaid
 * charge with VAT, less every credit (ERD.md section 8's formula, at the
 * customer rather than the site). The credit ceiling reads it.
 */
async function customerOpenBalance(sql: SqlExecutor, customerId: string): Promise<MoneyString> {
  const charges = await sql.query<{ amount: string; vat_amount: string; status: ChargeStatus }>(
    `select c.amount::text as amount, c.vat_amount::text as vat_amount, c.status::text as status
       from public.charges c join public.sites s on s.id = c.site_id
      where s.customer_id = $1`,
    [customerId],
  );
  const credits = await sql.query<{ amount: string }>(
    `select n.amount::text as amount
       from public.credit_notes n join public.sites s on s.id = n.site_id
      where s.customer_id = $1`,
    [customerId],
  );
  return outstandingBalance({
    charges: charges.map((charge) => ({
      amount: asBranded<MoneyString>(charge.amount),
      vatAmount: asBranded<MoneyString>(charge.vat_amount),
      status: charge.status,
    })),
    creditNotes: credits.map((note) => ({ amount: asBranded<MoneyString>(note.amount) })),
  });
}

/**
 * Every credit the business has issued, newest first — including the general
 * ones tied to no charge, which until round 2d part 3 (item א) appeared on no
 * screen: a credit against a charge is readable on its charge's page, and a
 * general one was only a number inside the dashboard's "זיכויים שהונפקו"
 * counter. Owner only, through the matrix's existing credit_notes row.
 */
export const listCreditNotesRoute: RouteDefinition<never, ListCreditNotesQuery> = {
  method: 'GET',
  pattern: '/credit-notes',
  querySchema: listCreditNotesQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'credit_notes',
      action: 'read',
    });

    const cursor = decodeInstantCursor(query.cursor);
    const rows = await database.query<{
      id: string;
      site_id: string;
      site_name: string;
      customer_name: string;
      related_charge_id: string | null;
      amount: string;
      reason: string;
      issued_at: Date;
      issued_by_name: string | null;
    }>(
      `select n.id, n.site_id, s.name as site_name, c.name as customer_name,
              n.related_charge_id, n.amount::text as amount, n.reason, n.issued_at,
              e.full_name as issued_by_name
         from public.credit_notes n
         join public.sites s on s.id = n.site_id
         join public.customers c on c.id = s.customer_id
         left join public.employees e on e.id = n.issued_by_employee_id
        where ($1::uuid is null or n.site_id = $1::uuid)
          and ($2::timestamptz is null or (n.issued_at, n.id) < ($2::timestamptz, $4::uuid))${demoFilter(context, 'n')}
        order by n.issued_at desc, n.id desc
        limit $3`,
      [query.site_id ?? null, cursor?.instant ?? null, query.limit, cursor?.id ?? null],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? await nextInstantCursor(
            database,
            { table: 'public.credit_notes', column: 'issued_at' },
            last.id,
          )
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: rows.map((note) => ({
            id: note.id,
            site_id: note.site_id,
            site_name: note.site_name,
            customer_name: note.customer_name,
            related_charge_id: note.related_charge_id,
            amount: note.amount,
            reason: note.reason,
            issued_at: toIsoString(note.issued_at),
            issued_by_name: note.issued_by_name,
          })),
        },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

/**
 * Issues a credit.
 *
 * A positive magnitude, always applied as a deduction, never mixed into a
 * charge amount — which is what keeps every money column in the schema
 * non-negative and keeps the reason for a reduction readable afterwards.
 *
 * The amount is given, not derived. A late SOS arrival flags the charge; what
 * it is worth is an owner_admin judgement per incident (ERD.md section 8), so
 * nothing here computes a percentage.
 */
export const createCreditNoteRoute: RouteDefinition<CreateCreditNoteInput, never> = {
  method: 'POST',
  pattern: '/credit-notes',
  bodySchema: createCreditNoteSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    const siteId = asBranded<SiteId>(body.site_id);
    await loadSite(database, siteId);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'credit_notes',
      action: 'create',
      siteId,
    });

    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }

    if (body.related_charge_id != null) {
      const charge = await loadCharge(database, body.related_charge_id);
      if (charge.site_id !== siteId) {
        // The database refuses this too. Catching it here keeps the message
        // about the site rather than about a trigger.
        throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'החיוב המשויך שייך לסניף אחר.', {
          field: 'related_charge_id',
        });
      }
    }

    const employeeId = context.actor.employeeId;

    /*
     * The ceiling (DECISIONS.md section 31, as amended the same day): a credit
     * corrects money the customer owes and never creates money Argaman owes
     * them. So it may not exceed
     *   * what is left of the charge it corrects — the charge's total with
     *     VAT, less every credit already issued against it; nor
     *   * the customer's open balance — every unpaid charge of every site of
     *     the customer, with VAT, less every credit — which is the only cap a
     *     credit tied to no charge has.
     * There is no override. The check and the insert run in one transaction
     * under a lock per customer, so two credits sent at once are decided one
     * after the other and cannot both pass on the same remainder.
     */
    const created = await database.transaction(async (tx) => {
      const customer = await tx.query<{ customer_id: string }>(
        `select customer_id from public.sites where id = $1`,
        [siteId],
      );
      const customerId = customer[0]!.customer_id;
      // Same lock domain as a payment (see recordPaymentRoute): the two are
      // the only writes that move a customer's balance.
      await tx.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `customer-balance:${customerId}`,
      ]);

      const balance = await customerOpenBalance(tx, customerId);

      if (body.related_charge_id != null) {
        const charge = await loadCharge(tx, body.related_charge_id);
        const credited = await tx.query<{ amount: string }>(
          `select amount::text as amount from public.credit_notes where related_charge_id = $1`,
          [charge.id],
        );
        const ceiling = creditCeiling({
          charge: { amount: charge.amount, vatAmount: charge.vat_amount, status: charge.status },
          alreadyCredited: credited.map((row) => row.amount),
          proposed: body.amount,
        });
        if (ceiling.exceeds) {
          throw new ApiError(
            API_ERROR_CODES.CREDIT_EXCEEDS_CHARGE,
            `זיכוי אינו יכול להיות גדול מהחיוב שהוא מתקן. נותר לזכות עד ${formatForDisplay(ceiling.remaining)} מתוך ${formatForDisplay(ceiling.chargeTotal)} (כולל מע״מ).`,
            {
              field: 'amount',
              current: { charge_total: ceiling.chargeTotal, remaining: ceiling.remaining },
            },
          );
        }
      }

      if (compare(body.amount, balance) > 0) {
        throw new ApiError(
          API_ERROR_CODES.CREDIT_EXCEEDS_BALANCE,
          `זיכוי אינו יכול להיות גדול מהיתרה הפתוחה של הלקוח (${formatForDisplay(balance)}, כולל מע״מ). זיכוי מתקן חוב של הלקוח, ואינו יוצר חוב של ארגמן כלפיו.`,
          { field: 'amount', current: { open_balance: balance } },
        );
      }

      const rows = await tx.query<{
        id: string;
        amount: string;
        reason: string;
        issued_at: Date;
      }>(
        `insert into public.credit_notes
           (site_id, related_charge_id, amount, reason, issued_by_employee_id)
         values ($1, $2, $3::numeric, $4, $5)
         returning id, amount::text as amount, reason, issued_at`,
        [siteId, body.related_charge_id ?? null, body.amount, body.reason, employeeId],
      );

      const note = rows[0]!;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.CREDIT_NOTE_ISSUED,
        entityType: 'credit_notes',
        entityId: note.id,
        siteId,
        newValue: {
          amount: note.amount,
          reason: note.reason,
          related_charge_id: body.related_charge_id ?? null,
          customer_open_balance_before: balance,
        },
      });

      return note;
    });

    return {
      status: 201,
      body: success(
        {
          id: created.id,
          site_id: body.site_id,
          related_charge_id: body.related_charge_id ?? null,
          amount: created.amount,
          reason: created.reason,
          issued_at: toIsoString(created.issued_at),
        },
        meta,
      ),
    };
  },
};

export const financeRoutes = [
  listSiteChargesRoute,
  listAllChargesRoute,
  getSiteChargeRoute,
  recordPaymentRoute,
  listCreditNotesRoute,
  createCreditNoteRoute,
];
