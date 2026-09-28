import { z } from 'zod';

import { isoDateSchema, moneySchema, optionalText, positiveInteger } from './primitives.ts';

/**
 * A customer's payment terms (owner instruction, 2026-09-27, "תנאי תשלום לפי
 * חוזה" — terms vary by the customer's own contract, not one number for
 * every customer).
 *
 * Mirrors `createContractTermsSchema`: a new version closes the one in
 * force, and a version is never edited. The shape mirrors the database's own
 * `customer_payment_terms_shape_matches_method` check exactly, so a request
 * the API accepts can never fail that constraint.
 */

const dayOfMonthSchema = (label: string) =>
  z
    .number()
    .int(`${label} חייב להיות מספר שלם.`)
    .min(1, `${label} חייב להיות בין 1 ל-28.`)
    .max(28, `${label} חייב להיות בין 1 ל-28.`);

const lateFeePercentSchema = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,2})?$/, 'אחוז קנס איחור חייב להיות מספר עם עד 2 ספרות אחרי הנקודה.')
  .refine((value) => Number(value) <= 100, 'אחוז קנס איחור לא יכול לעלות על 100.')
  .nullish()
  .transform((value) => (value == null || value === '' ? null : value));

const creditLimitSchema = moneySchema
  .nullish()
  .transform((value) => (value == null || value === '' ? null : value));

export const createCustomerPaymentTermsSchema = z
  .object({
    billing_method: z.enum(['monthly', 'per_charge']),
    /** Required, and only, when billing_method = 'monthly'. */
    invoice_day_of_month: dayOfMonthSchema('יום החיוב')
      .nullish()
      .transform((value) => value ?? null),
    due_day_of_month: dayOfMonthSchema('יום התשלום')
      .nullish()
      .transform((value) => value ?? null),
    /** Required, and only, when billing_method = 'per_charge'. */
    due_days_after_charge: positiveInteger('ימי נטו')
      .nullish()
      .transform((value) => value ?? null),
    /** Display only — never auto-charged. */
    late_fee_percent: lateFeePercentSchema,
    /** Flag only — never auto-enforced. */
    credit_limit: creditLimitSchema,
    notes: optionalText(2000),
    valid_from: isoDateSchema,
    change_reason: optionalText(1000),
  })
  .refine(
    (value) =>
      value.billing_method === 'monthly'
        ? value.invoice_day_of_month !== null &&
          value.due_day_of_month !== null &&
          value.due_days_after_charge === null
        : value.due_days_after_charge !== null &&
          value.invoice_day_of_month === null &&
          value.due_day_of_month === null,
    {
      message:
        'חיוב חודשי דורש יום חיוב ויום תשלום (וללא ימי נטו לחיוב); חיוב לפי קריאה דורש ימי נטו לחיוב (וללא יום חיוב או יום תשלום).',
      path: ['billing_method'],
    },
  );

export type CreateCustomerPaymentTermsInput = z.infer<typeof createCustomerPaymentTermsSchema>;
