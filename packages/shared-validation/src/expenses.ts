import { z } from 'zod';

import {
  EXPENSE_COST_CLASSES,
  EXPENSE_FIXED_KINDS,
  EXPENSE_IMPORT_MIME_TYPES,
  MAX_UPLOAD_BYTES,
} from '@argaman/shared-types';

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
 * customer. Since 2026-09-27 (DECISIONS.md §41) a direct cost may name the
 * customer, site or visit it was spent for — an attribution for the owner's
 * reckoning, never a charge — and the office records expenses too, never
 * payroll. Nothing here is tenant-scoped: the office and management read
 * across every site.
 */

/**
 * A fixed cost carries its second mark; a direct cost carries none. Checked
 * the same way on an expense and on a category's default, and again by the
 * database (DECISIONS.md §41).
 */
function classificationIsWhole(
  value: { cost_class?: string | null | undefined; fixed_kind?: string | null | undefined },
  context: z.RefinementCtx,
  classField: string,
  kindField: string,
): void {
  if (value.cost_class == null) {
    if (value.fixed_kind != null) {
      context.addIssue({
        code: 'custom',
        message: 'סימון צוות שטח או תקורה שייך להוצאה קבועה בלבד.',
        path: [classField],
      });
    }
    return;
  }
  if (value.cost_class === 'fixed' && value.fixed_kind == null) {
    context.addIssue({
      code: 'custom',
      message: 'הוצאה קבועה מסומנת כצוות שטח או כתקורה.',
      path: [kindField],
    });
  }
  if (value.cost_class === 'direct' && value.fixed_kind != null) {
    context.addIssue({
      code: 'custom',
      message: 'סימון צוות שטח או תקורה שייך להוצאה קבועה בלבד.',
      path: [kindField],
    });
  }
}

/**
 * The longest description an expense may carry, however it is recorded: by
 * hand, as a correction, or from a workbook (`workbook/expense-rows.ts`).
 */
export const EXPENSE_DESCRIPTION_MAX_CHARS = 1000;

/**
 * Recording an expense.
 *
 * The classification is required on the row (DECISIONS.md §41). A client
 * that sends none — an app installed before the field existed, or an entry
 * that keeps the category's preselection — gets the category's default, so
 * the row is never unclassified and v1 stays additive. The attribution to a
 * customer, site or visit is optional and belongs to a direct cost only.
 */
export const createExpenseSchema = z
  .object({
    category_id: uuidSchema,
    date: isoDateSchema,
    amount: moneySchema,
    description: optionalText(EXPENSE_DESCRIPTION_MAX_CHARS),
    cost_class: z.enum(EXPENSE_COST_CLASSES).nullish(),
    fixed_kind: z.enum(EXPENSE_FIXED_KINDS).nullish(),
    customer_id: uuidSchema.nullish(),
    site_id: uuidSchema.nullish(),
    visit_id: uuidSchema.nullish(),
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .superRefine((value, context) => {
    classificationIsWhole(value, context, 'cost_class', 'fixed_kind');
  });

export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;

/**
 * A correction row (DECISIONS.md section 41): it cancels the original and
 * replaces it, with a reason. `void` cancels without a replacement — the
 * other fields are then ignored and the row's amount is zero.
 */
export const correctExpenseSchema = z
  .object({
    reason: nonEmptyText(1000, 'סיבת התיקון'),
    void: z.boolean().nullish(),
    category_id: uuidSchema.nullish(),
    date: isoDateSchema.nullish(),
    amount: moneySchema.nullish(),
    description: optionalText(EXPENSE_DESCRIPTION_MAX_CHARS),
    cost_class: z.enum(EXPENSE_COST_CLASSES).nullish(),
    fixed_kind: z.enum(EXPENSE_FIXED_KINDS).nullish(),
    customer_id: uuidSchema.nullish(),
    site_id: uuidSchema.nullish(),
    visit_id: uuidSchema.nullish(),
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .superRefine((value, context) => {
    classificationIsWhole(value, context, 'cost_class', 'fixed_kind');
    if (value.void !== true) {
      for (const field of ['category_id', 'date', 'amount'] as const) {
        if (value[field] == null) {
          context.addIssue({
            code: 'custom',
            path: [field],
            message: 'בתיקון שמחליף את ההוצאה יש לציין קטגוריה, תאריך וסכום.',
          });
        }
      }
    }
  });

export type CorrectExpenseInput = z.infer<typeof correctExpenseSchema>;

export const listExpensesQuerySchema = paginationSchema.extend({
  category_id: uuidSchema.nullish(),
  from: isoDateSchema.nullish(),
  to: isoDateSchema.nullish(),
  /** Manual entry or an import — useful when reconciling a batch. */
  source: z.enum(['manual', 'excel_import']).nullish(),
  import_batch_id: uuidSchema.nullish(),
  cost_class: z.enum(EXPENSE_COST_CLASSES).nullish(),
  fixed_kind: z.enum(EXPENSE_FIXED_KINDS).nullish(),
  customer_id: uuidSchema.nullish(),
  site_id: uuidSchema.nullish(),
  visit_id: uuidSchema.nullish(),
  /**
   * Free-text search on the server (round 2d item 1.3): description,
   * category name, who recorded it, and the attributed customer/site names.
   * `GET /expenses/totals` shares this schema and ignores it, like the other
   * filters. The payroll guard applies before it, so a search never returns
   * an office caller a payroll row.
   */
  q: optionalText(200),
});

export type ListExpensesQuery = z.infer<typeof listExpensesQuerySchema>;

/**
 * The category list.
 *
 * ERD.md section 8 calls it "a configurable list, per business decision — not
 * a fixed enum, editable by management", so it is managed rather than seeded
 * and frozen.
 */
export const createExpenseCategorySchema = z
  .object({
    name: nonEmptyText(120, 'שם קטגוריה'),
    /**
     * The classification an expense in this category starts with. Omitted,
     * the category is "other": fixed, overhead.
     */
    default_cost_class: z.enum(EXPENSE_COST_CLASSES).nullish(),
    default_fixed_kind: z.enum(EXPENSE_FIXED_KINDS).nullish(),
    /** Payroll: closed to the office, and never reopened once set. */
    is_payroll: z.boolean().nullish(),
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .superRefine((value, context) => {
    classificationIsWhole(
      { cost_class: value.default_cost_class, fixed_kind: value.default_fixed_kind },
      context,
      'default_cost_class',
      'default_fixed_kind',
    );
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
    default_cost_class: z.enum(EXPENSE_COST_CLASSES).nullish(),
    default_fixed_kind: z.enum(EXPENSE_FIXED_KINDS).nullish(),
    /** Only ever turned on: a payroll category stays payroll (DECISIONS.md §41). */
    is_payroll: z.boolean().nullish(),
  })
  .refine(
    (value) =>
      value.name != null ||
      value.is_active != null ||
      value.default_cost_class != null ||
      value.is_payroll != null,
    { message: 'לא נמסר שינוי.', path: ['name'] },
  )
  .superRefine((value, context) => {
    classificationIsWhole(
      { cost_class: value.default_cost_class, fixed_kind: value.default_fixed_kind },
      context,
      'default_cost_class',
      'default_fixed_kind',
    );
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
  // The bucket's own limit (supabase/config.toml), refused here before a
  // batch is registered, exactly as an attachment is (uploadMetadataSchema).
  file_size_bytes: positiveInteger('גודל הקובץ').max(MAX_UPLOAD_BYTES, 'הקובץ גדול מדי.'),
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
  /**
   * The file is identical to an earlier import and the person continues
   * anyway, having been told (DECISIONS.md section 40). Recorded.
   */
  confirm_duplicate: z.boolean().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type ConfirmExpenseImportInput = z.infer<typeof confirmExpenseImportSchema>;

export const listImportBatchesQuerySchema = paginationSchema.extend({
  status: z
    .enum(['uploaded', 'validated', 'previewed', 'confirmed', 'imported', 'failed'])
    .nullish(),
});

export type ListImportBatchesQuery = z.infer<typeof listImportBatchesQuerySchema>;

/** A calendar month, `YYYY-MM`. The technician hour cost is a monthly figure. */
export const monthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'חודש חייב להיות בפורמט YYYY-MM.');

/**
 * The technician hour cost for a month (DECISIONS.md §41). Omitted, the
 * current month in Jerusalem.
 */
export const technicianHourCostQuerySchema = z.object({
  month: monthSchema.nullish(),
});

export type TechnicianHourCostQuery = z.infer<typeof technicianHourCostQuerySchema>;

/**
 * A figure typed in by management for one month.
 *
 * The reason is required: an input shown beside a computed figure has to say
 * why it is there. A new figure is a new row; nothing entered is ever edited.
 */
export const createHourCostOverrideSchema = z.object({
  month: monthSchema,
  amount: moneySchema.refine((value) => /[1-9]/.test(value), 'הסכום חייב להיות גדול מאפס.'),
  reason: nonEmptyText(500, 'סיבה'),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type CreateHourCostOverrideInput = z.infer<typeof createHourCostOverrideSchema>;
