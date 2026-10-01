import { z } from 'zod';

import { CHARGE_STATUSES, CHARGE_TYPES } from '@argaman/shared-types';

import {
  clientChangeIdSchema,
  isoDateSchema,
  moneySchema,
  nonEmptyText,
  optionalText,
  paginationSchema,
  uuidSchema,
} from './primitives.ts';

/**
 * Finance schemas.
 *
 * Two absences are the point. A payment carries no "partial" flag and no
 * remaining balance, because the MVP has no partially-paid state for one to
 * fall into — a payment settles its charge in full or it is refused, at the
 * schema level as well as here. And a credit note carries an amount but no
 * percentage or formula: ERD.md section 8 makes compensation an owner_admin
 * judgement per incident, so there is nothing for the system to calculate.
 */

export const listChargesQuerySchema = paginationSchema.extend({
  status: z.enum(CHARGE_STATUSES).nullish(),
  from: isoDateSchema.nullish(),
  to: isoDateSchema.nullish(),
});

export type ListChargesQuery = z.infer<typeof listChargesQuerySchema>;

/**
 * The owner's credits list (round 2d part 3, item א): every credit issued,
 * including the general ones tied to no charge.
 */
export const listCreditNotesQuerySchema = paginationSchema.extend({
  site_id: uuidSchema.nullish(),
});

export type ListCreditNotesQuery = z.infer<typeof listCreditNotesQuerySchema>;

/**
 * The cross-customer charges list (round 2d part 3, item ב): one keyset-paged
 * read in place of a sweep of per-site reads.
 */
export const listAllChargesQuerySchema = listChargesQuerySchema.extend({
  customer_id: uuidSchema.nullish(),
  site_id: uuidSchema.nullish(),
  charge_type: z.enum(CHARGE_TYPES).nullish(),
});

export type ListAllChargesQuery = z.infer<typeof listAllChargesQuerySchema>;

export const recordPaymentSchema = z.object({
  /**
   * The full settlement amount, including VAT.
   *
   * Submitted rather than assumed, so recording a payment is a deliberate
   * agreement with the figure on the charge; a mismatch is refused rather than
   * silently corrected.
   */
  amount: moneySchema,
  method: nonEmptyText(60, 'אמצעי תשלום'),
  note: optionalText(1000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;

export const createCreditNoteSchema = z.object({
  site_id: uuidSchema,
  /** The charge being credited, when the credit is against a specific one. */
  related_charge_id: uuidSchema.nullish(),
  amount: moneySchema,
  reason: nonEmptyText(2000, 'סיבת הזיכוי'),
  /**
   * No longer honoured (DECISIONS.md §31, amended 2026-09-24): a credit never
   * exceeds the charge it corrects or the customer's open balance, and there
   * is no override. Still accepted so an older client is not refused for
   * sending it.
   */
  exceeds_charge_approved: z.boolean().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CreateCreditNoteInput = z.infer<typeof createCreditNoteSchema>;

/**
 * The billing run.
 *
 * `period_start` names the month to bill, and defaults on the server to the
 * month now in progress. It is a month rather than a free date range: a plan
 * is a monthly subscription, and letting a caller pick an arbitrary window
 * would produce invoices covering periods nothing in the schema describes.
 *
 * `sources` narrows which kinds of charge to issue, for a run that only needs
 * to catch up one of them. Omitted, every priced source is billed.
 */
export const runBillingSchema = z.object({
  period_start: isoDateSchema.nullish(),
  site_id: uuidSchema.nullish(),
  sources: z
    .array(z.enum(['plan_monthly', 'overage', 'quote_work', 'surcharge']))
    .min(1)
    .nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type RunBillingInput = z.infer<typeof runBillingSchema>;

/**
 * GET /billing/preview (owner approval 2026-10-01, finding 14): the same
 * anchor rules as the run, read-only — what the confirm dialog shows before
 * the office presses the button.
 */
export const previewBillingQuerySchema = z.object({
  period_start: isoDateSchema.nullish(),
  site_id: uuidSchema.nullish(),
});

export type PreviewBillingQuery = z.infer<typeof previewBillingQuerySchema>;
