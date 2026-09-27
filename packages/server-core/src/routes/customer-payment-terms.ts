import { businessDate, nextVersionAfter, periodOfRow } from '@argaman/business-rules';
import { API_ERROR_CODES } from '@argaman/shared-types';
import { createCustomerPaymentTermsSchema } from '@argaman/shared-validation';
import type { CreateCustomerPaymentTermsInput } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import {
  listCustomerPaymentTerms,
  loadCustomerPaymentTerms,
  paymentTermsInForce,
  serialiseCustomerPaymentTerms,
} from '../customer-payment-terms.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { loadCustomer } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * A customer's payment terms: billing method, due-date rule, late-fee
 * percent (display only) and credit limit (flag only) — owner instruction,
 * 2026-09-27, "תנאי תשלום לפי חוזה": terms vary by the customer's own
 * contract, not one number for every customer.
 *
 * Management only, read and written — the matrix row `customer_payment_terms`
 * (R, C), mirroring `site_contract_terms` exactly (PERMISSION_MATRIX.md
 * §52 gives that row to owner_admin alone; this one is not yet transcribed —
 * see the pending report). Versioned like plans and contract terms: a new
 * version closes the one in force, and a version is never edited (the
 * database refuses it). A charge already issued keeps the terms it was
 * issued under.
 */

export const listCustomerPaymentTermsRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/customers/:id/payment-terms',
  handle: async ({ context, database, params, meta }) => {
    const customer = await loadCustomer(database, params['id']!);
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'customer_payment_terms',
      action: 'read',
    });

    // One business date for the whole answer, so `current`, `upcoming` and
    // each version's `status` cannot straddle midnight.
    const today = businessDate(context.now);
    const current = await paymentTermsInForce(database, customer.id, today);
    const versions = await listCustomerPaymentTerms(database, customer.id);
    const upcoming = nextVersionAfter(versions, today, periodOfRow);

    return {
      status: 200,
      body: success(
        {
          customer_id: customer.id,
          business_date: today,
          current: current === null ? null : serialiseCustomerPaymentTerms(current, today),
          // Agreed and not yet in effect: announced beside the terms in force.
          upcoming: upcoming === null ? null : serialiseCustomerPaymentTerms(upcoming, today),
          versions: versions.map((version) => serialiseCustomerPaymentTerms(version, today)),
        },
        meta,
      ),
    };
  },
};

export const createCustomerPaymentTermsRoute: RouteDefinition<
  CreateCustomerPaymentTermsInput,
  never
> = {
  method: 'POST',
  pattern: '/customers/:id/payment-terms',
  bodySchema: createCustomerPaymentTermsSchema,
  idempotent: true,
  handle: async ({ context, database, params, body, meta }) => {
    const customer = await loadCustomer(database, params['id']!);
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'customer_payment_terms',
      action: 'create',
    });
    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'רק ההנהלה קובעת תנאי תשלום.');
    }
    const employeeId = context.actor.employeeId;

    const created = await database.transaction(async (tx) => {
      // One writer per customer at a time: two versions opened at once would
      // race on which one closes the other.
      await tx.query(`select id from public.customers where id = $1 for update`, [customer.id]);

      const later = await tx.query<{ valid_from: string }>(
        `select valid_from::text as valid_from from public.customer_payment_terms
          where customer_id = $1 and valid_from >= $2::date
          order by valid_from desc limit 1`,
        [customer.id, body.valid_from],
      );
      if (later[0] !== undefined) {
        throw new ApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          `כבר קיימת גרסת תנאים שמתחילה ב-${later[0].valid_from}. גרסה חדשה חייבת להתחיל אחרי הגרסה האחרונה.`,
          { field: 'valid_from' },
        );
      }

      const open = await tx.query<{ id: string }>(
        `update public.customer_payment_terms
            set valid_to = $2::date, change_reason = coalesce($3, change_reason)
          where customer_id = $1 and (valid_to is null or valid_to > $2::date)
          returning id`,
        [customer.id, body.valid_from, body.change_reason],
      );

      const rows = await tx.query<{ id: string }>(
        `insert into public.customer_payment_terms
           (customer_id, billing_method, invoice_day_of_month, due_day_of_month,
            due_days_after_charge, late_fee_percent, credit_limit, notes, valid_from,
            change_reason, created_by_employee_id)
         values ($1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8, $9::date, $10, $11)
         returning id`,
        [
          customer.id,
          body.billing_method,
          body.invoice_day_of_month,
          body.due_day_of_month,
          body.due_days_after_charge,
          body.late_fee_percent,
          body.credit_limit,
          body.notes,
          body.valid_from,
          body.change_reason,
          employeeId,
        ],
      );
      const id = rows[0]!.id;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.CUSTOMER_PAYMENT_TERMS_CREATED,
        entityType: 'customer_payment_terms',
        entityId: id,
        previousValue: open[0] === undefined ? null : { closed_version_id: open[0].id },
        newValue: {
          billing_method: body.billing_method,
          invoice_day_of_month: body.invoice_day_of_month,
          due_day_of_month: body.due_day_of_month,
          due_days_after_charge: body.due_days_after_charge,
          valid_from: body.valid_from,
        },
      });

      return loadCustomerPaymentTerms(tx, id);
    });

    return {
      status: 201,
      body: success(serialiseCustomerPaymentTerms(created!, businessDate(context.now)), meta),
    };
  },
};

export const customerPaymentTermsRoutes = [
  listCustomerPaymentTermsRoute,
  createCustomerPaymentTermsRoute,
];
