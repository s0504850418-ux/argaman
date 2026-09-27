import { API_ERROR_CODES } from '@argaman/shared-types';
import type { CustomerUserRole, RequestContext } from '@argaman/shared-types';
import { listCustomerUsersQuerySchema, updateCustomerUserSchema } from '@argaman/shared-validation';
import type { ListCustomerUsersQuery, UpdateCustomerUserInput } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { revokeAllDeviceTokens } from '../device-tokens.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { lockIdentityBestEffort } from '../identity.ts';
import { toIsoString } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';
import { revokeAllSessions } from '../session.ts';

/**
 * Customer-side users, managed from outside.
 *
 * Two matrix rows meet here and they are not the same row. Argaman holds
 * `customer_users` / manage — "reset access, disable — never view passwords" —
 * and an account owner holds `customer_user_site_access` / manage, which the
 * `customer_users` table glosses as managing the accounts of their own
 * organisation. So one endpoint, two authorities, and each does only what its
 * own row grants: Argaman disables an account, the account owner decides which
 * branches a colleague can see.
 *
 * The narrower reading is deliberate. The customer-side matrix names the site
 * access resource and nothing else, so an account owner cannot disable a
 * colleague here — that would be a permission the documents do not grant, and
 * a customer who needs one disabled has an office to telephone.
 *
 * Nothing here touches a credential. Doc 2 section 2 keeps passwords in the
 * auth mechanism alone, and both creating an account and resetting a password
 * are Supabase Auth admin operations rather than rows in this schema — they
 * live behind the identity boundary in routes/identity.ts, where no password
 * appears in either direction.
 */

interface CustomerUserRow {
  id: string;
  customer_id: string;
  customer_name: string;
  auth_user_id: string;
  role: CustomerUserRole;
  full_name: string;
  phone: string | null;
  email: string | null;
  status: string;
  site_ids: string[];
  created_at: Date;
}

const CUSTOMER_USER_COLUMNS = `cu.id, cu.customer_id, c.name as customer_name, cu.auth_user_id,
        cu.role::text as role, cu.full_name, cu.phone, cu.email, cu.status::text as status,
        coalesce(
          (select array_agg(a.site_id order by s.name)
             from public.customer_user_site_access a
             join public.sites s on s.id = a.site_id
            where a.customer_user_id = cu.id),
          '{}'::uuid[]
        ) as site_ids,
        cu.created_at`;

function serialise(row: CustomerUserRow) {
  return {
    id: row.id,
    customer_id: row.customer_id,
    customer_name: row.customer_name,
    role: row.role,
    full_name: row.full_name,
    phone: row.phone,
    email: row.email,
    status: row.status,
    // An account owner reaches every site of their customer implicitly, so
    // their list is empty by design rather than by omission.
    site_ids: row.site_ids,
    created_at: toIsoString(row.created_at),
  };
}

async function loadCustomerUser(sql: SqlExecutor, id: string): Promise<CustomerUserRow> {
  const rows = await sql.query<CustomerUserRow>(
    `select ${CUSTOMER_USER_COLUMNS}
       from public.customer_users cu
       join public.customers c on c.id = cu.customer_id
      where cu.id = $1 and cu.deleted_at is null`,
    [id],
  );
  const user = rows[0];
  if (user === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'המשתמש לא נמצא.');
  }
  return user;
}

/**
 * Which of the two authorities the caller is acting under.
 *
 * Returns the customer an account owner is confined to, or null for Argaman
 * staff, who are confined by the matrix row instead.
 */
function authorizeManagement(context: RequestContext): string | null {
  if (context.actor.kind === 'employee') {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'customer_users',
      action: 'manage',
    });
    return null;
  }

  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'customer_user_site_access',
    action: 'manage',
  });
  return context.actor.customerId;
}

export const listCustomerUsersRoute: RouteDefinition<never, ListCustomerUsersQuery> = {
  method: 'GET',
  pattern: '/customer-users',
  querySchema: listCustomerUsersQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    let ownCustomerId: string | null = null;

    if (context.actor.kind === 'employee') {
      assertAuthorized({
        actor: context.actor,
        tenant: context.tenant,
        resource: 'customer_users',
        action: 'read',
      });
    } else {
      // Reading the people you manage is part of managing them; the customer
      // side has no separate read row, and the RLS policy says the same —
      // an account owner may list their own organisation, a site employee
      // may not.
      assertAuthorized({
        actor: context.actor,
        tenant: context.tenant,
        resource: 'customer_user_site_access',
        action: 'manage',
      });
      ownCustomerId = context.actor.customerId;
    }

    const rows = await database.query<CustomerUserRow>(
      `select ${CUSTOMER_USER_COLUMNS}
         from public.customer_users cu
         join public.customers c on c.id = cu.customer_id
        where cu.deleted_at is null
          and ($1::uuid is null or cu.customer_id = $1::uuid)
          and ($2::uuid is null or cu.customer_id = $2::uuid)
          and ($3::uuid is null or exists (
                select 1 from public.customer_user_site_access a
                 where a.customer_user_id = cu.id and a.site_id = $3::uuid))
        order by c.name, cu.full_name`,
      [ownCustomerId, query.customer_id ?? null, query.site_id ?? null],
    );

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map(serialise) },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

export const updateCustomerUserRoute: RouteDefinition<UpdateCustomerUserInput, never> = {
  method: 'PATCH',
  pattern: '/customer-users/:id',
  bodySchema: updateCustomerUserSchema,
  handle: async ({ context, database, identity, log, body, params, meta }) => {
    const ownCustomerId = authorizeManagement(context);
    const user = await loadCustomerUser(database, params['id']!);

    if (ownCustomerId !== null && user.customer_id !== ownCustomerId) {
      // Another organisation's user reads as one that does not exist.
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'המשתמש לא נמצא.');
    }

    if (ownCustomerId !== null && body.status != null) {
      throw new ApiError(
        API_ERROR_CODES.ROLE_NOT_PERMITTED,
        'שינוי מצב חשבון מתבצע על ידי ארגמן. פנו למשרד.',
        { field: 'status' },
      );
    }

    if (body.site_ids != null && user.role === 'primary_account_owner') {
      // An account owner reaches every site of their customer through the
      // customer itself. Granting them rows would imply the list is what
      // decides, and it is not.
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'בעל החשבון הראשי רואה את כל הסניפים של הלקוח; אין להגדיר לו רשימת סניפים.',
        { field: 'site_ids' },
      );
    }

    if (body.site_ids != null && body.site_ids.length > 0) {
      const belonging = await database.query<{ count: string }>(
        `select count(*)::text as count from public.sites
          where id = any($1::uuid[]) and customer_id = $2 and deleted_at is null`,
        [body.site_ids, user.customer_id],
      );
      if (Number(belonging[0]?.count ?? '0') !== new Set(body.site_ids).size) {
        // The database refuses this too. Saying it plainly is the difference
        // between a mistake somebody can correct and one that looks broken.
        throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'אחד הסניפים אינו שייך ללקוח זה.', {
          field: 'site_ids',
        });
      }
    }

    const updated = await database.transaction(async (tx) => {
      if (body.status != null) {
        await tx.query(
          `update public.customer_users set status = $2::public.customer_user_status
            where id = $1`,
          [user.id, body.status],
        );
      }

      if (body.site_ids != null) {
        const wanted = [...new Set(body.site_ids)];
        await tx.query(
          `delete from public.customer_user_site_access
            where customer_user_id = $1 and not (site_id = any($2::uuid[]))`,
          [user.id, wanted],
        );
        if (wanted.length > 0) {
          await tx.query(
            `insert into public.customer_user_site_access (customer_user_id, site_id)
             select $1, unnest($2::uuid[])
             on conflict (customer_user_id, site_id) do nothing`,
            [user.id, wanted],
          );
        }
      }

      /*
       * Two decisions, two entries.
       *
       * Doc 2 section 9 requires permission changes to be audited, and
       * disabling an account and changing which sites it reaches are
       * different acts by different people. One merged entry would make the
       * log harder to read than the thing it describes.
       */
      if (body.status != null && body.status !== user.status) {
        await writeAuditEntry(tx, context, {
          action:
            body.status === 'disabled'
              ? AUDIT_ACTIONS.CUSTOMER_USER_DISABLED
              : AUDIT_ACTIONS.CUSTOMER_USER_ENABLED,
          entityType: 'customer_users',
          entityId: user.id,
          siteId: null,
          previousValue: { status: user.status },
          newValue: { status: body.status },
        });

        /*
         * A disabled account keeps no devices.
         *
         * Every other route in is already shut on the next request — the actor
         * resolves to nothing and the RLS helpers to NULL — but a queued push
         * does not go through either, and would still arrive on a lock screen.
         * Revoked in the same transaction as the status change, so the two
         * cannot come apart.
         */
        if (body.status === 'disabled') {
          await revokeAllDeviceTokens(tx, { type: 'customer_user', id: user.id });
          // And the sessions, as for an employee (DECISIONS.md §21).
          await revokeAllSessions(tx, user.auth_user_id);
        }
      }

      if (body.site_ids != null) {
        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.CUSTOMER_USER_ACCESS_CHANGED,
          entityType: 'customer_users',
          entityId: user.id,
          siteId: null,
          previousValue: { site_ids: user.site_ids },
          newValue: { site_ids: [...new Set(body.site_ids)] },
        });
      }

      return loadCustomerUser(tx, user.id);
    });

    if (body.status != null && body.status !== user.status) {
      // After the commit, best-effort, for the reason given on the employee
      // route: the row is the control, the provider lock is the backstop.
      await lockIdentityBestEffort({
        identity,
        log,
        requestId: context.requestId,
        authUserId: user.auth_user_id,
        disabled: body.status === 'disabled',
        entityType: 'customer_users',
        entityId: user.id,
      });
    }

    return { status: 200, body: success(serialise(updated), meta) };
  },
};

export const customerUserRoutes = [listCustomerUsersRoute, updateCustomerUserRoute];
