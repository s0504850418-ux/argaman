import { z } from 'zod';

import { EXPENSE_IMPORT_MIME_TYPES } from '@argaman/shared-types';

import {
  clientChangeIdSchema,
  isoDateSchema,
  moneySchema,
  nonEmptyText,
  optionalText,
  paginationSchema,
  positiveInteger,
  uuidSchema,
} from './primitives.ts';

/**
 * Expenses, their categories, and the workbook import.
 *
 * Expenses are Argaman's own operating costs, not something billed to a
 * customer: `expenses` in ERD.md section 8 has no `site_id`, unlike every
 * other financial table, and the permission matrix gives the whole resource to
 * `owner_admin` alone. Nothing here is tenant-scoped, and nothing should be.
 */

export const createExpenseSchema = z.object({
  category_id: uuidSchema,
  date: isoDateSchema,
  amount: moneySchema,
  description: optionalText(1000),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;

export const listExpensesQuerySchema = paginationSchema.extend({
  category_id: uuidSchema.nullish(),
  from: isoDateSchema.nullish(),
  to: isoDateSchema.nullish(),
  /** Manual entry or an import — useful when reconciling a batch. */
  source: z.enum(['manual', 'excel_import']).nullish(),
  import_batch_id: uuidSchema.nullish(),
});

export type ListExpensesQuery = z.infer<typeof listExpensesQuerySchema>;

/**
 * The category list.
 *
 * ERD.md section 8 calls it "a configurable list, per business decision — not
 * a fixed enum, editable by management", so it is managed rather than seeded
 * and frozen.
 */
export const createExpenseCategorySchema = z.object({
  name: nonEmptyText(120, 'שם קטגוריה'),
  client_change_id: clientChangeIdSchema.nullish(),
});

export const updateExpenseCategorySchema = z
  .object({
    name: nonEmptyText(120, 'שם קטגוריה').nullish(),
    /**
     * Retired rather than deleted.
     *
     * An expense recorded last year still points at its category, and deleting
     * one would either orphan a historical record or rewrite it. Deactivating
     * keeps the history readable and takes the category out of the picker.
     */
    is_active: z.boolean().nullish(),
  })
  .refine((value) => value.name != null || value.is_active != null, {
    message: 'לא נמסר שינוי.',
    path: ['name'],
  });

export type CreateExpenseCategoryInput = z.infer<typeof createExpenseCategorySchema>;
export type UpdateExpenseCategoryInput = z.infer<typeof updateExpenseCategorySchema>;

/**
 * Step one of the mandatory import flow: register the file, get somewhere to
 * put it.
 *
 * The bytes never travel through this endpoint. The batch row is created
 * first, so an upload that is abandoned halfway leaves a visible `uploaded`
 * batch rather than nothing at all.
 */
export const startExpenseImportSchema = z.object({
  file_name: nonEmptyText(255, 'שם קובץ'),
  declared_mime_type: z.enum(EXPENSE_IMPORT_MIME_TYPES),
  file_size_bytes: positiveInteger('גודל הקובץ'),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type StartExpenseImportInput = z.infer<typeof startExpenseImportSchema>;

/**
 * The confirmation step.
 *
 * `expected_row_count` is what the previewing user saw. Sending it back makes
 * the confirmation an agreement with a specific preview rather than a blank
 * yes — if the file were re-parsed to something different in between, the
 * confirmation is refused rather than importing something nobody looked at.
 */
export const confirmExpenseImportSchema = z.object({
  expected_row_count: z.number().int().min(0),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type ConfirmExpenseImportInput = z.infer<typeof confirmExpenseImportSchema>;

export const listImportBatchesQuerySchema = paginationSchema.extend({
  status: z
    .enum(['uploaded', 'validated', 'previewed', 'confirmed', 'imported', 'failed'])
    .nullish(),
});

export type ListImportBatchesQuery = z.infer<typeof listImportBatchesQuerySchema>;
