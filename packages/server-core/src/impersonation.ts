import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { EmployeeId, RequestContext } from '@argaman/shared-types';

import { buildRequestContext } from './context.ts';
import type { SqlExecutor } from './database.ts';
import { ApiError } from './errors.ts';

/**
 * Display mode — "הצגה כ…" (owner approval 2026-10-01, finding 20).
 *
 * The owner's one account can work the system as any user, to walk a flow
 * end to end. The credential never changes: it is the owner's own
 * authenticated, live session, verified exactly as always. On top of it the
 * client sends one header naming who to display as, and the server rebuilds
 * the request's context as that user — actor, tenant scope, demo switch —
 * so every permission check from that point on asks about the DISPLAYED
 * user. What a technician may not do is refused in display mode too, by the
 * same code, with no change to the permission matrix or to RLS.
 *
 * The header is an instruction, not a credential: presented by anyone who
 * is not an authenticated, active owner it is refused outright (and that
 * refusal is pinned by a forged-header test). Its lifetime is the owner's
 * own token lifetime — nothing outlives the session that carries it.
 *
 * Boundaries, each enforced here or in the router:
 *   * device registration and the offline hand-in are refused in display
 *     mode, so the displayed user's push and devices are never touched;
 *   * in production the mode is read-only — every write is refused in
 *     words — except for a displayed customer user of a demonstration
 *     customer (`is_demo`), the one kind of account meant for walking flows
 *     there;
 *   * every audited act carries the truth: the owner as the actor, marked
 *     "בוצע על ידי הבעלים במצב הצגה כ-<משתמש>" (audit.ts).
 */

export const DISPLAY_AS_HEADER = 'X-Display-As';

export interface DisplayTarget {
  kind: 'employee' | 'customer_user';
  id: string;
}

/** `employee:<uuid>` or `customer_user:<uuid>`; anything else is refused. */
export function parseDisplayHeader(value: string): DisplayTarget {
  const [kind, id, ...rest] = value.split(':');
  if (
    rest.length > 0 ||
    (kind !== 'employee' && kind !== 'customer_user') ||
    id === undefined ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  ) {
    throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'כותרת מצב ההצגה אינה תקינה.', {
      field: DISPLAY_AS_HEADER,
    });
  }
  return { kind, id };
}

export interface ResolvedDisplayTarget {
  kind: 'employee' | 'customer_user';
  id: string;
  authUserId: string;
  fullName: string;
  role: string;
  /** A customer user of a demonstration customer: writable even in production. */
  isDemo: boolean;
}

/** The displayed user must exist, be active and still have an identity. */
export async function loadDisplayTarget(
  sql: SqlExecutor,
  target: DisplayTarget,
): Promise<ResolvedDisplayTarget> {
  const rows =
    target.kind === 'employee'
      ? await sql.query<{
          auth_user_id: string;
          full_name: string;
          role: string;
          is_demo: boolean;
        }>(
          `select auth_user_id, full_name, role::text as role, false as is_demo
             from public.employees
            where id = $1 and status = 'active' and deleted_at is null`,
          [target.id],
        )
      : await sql.query<{
          auth_user_id: string;
          full_name: string;
          role: string;
          is_demo: boolean;
        }>(
          `select cu.auth_user_id, cu.full_name, cu.role::text as role, c.is_demo
             from public.customer_users cu
             join public.customers c on c.id = cu.customer_id
            where cu.id = $1 and cu.status = 'active' and cu.deleted_at is null`,
          [target.id],
        );
  const row = rows[0];
  if (row?.auth_user_id == null) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'המשתמש להצגה לא נמצא או אינו פעיל.');
  }
  return {
    kind: target.kind,
    id: target.id,
    authUserId: row.auth_user_id,
    fullName: row.full_name,
    role: row.role,
    isDemo: row.is_demo,
  };
}

/**
 * Turns the owner's verified context into the displayed user's.
 *
 * Only an active owner_admin may ask; everyone else is refused before
 * anything is looked up, which is the forged-header case. The displayed
 * context is built by the same `buildRequestContext` every request uses, so
 * the actor, the tenant scope and the demo switch are the displayed user's
 * own — and `impersonation` carries the owner for the audit trail.
 */
export async function resolveDisplayContext(
  sql: SqlExecutor,
  real: RequestContext,
  headerValue: string,
): Promise<RequestContext> {
  if (real.actor.kind !== 'employee' || real.actor.role !== 'owner_admin') {
    throw new ApiError(API_ERROR_CODES.FORBIDDEN, 'מצב הצגה שמור לבעלים בלבד.');
  }

  const target = await loadDisplayTarget(sql, parseDisplayHeader(headerValue));

  const displayed = await buildRequestContext(sql, {
    authUserId: target.authUserId,
    requestId: real.requestId,
    idempotencyKey: real.idempotencyKey,
    now: real.now,
  });

  return {
    ...displayed,
    impersonation: {
      ownerEmployeeId: asBranded<EmployeeId>(real.actor.employeeId),
      ownerName: real.actor.fullName,
      displayedName: target.fullName,
      displayedIsDemo: target.isDemo,
    },
  };
}

/** The write paths display mode never touches, whatever the environment. */
const DISPLAY_BLOCKED_PREFIXES = ['/device-tokens', '/offline-reconciliation'] as const;

export function displayModeRefusal(
  context: RequestContext,
  input: { method: string; pattern: string; environment: string | undefined },
): string | null {
  if (context.impersonation === undefined) return null;
  if (input.method === 'GET') return null;
  // Entering and leaving the mode is always allowed — leaving especially.
  if (input.pattern.startsWith('/impersonation/')) return null;
  if (DISPLAY_BLOCKED_PREFIXES.some((prefix) => input.pattern.startsWith(prefix))) {
    return 'פעולה זו אינה זמינה במצב הצגה: רישום מכשירים ומסירת עבודה שמורים לאדם עצמו.';
  }
  // Production is read-only in display mode, except a demonstration
  // customer's user — the account meant for walking flows there.
  if (input.environment === 'production' && !context.impersonation.displayedIsDemo) {
    return 'מצב הצגה בסביבת הייצור הוא לקריאה בלבד.';
  }
  return null;
}
