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
  handle: async ({ context, database, meta }) => {
    const { actor, tenant } = context;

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
        },
        meta,
      ),
    };
  },
};

export const meRoutes = [getMeRoute];
