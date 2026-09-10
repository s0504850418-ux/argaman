import { API_ERROR_CODES } from '@argaman/shared-types';

import { ApiError } from './errors.ts';

/**
 * The boundary between this system and the identity provider.
 *
 * Everything about creating a person and letting them back in happens on the
 * other side of this interface, and the shape of the interface is the security
 * argument:
 *
 *   * **No password crosses it.** There is no `password` parameter here, in
 *     any direction. An invitation and a reset are both a link the provider
 *     sends to the address on the record, and the person chooses their own
 *     secret at the far end. This codebase never holds one, so it can never
 *     leak one.
 *   * **No credential lives behind it in this package.** `@argaman/server-core`
 *     runs under Deno in production and under Node in the integration suite,
 *     and neither should carry the other's SDK — the same reason the database
 *     and the object store are ports. The service role key belongs to the Edge
 *     Functions runtime and reaches the adapter there, never this file.
 *   * **A deployment without one says so.** A missing adapter answers
 *     `NOT_CONFIGURED` rather than pretending an invitation was sent, so a
 *     misconfigured environment is a visible refusal instead of a person who
 *     never receives their e-mail and nobody notices.
 *
 * The whole boundary is therefore testable without a credential: the suite
 * supplies a recording adapter and asserts what this system asked for, which
 * is the half that is this system's behaviour. Whether Supabase then delivers
 * the e-mail is Supabase's behaviour, and is verified on Staging.
 */

export interface IdentityInvitationInput {
  email: string;
  /**
   * Non-secret context stored on the auth user, so an operator looking at the
   * provider's dashboard can tell who a stranger's identity belongs to.
   * Never a role, because the role that matters is the one in this database.
   */
  fullName: string;
  /** Where the invitation link should land. Absent uses the provider default. */
  redirectTo?: string;
}

export interface IdentityInvitation {
  /** The provider's user id, which becomes `auth_user_id` on the record. */
  authUserId: string;
  /** False when the identity already existed and was reused rather than created. */
  created: boolean;
}

export interface IdentityPort {
  /**
   * Creates the identity and sends the invitation.
   *
   * Reuses an existing identity for the same address rather than failing:
   * somebody who is already a customer user and is later hired should not need
   * a second e-mail address, and the database's own trigger is what stops one
   * identity holding both kinds of record.
   */
  inviteUser: (input: IdentityInvitationInput) => Promise<IdentityInvitation>;
  /** Sends a reset link to an address the caller did not choose. */
  sendPasswordReset: (input: { email: string; redirectTo?: string }) => Promise<void>;
  /**
   * Locks or unlocks the identity at the provider.
   *
   * Best-effort defence in depth rather than the primary control: a disabled
   * account is already refused by `resolveActor` on its very next request and
   * by every RLS policy, because the auth helper functions resolve a disabled
   * row to NULL. This closes the remaining gap — the token itself stays valid
   * to the provider until it expires — and its failure is reported rather than
   * being allowed to fail the operation that triggered it.
   */
  setUserDisabled: (input: { authUserId: string; disabled: boolean }) => Promise<void>;
}

/**
 * Requires the port, or refuses in a way somebody can act on.
 *
 * `NOT_CONFIGURED` and 503 rather than a 500: nothing is broken, the
 * environment simply has no identity adapter, and the operator reading it
 * needs to know which of those two it is.
 */
export function requireIdentity(identity: IdentityPort | null): IdentityPort {
  if (identity === null) {
    throw new ApiError(
      API_ERROR_CODES.NOT_CONFIGURED,
      'שירות הזהויות אינו מוגדר בסביבה זו. פנו למנהל המערכת.',
      { cause: 'no IdentityPort configured for this deployment' },
    );
  }
  return identity;
}
