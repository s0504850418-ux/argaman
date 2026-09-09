import { z } from 'zod';

import {
  ALLOWED_UPLOAD_MIME_TYPES,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  MAX_UPLOAD_BYTES,
  MONEY_SCALE,
} from '@argaman/shared-types';

/**
 * The building blocks every request schema is made of.
 *
 * PRE_IMPLEMENTATION_CHECKLIST.md section 6 keeps validation in one shared
 * package so the server and the client forms cannot drift: a rule tightened
 * here tightens both, and a form can never accept something the API will
 * reject on submit.
 */

export const uuidSchema = z.uuid({ message: 'מזהה אינו תקין.' });

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'תאריך חייב להיות בפורמט YYYY-MM-DD.')
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number) as [number, number, number];
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day
    );
  }, 'תאריך אינו קיים.');

export const localTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'שעה חייבת להיות בפורמט HH:MM.');

/**
 * Money on the wire is a decimal string, never a number.
 *
 * A JSON number cannot represent 0.1 exactly, so accepting one here would
 * reintroduce the floating point the whole system is built to avoid — at the
 * one boundary where it is hardest to notice.
 */
export const moneySchema = z
  .string()
  .regex(/^\d+(\.\d{1,2})?$/, `סכום חייב להיות מספר עם עד ${MONEY_SCALE} ספרות אחרי הנקודה.`)
  .refine((value) => Number(value.split('.')[0]) < 10_000_000_000, 'הסכום גדול מדי.');

export const nonEmptyText = (max: number, label: string) =>
  z.string().trim().min(1, `${label} הוא שדה חובה.`).max(max, `${label} ארוך מדי.`);

export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value === undefined || value === '' ? null : value));

export const positiveInteger = (label: string) =>
  z.number().int(`${label} חייב להיות מספר שלם.`).positive(`${label} חייב להיות גדול מאפס.`);

/** Cursor pagination, per API_CONTRACTS.md section 6. Never offset-based. */
export const paginationSchema = z.object({
  cursor: z.string().max(512).nullish(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});

export type Pagination = z.infer<typeof paginationSchema>;

/**
 * Upload metadata.
 *
 * The declared MIME type is checked here so an obviously wrong request is
 * refused before any bytes are accepted, but it is not the real check: Doc 2
 * section 19.8 requires inspecting the actual content, because a caller
 * controls what they claim. The content inspection happens server-side in the
 * upload handler.
 */
export const uploadMetadataSchema = z.object({
  file_name: nonEmptyText(255, 'שם קובץ'),
  declared_mime_type: z.enum(ALLOWED_UPLOAD_MIME_TYPES),
  file_size_bytes: z.number().int().positive().max(MAX_UPLOAD_BYTES, 'הקובץ גדול מדי.'),
});

export const clientChangeIdSchema = uuidSchema.describe(
  'Client-generated id. Doubles as the offline queue key and the idempotency key.',
);
