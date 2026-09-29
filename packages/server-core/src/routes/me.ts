import { API_ERROR_CODES } from '@argaman/shared-types';
import { updateMyPreferencesSchema } from '@argaman/shared-validation';
import type { UpdateMyPreferencesInput } from '@argaman/shared-validation';

import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The signed-in identity.
 *
 * API_CONTRACTS.md section 3 has the middleware resolving every request to an
 * actor and a tenant context before any handler runs. This endpoint returns
 * exactly that resolved value and nothing else — it adds no new information to
 * the system, it only lets the client see the answer the server already
 * computed for it.
 *
 * The apps need it because identity is not derivable on the device: a Supabase
 * JWT carries an auth user id, and nothing in it says whether that identity is
 * an employee or a customer user, what role it holds, or which sites it may
 * reach. A technician cannot even ask for their own day without it.
 *
 * Added under the additive rule in API_CONTRACTS.md section 7 rather than
 * transcribed from section 4, which lists no endpoint for it.
 *
 * There is no authorization check here on purpose. The permission matrix
 * governs access to business resources; who you are is not one of them, and a
 * default-deny lookup against a matrix with no `me` row would lock every role
 * out of their own name. Authentication is the whole gate, and the router has
 * already required it.
 */

interface CustomerRow {
  customer_name: string;
}

export const getMeRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/me',
  // Reachable before the second factor is answered or enrolled: who is
  // signed in, and what they must do next, is how a client knows to ask for
  // the code (routes/mfa.ts). It reveals nothing the person does not know.
  mfa: 'challenge',
  handle: async ({ context, database, meta }) => {
    const { actor, tenant } = context;
    // Additive (API_CONTRACTS.md §7): the second-factor step the server
    // resolved for this request (mfa.ts). `applies` is false for every role
    // but management.
    const mfa = {
      applies: context.mfa?.applies ?? false,
      step: context.mfa?.step ?? ('none' as const),
    };

    if (actor.kind === 'employee') {
      return {
        status: 200,
        body: success(
          {
            actor_type: 'employee' as const,
            id: actor.employeeId,
            full_name: actor.fullName,
            role: actor.role,
            customer_id: null,
            customer_name: null,
            // Argaman staff are one tenant. A technician is narrowed per
            // record by ownership, not by tenant, so this stays true for them
            // and the role above is what tells the client to expect a
            // narrowed list.
            all_sites: tenant.allSites,
            site_ids: tenant.siteIds,
            // The "הצג נתוני הדגמה" switch (DECISIONS.md section 42).
            show_demo_data: context.showDemoData !== false,
            // DECISIONS.md section 8: an account still holding a
            // management-issued initial password may open nothing but the
            // choose-a-new-password screen, and this is how both clients know.
            must_change_password: context.mustChangePassword === true,
            mfa,
          },
          meta,
        ),
      };
    }

    const rows = await database.query<CustomerRow>(
      `select name as customer_name from public.customers where id = $1 and deleted_at is null`,
      [actor.customerId],
    );

    return {
      status: 200,
      body: success(
        {
          actor_type: 'customer_user' as const,
          id: actor.customerUserId,
          full_name: actor.fullName,
          role: actor.role,
          customer_id: actor.customerId,
          customer_name: rows[0]?.customer_name ?? null,
          all_sites: tenant.allSites,
          site_ids: tenant.siteIds,
          mfa,
        },
        meta,
      ),
    };
  },
};

/**
 * The signed-in employee's own account state, set by themselves alone: the
 * "הצג נתוני הדגמה" switch (DECISIONS.md section 42), and — because the
 * round that built the initial-password mechanism was allowed no new
 * endpoints — `password_was_changed`, which lowers `must_change_password`
 * (section 8) after the person has chosen a new password with their own
 * Supabase session. Neither is a permission over any resource, so no matrix
 * row governs it; a customer has neither.
 */
export const updateMyPreferencesRoute: RouteDefinition<UpdateMyPreferencesInput, never> = {
  method: 'PATCH',
  pattern: '/me/preferences',
  bodySchema: updateMyPreferencesSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'ההגדרה הזו קיימת לצוות ארגמן בלבד.');
    }
    const employeeId = context.actor.employeeId;
    const before = context.showDemoData !== false;
    const show = body.show_demo_data ?? before;
    const mustChange =
      body.password_was_changed === true ? false : context.mustChangePassword === true;

    await database.transaction(async (tx) => {
      if (body.show_demo_data !== undefined) {
        await tx.query(`update public.employees set show_demo_data = $2 where id = $1`, [
          employeeId,
          body.show_demo_data,
        ]);
        /*
         * Recorded when it changes (release gates, item 9). Whether a screen
         * was showing demonstration rows is the first question when somebody
         * reads a figure off it that does not match the books, and the switch
         * is the one way those rows enter a count (DECISIONS.md section 42).
         * A request that leaves it as it was changes nothing and records
         * nothing.
         */
        if (before !== body.show_demo_data) {
          await writeAuditEntry(tx, context, {
            action: AUDIT_ACTIONS.DEMO_DATA_PREFERENCE_CHANGED,
            entityType: 'employees',
            entityId: employeeId,
            previousValue: { show_demo_data: before },
            newValue: { show_demo_data: body.show_demo_data },
          });
        }
      }

      /*
       * The flag only ever comes *down* here, and only on one's own row.
       * Raising it belongs to management's initial-password operations
       * (routes/identity.ts); the schema admits no `false`, so no client can
       * mark somebody — or themselves — as needing a change. No audit entry:
       * the acts DECISIONS.md section 8 requires audited are management's
       * issue and reset, and the password change itself happened at the
       * provider, not here.
       */
      if (body.password_was_changed === true) {
        await tx.query(`update public.employees set must_change_password = false where id = $1`, [
          employeeId,
        ]);
      }
    });
    return {
      status: 200,
      body: success({ show_demo_data: show, must_change_password: mustChange }, meta),
    };
  },
};

export const meRoutes = [getMeRoute, updateMyPreferencesRoute];
