import { API_ERROR_CODES } from '@argaman/shared-types';
import type { RequestContext } from '@argaman/shared-types';
import {
  inviteCustomerUserSchema,
  inviteEmployeeSchema,
  sendCustomerPasswordResetSchema,
  sendPasswordResetSchema,
} from '@argaman/shared-validation';
import type {
  InviteCustomerUserInput,
  InviteEmployeeInput,
  SendPasswordResetInput,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { requireIdentity } from '../identity.ts';
import type { IdentityPort } from '../identity.ts';
import { generateInitialPassword } from '../passwords.ts';
import { success } from '../http.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Creating a person, and sending them a way in.
 *
 * The order of operations here is the whole design, and it is deliberately the
 * order that fails safe rather than the order that is tidy.
 *
 * The identity is created **first**, outside the transaction, because
 * `auth_user_id` is `NOT NULL` on both `employees` and `customer_users`: there
 * is no row to write until the provider has answered. If the row then fails to
 * insert, an invited identity exists with no record behind it — and that
 * identity is inert, because `resolveActor` refuses any caller with no active
 * employee or customer user, and every RLS helper resolves them to NULL. The
 * failure is reported and the operator retries; nothing is left half-usable.
 *
 * The reverse order has no such property. Writing the row first would mean
 * inventing an `auth_user_id`, and a record pointing at an identity that does
 * not exist is a login that silently never works.
 *
 * On passwords (DECISIONS.md §8 as amended, 2026-09-29): a client sends one
 * in no direction, ever. The default flows stay links — Supabase sends them
 * and the person chooses their own secret at the far end. The one exception
 * is management's initial-password mode (`initial_password: true` on the
 * invitation, `mode: "initial_password"` on the employee reset): the
 * **server** generates the password, answers it exactly once, marks the
 * account `must_change_password`, and keeps it nowhere — not on the row, not
 * in the audit entry, and not in the idempotency store, which is handed a
 * redacted copy of the response (`storedBody`) so a replay cannot resurrect
 * it either.
 */

function employeeIdOf(context: RequestContext): string {
  if (context.actor.kind !== 'employee') {
    throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
  }
  return context.actor.employeeId;
}

/** The acting employee's display name, for the audited Hebrew sentence DECISIONS.md §8 dictates. */
function actorFullName(context: RequestContext): string {
  if (context.actor.kind !== 'employee') {
    throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
  }
  return context.actor.fullName;
}

/**
 * Refuses an address that already belongs to the other kind of person.
 *
 * The database's own trigger stops one identity holding both an employee and a
 * customer-user record, which is the rule that matters. This check exists so
 * the refusal arrives as a clear message **before an invitation e-mail is
 * sent**, rather than as a constraint violation after a member of staff has
 * already been asked to set a password for a customer account.
 *
 * It is asked in one direction only, and deliberately: re-inviting somebody of
 * the same kind is harmless and answers with the record they already have, so
 * a resent invitation is not an error. Only the cross-kind case is refused.
 *
 * An employee's address lives on the auth identity rather than on the employee
 * row — `employees` has no email column — so that half joins through
 * `auth.users`.
 */
async function assertAddressIsFree(
  sql: SqlExecutor,
  email: string,
  inviting: 'employee' | 'customer_user',
): Promise<void> {
  const rows =
    inviting === 'employee'
      ? await sql.query<{ id: string }>(
          `select id from public.customer_users
            where lower(email) = lower($1) and deleted_at is null
            limit 1`,
          [email],
        )
      : await sql.query<{ id: string }>(
          `select e.id
             from public.employees e
             join auth.users u on u.id = e.auth_user_id
            where lower(u.email) = lower($1) and e.deleted_at is null
            limit 1`,
          [email],
        );

  if (rows[0] !== undefined) {
    throw new ApiError(API_ERROR_CODES.CONFLICT, 'כתובת הדוא״ל כבר משויכת למשתמש קיים.', {
      field: 'email',
    });
  }
}

/**
 * The identity behind an address: found here, or created by the provider.
 *
 * Supabase Auth refuses to invite an address it already holds ("already
 * registered"), and its admin user listing has failed on Staging whenever a
 * seeded row carried a NULL token column (QA H3, and again on 2026-09-23) —
 * so a repeated invitation used to answer 500 instead of `already_existed`.
 * The database this API already holds is the authoritative list of
 * identities, and one lookup in it decides: an address that exists is used
 * as it is, without a second e-mail; an address that does not is invited.
 */
async function inviteOrFindIdentity(
  sql: SqlExecutor,
  provider: IdentityPort,
  input: { email: string; fullName: string },
): Promise<{ authUserId: string; created: boolean }> {
  const rows = await sql.query<{ id: string }>(
    `select id from auth.users where lower(email) = lower($1) and deleted_at is null limit 1`,
    [input.email.trim()],
  );
  if (rows[0] !== undefined) return { authUserId: rows[0].id, created: false };

  return provider.inviteUser(input);
}

export const inviteEmployeeRoute: RouteDefinition<InviteEmployeeInput, never> = {
  method: 'POST',
  pattern: '/employees/invite',
  bodySchema: inviteEmployeeSchema,
  idempotent: true,
  handle: async ({ context, database, identity, body, meta }) => {
    // `employees` (C/U — role changes) is owner_admin alone. Creating a member
    // of staff is choosing what they may do, which is the same authority.
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'employees',
      action: 'create',
    });

    const provider = requireIdentity(identity);
    const actingEmployeeId = employeeIdOf(context);
    await assertAddressIsFree(database, body.email, 'employee');

    /*
     * "סיסמה ראשונית" (DECISIONS.md §8): no e-mail leaves this branch — the
     * address is a username, not a mailbox. The permission is the same
     * `employees`/`create` asserted above, which is owner_admin alone.
     */
    const withInitialPassword = body.initial_password === true;

    // The identity behind the address, when one exists. The database this API
    // already holds is the authoritative list of identities
    // (`inviteOrFindIdentity` says why), and both modes must know the answer
    // before asking the provider for anything.
    const held = await database.query<{ id: string }>(
      `select id from auth.users where lower(email) = lower($1) and deleted_at is null limit 1`,
      [body.email.trim()],
    );
    const heldIdentity = held[0]?.id ?? null;

    if (heldIdentity !== null) {
      const existing = await database.query<{ id: string }>(
        `select id from public.employees where auth_user_id = $1`,
        [heldIdentity],
      );
      if (existing[0] !== undefined) {
        // The identity already belongs to a member of staff. Answering with
        // the record rather than failing makes a retried invitation harmless.
        // Deliberately no password is generated for this answer, whatever the
        // mode: "already existed" reports what exists, it issues nothing.
        return {
          status: 200,
          body: success(
            { employee_id: existing[0].id, invited: false, already_existed: true },
            meta,
          ),
        };
      }
    }

    // Generated only now, held only in this stack frame, and never written
    // anywhere below — the response carries it once and the redacted
    // `storedBody` is what the idempotency store keeps.
    const initialPassword = withInitialPassword ? generateInitialPassword() : null;

    let authUserId: string;
    if (heldIdentity !== null) {
      // An identity with no record behind it is inert (file comment above):
      // typically this same operation retried after a failed insert. The
      // initial-password mode claims it with the fresh password; the
      // invitation mode reuses it without a second e-mail, as before.
      if (initialPassword !== null) {
        await provider.setUserPassword({ authUserId: heldIdentity, password: initialPassword });
      }
      authUserId = heldIdentity;
    } else if (initialPassword !== null) {
      const created = await provider.createUserWithPassword({
        email: body.email,
        fullName: body.full_name,
        password: initialPassword,
      });
      authUserId = created.authUserId;
    } else {
      const invitation = await provider.inviteUser({
        email: body.email,
        fullName: body.full_name,
      });
      authUserId = invitation.authUserId;
    }

    const employeeId = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `insert into public.employees
           (auth_user_id, role, full_name, phone, territory, status, must_change_password)
         values ($1, $2::public.employee_role, $3, $4, $5, 'active', $6)
         returning id`,
        [authUserId, body.role, body.full_name, body.phone, body.territory, withInitialPassword],
      );
      const id = rows[0]!.id;

      await writeAuditEntry(tx, context, {
        action: withInitialPassword
          ? AUDIT_ACTIONS.INITIAL_PASSWORD_CREATED
          : AUDIT_ACTIONS.EMPLOYEE_INVITED,
        entityType: 'employees',
        entityId: id,
        // The address is recorded because who was invited is the whole point
        // of the entry. Nothing else about the identity is — and never the
        // password. The `note` is the exact sentence DECISIONS.md §8 requires.
        newValue: {
          role: body.role,
          email: body.email,
          invited_by: actingEmployeeId,
          ...(withInitialPassword
            ? { note: `נוצר עם סיסמה ראשונית על ידי ${actorFullName(context)}` }
            : {}),
        },
      });

      return id;
    });

    if (initialPassword !== null) {
      const answered = {
        employee_id: employeeId,
        invited: false,
        already_existed: false,
        must_change_password: true,
      };
      return {
        status: 201,
        body: success({ ...answered, initial_password: initialPassword }, meta),
        // "Never stored": the idempotency store keeps the answer without the
        // password, so a replay confirms the account and shows nothing.
        storedBody: success(answered, meta),
      };
    }

    return {
      status: 201,
      body: success({ employee_id: employeeId, invited: true, already_existed: false }, meta),
    };
  },
};

export const inviteCustomerUserRoute: RouteDefinition<InviteCustomerUserInput, never> = {
  method: 'POST',
  pattern: '/customer-users/invite',
  bodySchema: inviteCustomerUserSchema,
  idempotent: true,
  handle: async ({ context, database, identity, body, meta }) => {
    // `customer_users` (R, manage — from Argaman side): owner_admin and the
    // office. The matrix's gloss is "reset access, disable — never view
    // passwords", and this endpoint sees no password either.
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'customer_users',
      action: 'manage',
    });

    const provider = requireIdentity(identity);
    await assertAddressIsFree(database, body.email, 'customer_user');

    const customers = await database.query<{ id: string }>(
      `select id from public.customers where id = $1 and deleted_at is null`,
      [body.customer_id],
    );
    if (customers[0] === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הלקוח לא נמצא.', { field: 'customer_id' });
    }

    /*
     * Every named site must belong to the customer, and it is checked before
     * the e-mail goes out.
     *
     * Dropping a foreign site quietly would answer "invited" while the person
     * cannot see the branch the office meant, and the office would learn it
     * from the customer. Refusing is also what PATCH /customer-users/:id does
     * for the same mistake, so the two ways of granting access agree.
     */
    const siteIds = body.role === 'site_employee' ? [...new Set(body.site_ids)] : [];
    if (siteIds.length > 0) {
      const belonging = await database.query<{ count: string }>(
        `select count(*)::text as count from public.sites
          where id = any($1::uuid[]) and customer_id = $2 and deleted_at is null`,
        [siteIds, body.customer_id],
      );
      if (Number(belonging[0]?.count ?? '0') !== siteIds.length) {
        throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'אחד הסניפים אינו שייך ללקוח זה.', {
          field: 'site_ids',
        });
      }
    }

    const invitation = await inviteOrFindIdentity(database, provider, {
      email: body.email,
      fullName: body.full_name,
    });

    const existing = await database.query<{ id: string; customer_id: string }>(
      `select id, customer_id from public.customer_users where auth_user_id = $1`,
      [invitation.authUserId],
    );
    if (existing[0] !== undefined) {
      if (existing[0].customer_id !== body.customer_id) {
        /*
         * One address, one customer.
         *
         * The identity behind this address already signs in as a user of a
         * different customer. Answering "already existed" here would hand the
         * office that user's id as though it were the one they asked for, and
         * a record cannot belong to two customers at once.
         */
        throw new ApiError(API_ERROR_CODES.CONFLICT, 'כתובת הדוא״ל כבר משויכת ללקוח אחר.', {
          field: 'email',
        });
      }
      return {
        status: 200,
        body: success(
          { customer_user_id: existing[0].id, invited: false, already_existed: true },
          meta,
        ),
      };
    }

    const customerUserId = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `insert into public.customer_users
           (customer_id, auth_user_id, role, full_name, phone, email, status)
         values ($1, $2, $3::public.customer_user_role, $4, $5, $6, 'active')
         returning id`,
        [
          body.customer_id,
          invitation.authUserId,
          body.role,
          body.full_name,
          body.phone,
          body.email,
        ],
      );
      const id = rows[0]!.id;

      /*
       * Explicit site rows only for a site_employee.
       *
       * A primary_account_owner reaches every site of their own customer
       * implicitly, and writing access rows for them as well would create a
       * second, divergent answer to "which sites may this person see" — one
       * that would then drift the first time a new branch opened.
       */
      if (siteIds.length > 0) {
        // Already checked to belong to the customer, before the invitation
        // went out. The condition is repeated here so the write can never be
        // wider than the check, whatever changed in between.
        await tx.query(
          `insert into public.customer_user_site_access (customer_user_id, site_id)
           select $1, s.id from public.sites s
            where s.id = any($2::uuid[]) and s.customer_id = $3 and s.deleted_at is null
           on conflict (customer_user_id, site_id) do nothing`,
          [id, siteIds, body.customer_id],
        );
      }

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.CUSTOMER_USER_INVITED,
        entityType: 'customer_users',
        entityId: id,
        newValue: { customer_id: body.customer_id, role: body.role, email: body.email },
      });

      return id;
    });

    return {
      status: 201,
      body: success(
        { customer_user_id: customerUserId, invited: true, already_existed: false },
        meta,
      ),
    };
  },
};

/**
 * Sending somebody a way back in.
 *
 * The address comes from the record, never from the request. Accepting one
 * would turn a support action into a way to redirect an account recovery to
 * somebody else's inbox — which is the whole of the attack, and it needs no
 * password to work.
 *
 * `mode: "initial_password"` (DECISIONS.md §8) is the second way back in:
 * instead of a link, the server sets a generated password at the provider,
 * answers it once, and marks the account `must_change_password`. That mode
 * is owner_admin's alone — said explicitly below, on top of the
 * `employees`/`update` row already being owner_admin-only, because the
 * governing text names the role and a future widening of the general row
 * must not silently widen this.
 */
export const resetEmployeePasswordRoute: RouteDefinition<SendPasswordResetInput, never> = {
  method: 'POST',
  pattern: '/employees/:id/password-reset',
  bodySchema: sendPasswordResetSchema,
  idempotent: true,
  handle: async ({ context, database, identity, body, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'employees',
      action: 'update',
    });

    const withInitialPassword = body.mode === 'initial_password';
    if (
      withInitialPassword &&
      (context.actor.kind !== 'employee' || context.actor.role !== 'owner_admin')
    ) {
      // DECISIONS.md §8: issuing a credential is management's alone. The
      // office keeps the link-based reset above; this branch is the clear
      // refusal for anybody else, whatever the matrix row comes to allow.
      throw new ApiError(
        API_ERROR_CODES.ROLE_NOT_PERMITTED,
        'איפוס עם סיסמה ראשונית שמור להנהלה בלבד. המשרד יכול לשלוח קישור איפוס.',
      );
    }

    const provider = requireIdentity(identity);

    const rows = await database.query<{
      id: string;
      auth_user_id: string;
      email: string | null;
    }>(
      `select e.id, e.auth_user_id, u.email
         from public.employees e
         join auth.users u on u.id = e.auth_user_id
        where e.id = $1 and e.deleted_at is null`,
      [params['id']!],
    );
    const employee = rows[0];
    if (employee === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'העובד לא נמצא.');
    }

    if (withInitialPassword) {
      // Held only in this stack frame; the response carries it once, the
      // idempotency store keeps the redacted `storedBody`, and nothing else
      // ever sees it. The provider is written first, so a failure here
      // leaves the flag down and the old password working — retryable —
      // rather than an account told to change a password nobody set.
      const initialPassword = generateInitialPassword();
      await provider.setUserPassword({
        authUserId: employee.auth_user_id,
        password: initialPassword,
      });

      await database.transaction(async (tx) => {
        await tx.query(`update public.employees set must_change_password = true where id = $1`, [
          employee.id,
        ]);
        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.INITIAL_PASSWORD_RESET,
          entityType: 'employees',
          entityId: employee.id,
          // The exact sentence DECISIONS.md §8 requires, and no password.
          newValue: { note: `סיסמה אופסה על ידי ${actorFullName(context)}` },
        });
      });

      const answered = { employee_id: employee.id, must_change_password: true };
      return {
        status: 200,
        body: success({ ...answered, initial_password: initialPassword }, meta),
        storedBody: success(answered, meta),
      };
    }

    if (employee.email === null || employee.email === '') {
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'לא רשומה כתובת דוא״ל למשתמש זה, ולכן לא ניתן לשלוח קישור איפוס.',
      );
    }

    await provider.sendPasswordReset({ email: employee.email });

    await database.transaction(async (tx) => {
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.PASSWORD_RESET_SENT,
        entityType: 'employees',
        entityId: employee.id,
      });
    });

    return { status: 200, body: success({ sent: true }, meta) };
  },
};

export const resetCustomerUserPasswordRoute: RouteDefinition<Record<string, never>, never> = {
  method: 'POST',
  pattern: '/customer-users/:id/password-reset',
  // The empty schema, deliberately: a customer account has no initial-password
  // mode (DECISIONS.md §8 names employees alone), so no mode field exists here.
  bodySchema: sendCustomerPasswordResetSchema,
  idempotent: true,
  handle: async ({ context, database, identity, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'customer_users',
      action: 'manage',
    });

    const provider = requireIdentity(identity);

    const rows = await database.query<{ id: string; email: string | null }>(
      `select cu.id, coalesce(cu.email, u.email) as email
         from public.customer_users cu
         join auth.users u on u.id = cu.auth_user_id
        where cu.id = $1 and cu.deleted_at is null`,
      [params['id']!],
    );
    const user = rows[0];
    if (user === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'המשתמש לא נמצא.');
    }
    if (user.email === null || user.email === '') {
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'לא רשומה כתובת דוא״ל למשתמש זה, ולכן לא ניתן לשלוח קישור איפוס.',
      );
    }

    await provider.sendPasswordReset({ email: user.email });

    await database.transaction(async (tx) => {
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.PASSWORD_RESET_SENT,
        entityType: 'customer_users',
        entityId: user.id,
      });
    });

    return { status: 200, body: success({ sent: true }, meta) };
  },
};

export const identityRoutes = [
  inviteEmployeeRoute,
  inviteCustomerUserRoute,
  resetEmployeePasswordRoute,
  resetCustomerUserPasswordRoute,
];
