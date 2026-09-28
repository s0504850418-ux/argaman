import type { AuthAssuranceLevel, MfaStep } from '@argaman/shared-types';

import type { ApiClient, RequestOptions } from './client.ts';

/**
 * The second factor's endpoints (Doc 2 §19.2).
 *
 * Enrolling a TOTP factor and answering its challenge are Supabase Auth calls
 * the apps make with their own session; these are what the API adds around
 * them — the status, the one-time recovery codes, and removing a factor.
 */

/** What `GET /me` says about the second factor. Optional for an older server. */
export interface MeMfa {
  /** The role is held to a second factor (management). */
  applies: boolean;
  /** What must happen before anything else: nothing, answer the code, or enrol. */
  step: MfaStep;
}

export interface MyMfaStatus {
  applies: boolean;
  /** This deployment requires the role to have a factor. */
  required: boolean;
  enrolled: boolean;
  assurance: AuthAssuranceLevel;
  step: MfaStep;
  factors: { id: string; created_at: string }[];
  recovery_codes: { remaining: number; generated_at: string | null };
}

export async function getMyMfa(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<MyMfaStatus> {
  return (await client.get<MyMfaStatus>('/me/mfa', options)).data;
}

/** Ten new one-time codes; any earlier set stops working. Shown once — nothing returns them again. */
export async function generateRecoveryCodes(
  client: ApiClient,
  options: RequestOptions = {},
): Promise<{ codes: string[]; generated_at: string }> {
  return (
    await client.post<{ codes: string[]; generated_at: string }>(
      '/me/mfa/recovery-codes',
      {},
      options,
    )
  ).data;
}

/** Spends one recovery code: the account's second factor is removed and may be enrolled again. */
export async function redeemRecoveryCode(
  client: ApiClient,
  code: string,
  options: RequestOptions = {},
): Promise<{ recovered: boolean; factors_removed: number; step: MfaStep }> {
  return (
    await client.post<{ recovered: boolean; factors_removed: number; step: MfaStep }>(
      '/me/mfa/recovery',
      { code },
      options,
    )
  ).data;
}

export async function removeMyMfaFactor(
  client: ApiClient,
  factorId: string,
  options: RequestOptions = {},
): Promise<{ removed: boolean; enrolled: boolean; step: MfaStep }> {
  return (
    await client.delete<{ removed: boolean; enrolled: boolean; step: MfaStep }>(
      `/me/mfa/factors/${factorId}`,
      options,
    )
  ).data;
}

/** Management removing somebody's second factor, for a person locked out with no codes left. */
export async function resetEmployeeMfa(
  client: ApiClient,
  employeeId: string,
  options: RequestOptions = {},
): Promise<{ factors_removed: number }> {
  return (
    await client.post<{ factors_removed: number }>(
      `/employees/${employeeId}/mfa/reset`,
      {},
      options,
    )
  ).data;
}
