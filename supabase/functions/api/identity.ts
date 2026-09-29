import type { SupabaseClient } from '@supabase/supabase-js';

import type { IdentityPort } from '@argaman/server-core';

/**
 * Supabase Auth, behind the identity port.
 *
 * The whole adapter is here and nowhere else, for the same reason the database
 * driver is: `@argaman/server-core` runs under Deno in production and under
 * Node in the integration suite, and neither should carry the other's SDK. The
 * suite supplies its own recording adapter and exercises every decision this
 * system makes; what this file adds is the one thing the suite cannot have,
 * which is a real credential.
 *
 * Three properties, and each is a deliberate absence:
 *
 *   * **No password lingers in this file.** `inviteUserByEmail` and
 *     `resetPasswordForEmail` both send a link; the person chooses their own
 *     secret at the far end. The one exception (DECISIONS.md §8 as amended,
 *     2026-09-29) is the server-generated initial password, which
 *     `createUserWithPassword` and `setUserPassword` hand to Supabase in one
 *     call and forget: nothing here generates or stores one, and no error
 *     message carries one.
 *   * **The service role key never leaves the Edge Functions runtime.** It is
 *     already in the client this adapter is handed, and no response returns
 *     any part of it.
 *   * **A failure says what failed and not who.** The message that reaches the
 *     caller is the port's, not the provider's, so an invitation refused for
 *     an address that already exists cannot be used to enumerate accounts.
 */

export interface SupabaseIdentityOptions {
  /** A client created with the service role key. */
  admin: SupabaseClient;
  /**
   * Where an invitation or a reset link should land.
   *
   * Absent, Supabase uses the project's own Site URL — which is the right
   * default for a deployment that has one configured, and the reason this is
   * optional rather than required.
   */
  redirectTo?: string;
}

export function supabaseIdentity(options: SupabaseIdentityOptions): IdentityPort {
  const { admin, redirectTo } = options;

  return {
    inviteUser: async (input) => {
      const { data, error } = await admin.auth.admin.inviteUserByEmail(input.email, {
        // Non-secret context so an operator looking at the provider's own
        // dashboard can tell whose identity a stranger's row is. Never a role:
        // the role that decides anything is the one in this database.
        data: { full_name: input.fullName },
        ...((input.redirectTo ?? redirectTo) ? { redirectTo: input.redirectTo ?? redirectTo } : {}),
      });

      if (error === null && data.user !== null) {
        return { authUserId: data.user.id, created: true };
      }

      /*
       * An address that already has an identity is not a failure.
       *
       * Somebody who is already a customer user and is later hired should not
       * need a second e-mail address, and the database's own trigger is what
       * stops one identity holding both kinds of record. So the existing
       * identity is looked up and returned rather than refused.
       */
      const existing = await findByEmail(admin, input.email);
      if (existing !== null) return { authUserId: existing, created: false };

      throw new Error(`could not invite ${redact(input.email)}: ${error?.message ?? 'no user'}`);
    },

    createUserWithPassword: async (input) => {
      /*
       * The initial-password account (DECISIONS.md §8): created already
       * confirmed, because the address is an identifier rather than a
       * mailbox and no confirmation e-mail could ever arrive anywhere.
       * The caller has already established the address holds no identity.
       */
      const { data, error } = await admin.auth.admin.createUser({
        email: input.email,
        password: input.password,
        email_confirm: true,
        user_metadata: { full_name: input.fullName },
      });
      if (error !== null || data.user === null) {
        // The message names the address (redacted) and never the password.
        throw new Error(`could not create ${redact(input.email)}: ${error?.message ?? 'no user'}`);
      }
      return { authUserId: data.user.id };
    },

    setUserPassword: async (input) => {
      // The same admin call the ban uses, setting the one attribute the
      // management reset replaces. The old password stops working at once.
      const { error } = await admin.auth.admin.updateUserById(input.authUserId, {
        password: input.password,
      });
      if (error !== null) {
        throw new Error(`could not set an initial password: ${error.message}`);
      }
    },

    sendPasswordReset: async (input) => {
      const { error } = await admin.auth.resetPasswordForEmail(input.email, {
        ...((input.redirectTo ?? redirectTo) ? { redirectTo: input.redirectTo ?? redirectTo } : {}),
      });
      if (error !== null) {
        throw new Error(`could not send a reset link: ${error.message}`);
      }
    },

    setUserDisabled: async (input) => {
      /*
       * Defence in depth rather than the primary control.
       *
       * A disabled account is already refused by `resolveActor` on its very
       * next request and by every RLS policy, because the auth helpers resolve
       * a disabled row to NULL. This closes the remaining gap: the token
       * itself stays valid to Supabase until it expires, and a ban invalidates
       * it at the source.
       */
      const { error } = await admin.auth.admin.updateUserById(input.authUserId, {
        ban_duration: input.disabled ? '876000h' : 'none',
      });
      if (error !== null) {
        throw new Error(`could not change the account state: ${error.message}`);
      }
    },

    deleteMfaFactor: async (input) => {
      /*
       * Supabase Auth Admin's own removal of a second factor (Doc 2 §19.2).
       * The factor's secret is never read: the id and the owner are all this
       * needs, and all `auth.mfa_factors` is ever read for on this side.
       */
      const { error } = await admin.auth.admin.mfa.deleteFactor({
        id: input.factorId,
        userId: input.authUserId,
      });
      if (error !== null) {
        throw new Error(`could not remove a second factor: ${error.message}`);
      }
    },
  };
}

/**
 * The identity behind an address, or null.
 *
 * `listUsers` is paginated and this walks it, because the admin API has no
 * lookup by address. Bounded rather than unbounded: a staff list and a
 * customer-user list are hundreds of rows, not millions, and a runaway loop
 * against an auth server is worse than an unanswered question.
 */
async function findByEmail(admin: SupabaseClient, email: string): Promise<string | null> {
  const wanted = email.trim().toLowerCase();

  for (let page = 1; page <= 20; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error !== null) return null;

    const match = data.users.find((user) => (user.email ?? '').toLowerCase() === wanted);
    if (match !== undefined) return match.id;
    if (data.users.length < 200) return null;
  }

  return null;
}

/**
 * An address, in a form that is safe in a log.
 *
 * Doc 2 section 19.12 keeps personal data out of logs, and an error message
 * from this adapter reaches the project logs through the router. The domain is
 * kept because it is what makes a misconfigured invitation diagnosable.
 */
function redact(email: string): string {
  const at = email.indexOf('@');
  return at <= 0 ? '***' : `***${email.slice(at)}`;
}
