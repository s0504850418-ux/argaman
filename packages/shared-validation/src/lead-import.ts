import { z } from 'zod';

import { clientChangeIdSchema, optionalText, paginationSchema } from './primitives.ts';

/**
 * The one-time import from the temporary CRM. `docs/TEMP_CRM_IMPORT_CONTRACT.md`.
 *
 * Two files, CSV, exported by hand: leads, and their activities. No live sync,
 * no credential, no second CRM — the temporary tool is retired at cutover and
 * this is the door its records come through (DECISIONS.md section 20).
 *
 * The column names are the contract. They are listed here rather than in the
 * server alone so the admin screen, the templates and the parser all name the
 * same columns, and a renamed column is a compile error rather than a silent
 * mismatch.
 */

/** The columns of `leads.csv`, in the order the template writes them. */
export const LEAD_IMPORT_COLUMNS = [
  'external_id',
  'business_name',
  'contact_name',
  'phone',
  'email',
  'address',
  'service_area',
  'source',
  'stage',
  'owner_email',
  'notes',
  'next_follow_up_at',
  'lost_reason',
  'won_at',
  'lost_at',
  'created_at',
  'updated_at',
] as const;

export type LeadImportColumn = (typeof LEAD_IMPORT_COLUMNS)[number];

/** The columns a `leads.csv` must have. Everything else may be left out. */
export const LEAD_IMPORT_REQUIRED_COLUMNS = [
  'external_id',
  'business_name',
  'source',
  'stage',
] as const satisfies readonly LeadImportColumn[];

/** The columns of `activities.csv`, in the order the template writes them. */
export const LEAD_ACTIVITY_IMPORT_COLUMNS = [
  'external_id',
  'lead_external_id',
  'activity_type',
  'body',
  'occurred_at',
  'actor_email',
] as const;

export type LeadActivityImportColumn = (typeof LEAD_ACTIVITY_IMPORT_COLUMNS)[number];

export const LEAD_ACTIVITY_IMPORT_REQUIRED_COLUMNS = [
  'external_id',
  'lead_external_id',
  'activity_type',
  'occurred_at',
] as const satisfies readonly LeadActivityImportColumn[];

/**
 * Where a record came from: a short lower-case identifier such as `airtable`.
 *
 * Stored beside the record's id in that system, so the pair identifies the
 * original row for as long as the lead exists and a second import of the same
 * export finds what the first one wrote.
 */
export const EXTERNAL_SOURCE_PATTERN = /^[a-z][a-z0-9_-]{1,39}$/;

/** Generous for a CRM's whole history; far below anything worth streaming. */
export const MAX_IMPORT_CSV_CHARS = 5_000_000;

/**
 * Text, not a binary file read as text (release gates, item 22).
 *
 * The admin reads the chosen file with `File.text()`, so an .xlsx picked by
 * mistake arrives as its bytes decoded as UTF-8: a ZIP header full of NUL
 * characters. PostgreSQL stores no NUL in a text column, and the run stores
 * the file as sent, so that preview ended in a server error. A CSV export has
 * no NUL in it; one that does is not the file the contract names.
 */
const isText = (value: string): boolean => !value.includes('\u0000');
const notText = (label: string): string =>
  `${label} אינו קובץ CSV. יש לייצא אותו כ-CSV (UTF-8), לא כקובץ Excel.`;

const csvText = (label: string) =>
  z
    .string()
    .max(MAX_IMPORT_CSV_CHARS, `${label} גדול מדי.`)
    .refine(isText, notText(label))
    .nullish()
    .transform((value) => (value == null || value.trim() === '' ? null : value));

/**
 * A preview run.
 *
 * The files travel as text in the body, because they are CSV and small, and
 * because storing them on the run row is what lets the confirmation import the
 * exact file that was previewed rather than whatever is uploaded next.
 */
export const previewLeadImportSchema = z.object({
  external_source: z
    .string()
    .trim()
    .regex(EXTERNAL_SOURCE_PATTERN, 'מקור הייבוא חייב להיות מזהה קצר באותיות לטיניות קטנות.'),
  leads_file_name: optionalText(255),
  activities_file_name: optionalText(255),
  leads_csv: z
    .string()
    .min(1, 'קובץ הלידים ריק.')
    .max(MAX_IMPORT_CSV_CHARS, 'קובץ הלידים גדול מדי.')
    .refine(isText, notText('קובץ הלידים')),
  activities_csv: csvText('קובץ הפעילויות'),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type PreviewLeadImportInput = z.infer<typeof previewLeadImportSchema>;

/**
 * The confirmation.
 *
 * `expected_lead_rows` is what the previewing person saw. Sending it back makes
 * the confirmation an agreement with one specific preview rather than a blank
 * yes, exactly as the expense import does.
 */
export const confirmLeadImportSchema = z.object({
  expected_lead_rows: z.number().int().min(0),
  /**
   * The files are identical to an earlier import and the person continues
   * anyway, having been told (DECISIONS.md section 40). Recorded with who
   * and when.
   */
  confirm_duplicate: z.boolean().nullish(),
  client_change_id: clientChangeIdSchema.nullish(),
});

export type ConfirmLeadImportInput = z.infer<typeof confirmLeadImportSchema>;

export const LEAD_IMPORT_RUN_STATUSES = ['previewed', 'failed', 'imported'] as const;

export type LeadImportRunStatus = (typeof LEAD_IMPORT_RUN_STATUSES)[number];

export const listLeadImportsQuerySchema = paginationSchema.extend({
  status: z.enum(LEAD_IMPORT_RUN_STATUSES).nullish(),
});

export type ListLeadImportsQuery = z.infer<typeof listLeadImportsQuerySchema>;
