import { API_ERROR_CODES } from '@argaman/shared-types';
import type { RequestContext } from '@argaman/shared-types';
import type { UpdateOwnProfileInput } from '@argaman/shared-validation';
import { updateOwnProfileSchema } from '@argaman/shared-validation';

import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { assertAuthorized } from '../authorization.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { requireIdentity } from '../identity.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The caller's own profile (fix run 2026-10-01, finding 13): name and
 * telephone, for every role on both sides of the matrix, and nobody
 * else's — the route carries no id, so the record under its hands is the
 * caller's by construction, exactly as the device registry works. The
 * sign-in email is NOT here: it changes only through the office's
 * identity operations. Every change is audited.
 *
 * `POST /profile/password-reset` is the existing reset flow pointed at
 * oneself: a link to the address on the caller's own record, through the
 * same identity provider the office uses. No password crosses this API
 * in either direction.
 */

function assertMayEditOwnProfile(context: RequestContext): void {
  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'own_profile',
    action: 'update',
    // Own-scope, and always own: there is no id to aim anywhere else.
    ownership: { isOwnRecord: true },
  });
}

export const updateOwnProfileRoute: RouteDefinition<UpdateOwnProfileInput, never> = {
  method: 'PATCH',
  pattern: '/profile',
  bodySchema: updateOwnProfileSchema,
  handle: async ({ context, database, body, meta }) => {
    assertMayEditOwnProfile(context);

    if (context.actor.kind === 'employee') {
      const employeeId = context.actor.employeeId;
      const result = await database.transaction(async (tx) => {
        const before = await tx.query<{ full_name: string; phone: string | null }>(
          `select full_name, phone from public.employees where id = $1`,
          [employeeId],
        );
        const rows = await tx.query<{ full_name: string; phone: string | null }>(
          `update public.employees
              set full_name = coalesce($2, full_name),
                  phone = case when $3::boolean then $4 else phone end
            where id = $1 and deleted_at is null
            returning full_name, phone`,
          [employeeId, body.full_name, body.phone !== undefined, body.phone ?? null],
        );
        if (rows[0] === undefined) {
          throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'העובד לא נמצא.');
        }
        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.EMPLOYEE_UPDATED,
          entityType: 'employees',
          entityId: employeeId,
          previousValue: before[0] ?? {},
          newValue: { full_name: rows[0].full_name, phone: rows[0].phone, self: true },
        });
        return rows[0];
      });
      return {
        status: 200,
        body: success({ full_name: result.full_name, phone: result.phone }, meta),
      };
    }

    if (context.actor.kind === 'customer_user') {
      const customerUserId = context.actor.customerUserId;
      const result = await database.transaction(async (tx) => {
        const before = await tx.query<{ full_name: string; phone: string | null }>(
          `select full_name, phone from public.customer_users where id = $1`,
          [customerUserId],
        );
        const rows = await tx.query<{ full_name: string; phone: string | null }>(
          `update public.customer_users
              set full_name = coalesce($2, full_name),
                  phone = case when $3::boolean then $4 else phone end
            where id = $1 and deleted_at is null
            returning full_name, phone`,
          [customerUserId, body.full_name, body.phone !== undefined, body.phone ?? null],
        );
        if (rows[0] === undefined) {
          throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'המשתמש לא נמצא.');
        }
        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.CUSTOMER_USER_UPDATED,
          entityType: 'customer_users',
          entityId: customerUserId,
          previousValue: before[0] ?? {},
          newValue: { full_name: rows[0].full_name, phone: rows[0].phone, self: true },
        });
        return rows[0];
      });
      return {
        status: 200,
        body: success({ full_name: result.full_name, phone: result.phone }, meta),
      };
    }

    throw new ApiError(API_ERROR_CODES.FORBIDDEN, 'אין פרופיל לעדכן עבור הקריאה הזאת.');
  },
};

export const ownPasswordResetRoute: RouteDefinition<never, never> = {
  method: 'POST',
  pattern: '/profile/password-reset',
  idempotent: true,
  handle: async ({ context, database, identity, meta }) => {
    assertMayEditOwnProfile(context);
    const provider = requireIdentity(identity);

    const rows =
      context.actor.kind === 'employee'
        ? await database.query<{ email: string | null }>(
            `select u.email
               from public.employees e
               join auth.users u on u.id = e.auth_user_id
              where e.id = $1 and e.deleted_at is null`,
            [context.actor.employeeId],
          )
        : context.actor.kind === 'customer_user'
          ? await database.query<{ email: string | null }>(
              `select u.email
                 from public.customer_users cu
                 join auth.users u on u.id = cu.auth_user_id
                where cu.id = $1 and cu.deleted_at is null`,
              [context.actor.customerUserId],
            )
          : [];

    const email = rows[0]?.email ?? null;
    if (email === null || email === '') {
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'לא רשומה כתובת דוא״ל לחשבון הזה, ולכן לא ניתן לשלוח קישור איפוס.',
      );
    }

    await provider.sendPasswordReset({ email });

    return { status: 200, body: success({ sent: true }, meta) };
  },
};

export const profileRoutes = [updateOwnProfileRoute, ownPasswordResetRoute];
