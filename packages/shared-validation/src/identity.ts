import { z } from 'zod';

import { CUSTOMER_USER_ROLES, EMPLOYEE_ROLES } from '@argaman/shared-types';

import { nonEmptyText, optionalText, uuidSchema } from './primitives.ts';

/**
 * Creating a person, and letting them set their own password.
 *
 * The thing to notice is what these schemas do **not** carry: a password.
 * Neither an invitation nor a reset moves a credential through this system.
 * Supabase sends a link to the address on the record and the person chooses
 * their own secret at the other end, which is the only arrangement where this
 * codebase never holds one.
 *
 * The e-mail address is therefore load-bearing rather than decorative: it is
 * where the invitation goes, and getting it wrong invites a stranger.
 */

const emailSchema = z
  .string()
  .trim()
  .min(3, 'כתובת דוא״ל היא שדה חובה.')
  .max(320)
  .refine((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), 'כתובת דוא״ל אינה תקינה.');

export const inviteEmployeeSchema = z.object({
  email: emailSchema,
  full_name: nonEmptyText(200, 'שם מלא'),
  role: z.enum(EMPLOYEE_ROLES),
  phone: optionalText(40),
  territory: optionalText(200),
});

export type InviteEmployeeInput = z.infer<typeof inviteEmployeeSchema>;

export const inviteCustomerUserSchema = z.object({
  customer_id: uuidSchema,
  email: emailSchema,
  full_name: nonEmptyText(200, 'שם מלא'),
  role: z.enum(CUSTOMER_USER_ROLES),
  phone: optionalText(40),
  /**
   * The sites a `site_employee` may reach.
   *
   * Ignored for a `primary_account_owner`, who reaches every site of their own
   * customer implicitly — granting them explicit rows as well would create a
   * second, divergent answer to the same question.
   */
  site_ids: z.array(uuidSchema).max(200).default([]),
});

export type InviteCustomerUserInput = z.infer<typeof inviteCustomerUserSchema>;

/**
 * Sending somebody a way back in.
 *
 * No body beyond the idempotency the router already requires: the address is
 * the one on the record, never one the caller supplies. Accepting an address
 * here would turn a support action into a way to redirect somebody's account
 * recovery to an attacker's inbox.
 */
export const sendPasswordResetSchema = z.object({});

export type SendPasswordResetInput = z.infer<typeof sendPasswordResetSchema>;
