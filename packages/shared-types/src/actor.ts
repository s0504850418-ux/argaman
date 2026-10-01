import type { AuthUserId, CustomerId, CustomerUserId, EmployeeId, SiteId } from './branded.ts';
import type { CustomerUserRole, EmployeeRole } from './enums.ts';
import type { AuthAssuranceLevel, MfaState } from './mfa.ts';

/**
 * The resolved caller.
 *
 * API_CONTRACTS.md section 3: middleware turns the Supabase JWT into an actor
 * plus a tenant context before any handler runs. Handlers never see a raw JWT
 * and never resolve identity themselves.
 */

export interface EmployeeActor {
  kind: 'employee';
  authUserId: AuthUserId;
  employeeId: EmployeeId;
  role: EmployeeRole;
  fullName: string;
  /**
   * True only when the hardened super-admin flag is enabled for this actor.
   * Off by default. Every request made with it set is written to `audit_log`
   * (Doc 2 section 19.18).
   */
  tenantBoundaryOverrideEnabled: boolean;
}

export interface CustomerActor {
  kind: 'customer_user';
  authUserId: AuthUserId;
  customerUserId: CustomerUserId;
  customerId: CustomerId;
  role: CustomerUserRole;
  fullName: string;
}

export type Actor = EmployeeActor | CustomerActor;

/**
 * The set of sites the actor may touch, resolved once per request.
 *
 * For an employee this is the whole tenant (Argaman operates one tenant today,
 * bounded by territory), expressed as `allSites: true`. For a customer user it
 * is the explicit list derived from `customer_user_site_access`, which is what
 * every customer-side RLS policy and every handler check keys off.
 */
export interface TenantContext {
  allSites: boolean;
  siteIds: readonly SiteId[];
  customerId: CustomerId | null;
}

/**
 * Display mode (finding 20, 2026-10-01): the context belongs to the
 * DISPLAYED user — actor, tenant, demo switch — and this names the owner
 * actually acting, for the audit trail and the write gates. Present only
 * when the router honoured the display header for an authenticated owner.
 */
export interface ImpersonationContext {
  ownerEmployeeId: EmployeeId;
  ownerName: string;
  displayedName: string;
  /** A customer user of a demonstration customer: writable even in production. */
  displayedIsDemo: boolean;
}

export interface RequestContext {
  requestId: string;
  actor: Actor;
  tenant: TenantContext;
  /** Set while the owner displays as another user (finding 20). */
  impersonation?: ImpersonationContext;
  /** Server clock at the moment the request entered the API layer, UTC. */
  now: Date;
  idempotencyKey: string | null;
  /**
   * The viewer's "הצג נתוני הדגמה" switch (DECISIONS.md section 42). False
   * leaves demonstration rows out of every list and summary. Absent means
   * shown, which is the default and every test's context.
   */
  showDemoData?: boolean;
  /**
   * True while an employee account still holds a management-issued initial
   * password (DECISIONS.md section 8): the first sign-in must choose a new
   * one. Read in the same query as the actor, carried so `GET /me` can say so
   * and `PATCH /me/preferences` can clear it. Absent — a customer, or every
   * test's hand-built context — reads as false.
   */
  mustChangePassword?: boolean;
  /**
   * The authenticator assurance level of the verified access token (Doc 2
   * §19.2): `aal2` once the session has answered a second factor. Absent
   * means `aal1`, which is every test's context and every token without the
   * claim.
   */
  assurance?: AuthAssuranceLevel;
  /** Where the caller stands toward the second factor. Absent outside the request pipeline. */
  mfa?: MfaState;
}

export function isEmployeeActor(actor: Actor): actor is EmployeeActor {
  return actor.kind === 'employee';
}

export function isCustomerActor(actor: Actor): actor is CustomerActor {
  return actor.kind === 'customer_user';
}

export function actorRole(actor: Actor): EmployeeRole | CustomerUserRole {
  return actor.role;
}

export function actorId(actor: Actor): EmployeeId | CustomerUserId {
  return actor.kind === 'employee' ? actor.employeeId : actor.customerUserId;
}
