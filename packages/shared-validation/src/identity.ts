import { z } from 'zod';

import { CUSTOMER_USER_ROLES, EMPLOYEE_ROLES } from '@argaman/shared-types';

import { nonEmptyText, optionalText, uuidSchema } from './primitives.ts';

/**
 * Creating a person, and letting them set their own password.
 *
 * The thing to notice is what these schemas still do **not** carry: a chosen
 * password. An invitation and a reset move no credential through this system:
 * Supabase sends a link to the address on the record and the person chooses
 * their own secret at the other end.
 *
 * The one exception (DECISIONS.md §8 as amended, 2026-09-29) carries only a
 * *request* for one: `initial_password: true` on an employee invitation, and
 * `mode: "initial_password"` on an employee reset, ask the **server** to
 * generate a password, answer it once and mark the account
 * `must_change_password`. Even then, no client ever sends a password value —
 * there is still no field for one, in either schema, in either direction.
 *
 * The e-mail address is therefore load-bearing rather than decorative: for an
 * invitation it is where the link goes; for an initial-password account it is
 * the username `<first-name>@argaman-business.co.il` — an identifier, not a
 * mailbox, and nothing is sent to it.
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
  /**
   * "סיסמה ראשונית" (DECISIONS.md §8, owner_admin only): the server creates
   * the account with a generated password instead of sending an invitation,
   * answers the password once, and marks the account `must_change_password`.
   * Only `true` is a value; the ordinary invitation simply omits the field.
   */
  initial_password: z.literal(true).optional(),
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
 * No address, ever: the one on the record is used, never one the caller
 * supplies. Accepting an address here would turn a support action into a way
 * to redirect somebody's account recovery to an attacker's inbox.
 *
 * `mode: "initial_password"` (DECISIONS.md §8, employees only, owner_admin
 * only) asks the server to *set* a generated password instead of sending a
 * link: answered once, account marked `must_change_password`. The customer
 * reset takes no mode and stays a link.
 */
export const sendPasswordResetSchema = z.object({
  mode: z.literal('initial_password').optional(),
});

export type SendPasswordResetInput = z.infer<typeof sendPasswordResetSchema>;

/** The customer-user reset: a link and nothing else, so its schema stays empty. */
export const sendCustomerPasswordResetSchema = z.object({});

export type SendCustomerPasswordResetInput = z.infer<typeof sendCustomerPasswordResetSchema>;
