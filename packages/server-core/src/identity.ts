import { API_ERROR_CODES } from '@argaman/shared-types';

import { ApiError } from './errors.ts';
import { redact } from './http.ts';

/**
 * The boundary between this system and the identity provider.
 *
 * Everything about creating a person and letting them back in happens on the
 * other side of this interface, and the shape of the interface is the security
 * argument:
 *
 *   * **One password crosses it, in one direction, and it is never kept**
 *     (DECISIONS.md §8 as amended, 2026-09-29). An invitation and a reset are
 *     still a link the provider sends to the address on the record, and the
 *     person chooses their own secret at the far end. The one exception is
 *     management's initial-password mode: the server generates the password,
 *     hands it to the provider through `createUserWithPassword` or
 *     `setUserPassword`, answers it once, and stores or logs it nowhere — the
 *     account is marked `must_change_password` until the person replaces it.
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
  /**
   * Creates the identity already holding a server-generated initial password,
   * with the address confirmed so no e-mail is ever sent (DECISIONS.md §8:
   * the address is an identifier, not a mailbox). Called only when the
   * address holds no identity yet; an existing address is answered from the
   * database, never re-created.
   */
  createUserWithPassword: (input: {
    email: string;
    fullName: string;
    password: string;
  }) => Promise<{ authUserId: string }>;
  /**
   * Replaces the account's password with a server-generated initial one
   * (DECISIONS.md §8, management reset). The old password stops working at
   * the provider; this system keeps neither.
   */
  setUserPassword: (input: { authUserId: string; password: string }) => Promise<void>;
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
  /**
   * Removes one second factor (Doc 2 §19.2) at the provider — Supabase Auth
   * Admin `mfa.deleteFactor`. How a recovery code, a person removing their
   * own factor, and one owner resetting another's all end: the factor is gone
   * at the source, and the account can enrol a new one. Never reads or moves
   * the factor's secret.
   */
  deleteMfaFactor: (input: { authUserId: string; factorId: string }) => Promise<void>;
}

/**
 * Locks or unlocks an identity at the provider, and never fails the caller.
 *
 * Called after the status change has committed, because the database is the
 * primary control: `resolveActor` refuses a disabled account on its next
 * request and every RLS helper resolves it to NULL, whether or not the
 * provider ever hears about it. This closes the remaining gap — the token
 * itself stays valid to the provider until it expires — and it is exactly the
 * kind of side effect whose failure is worth knowing and not worth undoing a
 * disablement over. So a failure is logged with the request id, and the
 * operation that triggered it stands.
 *
 * A deployment with no adapter simply has no provider half, which is the same
 * state as before this existed and needs no message.
 */
export async function lockIdentityBestEffort(input: {
  identity: IdentityPort | null;
  log: (entry: Record<string, unknown>) => void;
  requestId: string;
  authUserId: string;
  disabled: boolean;
  entityType: string;
  entityId: string;
}): Promise<void> {
  if (input.identity === null) return;

  try {
    await input.identity.setUserDisabled({
      authUserId: input.authUserId,
      disabled: input.disabled,
    });
  } catch (error) {
    input.log({
      level: 'warn',
      request_id: input.requestId,
      at: 'identity.set_user_disabled',
      entity_type: input.entityType,
      entity_id: input.entityId,
      disabled: input.disabled,
      // The account is already refused by the database. This is the provider
      // half failing, which an operator should see and can repeat by hand.
      cause: redact({ message: error instanceof Error ? error.message : String(error) }),
    });
  }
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
