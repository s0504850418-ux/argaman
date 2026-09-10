import { z } from 'zod';

import { paginationSchema, uuidSchema } from './primitives.ts';

/**
 * Customer-side users, as managed from outside.
 *
 * Two different people manage one of these and they manage different things.
 * Argaman disables an account; the account owner decides which of their own
 * organisation's sites a colleague may see. Neither ever sees a password —
 * `PERMISSION_MATRIX.md` says so in the row itself, and there is nothing in
 * the schema that could show one.
 */

export const listCustomerUsersQuerySchema = paginationSchema.extend({
  customer_id: uuidSchema.nullish(),
  site_id: uuidSchema.nullish(),
});

export type ListCustomerUsersQuery = z.infer<typeof listCustomerUsersQuerySchema>;

export const updateCustomerUserSchema = z
  .object({
    /** Argaman side. Disabling an account, not deleting a person. */
    status: z.enum(['active', 'disabled']).nullish(),
    /**
     * The sites this user may reach, as a complete list.
     *
     * A whole list rather than an add and a remove, because that is how the
     * decision is actually made — a person is given the branches they look
     * after — and because it leaves no way to lose track of what was granted.
     */
    site_ids: z.array(uuidSchema).max(200).nullish(),
  })
  .refine((value) => value.status != null || value.site_ids != null, {
    message: 'לא נשלח שינוי.',
  });

export type UpdateCustomerUserInput = z.infer<typeof updateCustomerUserSchema>;
