import { z } from 'zod';

import { isoDateSchema, moneySchema, optionalText, uuidSchema } from './primitives.ts';

/**
 * A site's contract terms (DECISIONS.md section 37, 2026-09-27).
 *
 * Three fields, each of which may be empty, and an empty field means the price
 * list or the default window — never zero, never "no window". A new version is
 * inserted and the previous one closed; a version is never edited.
 */

const FRIDAY = 5;
const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
const closingClock = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

export const serviceDaySchema = z
  .object({
    open: z.string().regex(clock, 'שעת פתיחה חייבת להיות בפורמט HH:MM.'),
    close: z.string().regex(closingClock, 'שעת סגירה חייבת להיות בפורמט HH:MM (עד 24:00).'),
  })
  .refine((day) => day.open < day.close, 'שעת הסגירה חייבת להיות אחרי שעת הפתיחה.');

/** Seven entries by weekday, 0 = Sunday; null is a closed day. Friday is always closed. */
export const serviceScheduleSchema = z
  .array(serviceDaySchema.nullable())
  .length(7, 'לוח השירות כולל שבעה ימים, מראשון עד שבת.')
  .refine((days) => days[FRIDAY] === null, 'ארגמן אינה עובדת ביום שישי. יום שישי סגור תמיד.')
  .refine((days) => days.some((day) => day !== null), 'לוח שירות חייב לכלול לפחות יום אחד פתוח.');

export const createContractTermsSchema = z.object({
  /** Null: the default window, Sunday to Thursday 07:00-21:00. */
  service_schedule: serviceScheduleSchema.nullish().transform((value) => value ?? null),
  night_coverage: z.boolean().default(false),
  /** Null: the plan's SOS rate. Never zero. */
  agreed_sos_rate: moneySchema
    .refine(
      (value) => !/^0+(\.0+)?$/.test(value),
      'תעריף מוסכם חייב להיות גדול מאפס. להשאיר ריק כדי להשתמש במחירון.',
    )
    .nullish()
    .transform((value) => value ?? null),
  notes: optionalText(2000),
  valid_from: isoDateSchema,
  change_reason: optionalText(1000),
});

export type CreateContractTermsInput = z.infer<typeof createContractTermsSchema>;

/** The commitment a call opened now at this site would get — shown before sending. */
export const sosArrivalCommitmentQuerySchema = z.object({
  site_id: uuidSchema,
});

export type SosArrivalCommitmentQuery = z.infer<typeof sosArrivalCommitmentQuerySchema>;
