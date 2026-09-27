import type { EmployeeRole } from './enums.ts';

/**
 * The second factor (Doc 2 §19.2): "מדיניות MFA — לפחות עבור הנהלה ו-Super-admin
 * … אינה יכולה להידחות".
 *
 * Management is `owner_admin`. There is no separate super-admin role: the
 * "super-admin" of Doc 2 §19.18 was a flag on `owner_admin`
 * (`tenant_boundary_override_enabled`), removed from use by DECISIONS.md §35,
 * so covering the role covers it.
 *
 * The factor itself is Supabase Auth's TOTP: enrolment, the challenge and the
 * verification all happen between the person's session and Supabase, and the
 * access token then carries `aal: "aal2"`. What this system adds is the
 * enforcement (the API refuses a management request that has not reached the
 * second level) and the way back in when the phone is lost (one-time recovery
 * codes, which Supabase does not offer in a stable form).
 */

/** The roles the system offers a second factor to, and holds to it once enrolled. */
export const MFA_ROLES = ['owner_admin'] as const satisfies readonly EmployeeRole[];
export type MfaRole = (typeof MFA_ROLES)[number];

export function isMfaRole(role: string): role is MfaRole {
  return (MFA_ROLES as readonly string[]).includes(role);
}

/** Supabase Auth's authenticator assurance levels, as the access token carries them. */
export const AUTH_ASSURANCE_LEVELS = ['aal1', 'aal2'] as const;
export type AuthAssuranceLevel = (typeof AUTH_ASSURANCE_LEVELS)[number];

/**
 * What the signed-in person must do before anything else.
 *
 *   * `none` — nothing: the second level is reached, or the role has no
 *     second factor and is not required to enrol one.
 *   * `challenge` — the account has a verified factor and this session has not
 *     answered it: type the code from the authenticator app (or a recovery
 *     code).
 *   * `enrol` — the role is required to have a factor and has none yet.
 */
export const MFA_STEPS = ['none', 'challenge', 'enrol'] as const;
export type MfaStep = (typeof MFA_STEPS)[number];

/** How many one-time recovery codes an enrolment hands out. */
export const MFA_RECOVERY_CODE_COUNT = 10;

/**
 * Where a signed-in person stands toward the second factor, as the server
 * resolved it for this request.
 */
export interface MfaState {
  /** The role is offered a second factor and held to it once enrolled. */
  applies: boolean;
  /** This deployment requires the role to have a factor. */
  required: boolean;
  /**
   * Whether the account holds a verified factor; null where the server did not
   * need to look (a role it does not apply to, or a session already at `aal2`).
   */
  enrolled: boolean | null;
  step: MfaStep;
}
