import { z } from 'zod';

import { optionalText } from './primitives.ts';

/**
 * The caller's own profile (fix run 2026-10-01, finding 13): name and
 * telephone, nothing else. The sign-in email is deliberately absent — it
 * changes only through the office's identity operations.
 */
export const updateOwnProfileSchema = z
  .object({
    full_name: optionalText(200),
    phone: optionalText(40).optional(),
  })
  .refine((value) => value.full_name !== null || value.phone !== undefined, {
    message: 'לא נשלח שום שדה לעדכון.',
  });

export type UpdateOwnProfileInput = z.infer<typeof updateOwnProfileSchema>;
