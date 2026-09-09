import { z } from 'zod';

import { CHARGE_STATUSES } from '@argaman/shared-types';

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
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CreateCreditNoteInput = z.infer<typeof createCreditNoteSchema>;
