import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';

import { registerDeviceToken, revokeDeviceToken } from '@argaman/api-client';
import type { ApiClient } from '@argaman/api-client';
import {
  mfaStepOf,
  planPushRegistration,
  projectIdFrom,
  registrationBody,
  useSession,
} from '@argaman/mobile-core';
import type { PushPermission } from '@argaman/mobile-core';

/**
 * Push registration, client side.
 *
 * After the server has confirmed who is signed in, the phone asks for
 * notification permission, obtains its Expo push token and registers it in
 * the server-owned registry (DECISIONS.md section 7). On a this-device
 * sign-out the same token is revoked first, so a phone that is handed back
 * stops receiving anything.
 *
 * Everything here is non-fatal. A refused permission, a missing EAS project id
 * or a failed request is logged — never with the token, which is a credential
 * for reaching this person — and never blocks sign-in or sign-out. No provider
 * secret is involved: the Expo push token is the only thing the device holds.
 *
 * The decisions are pure and live in `@argaman/mobile-core` (`push.ts`), where
 * they are tested without a device; this file is the effects.
 */

/** The token this device registered in this process, for revocation on sign-out. */
let registeredToken: string | null = null;

/** Reported once per process, so a build without a project id does not fill the log. */
let missingProjectIdReported = false;

function log(event: string, detail: Record<string, unknown> = {}): void {
  console.warn('[push]', JSON.stringify({ event, ...detail }));
}

async function askPermission(): Promise<PushPermission> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return 'granted';
  if (!current.canAskAgain) return 'denied';
  const asked = await Notifications.requestPermissionsAsync();
  return asked.granted ? 'granted' : 'denied';
}

/**
 * Registers this device for the signed-in person. Returns nothing: the
 * outcome is logged, and no caller's flow depends on it.
 */
export async function registerForPush(api: ApiClient): Promise<void> {
  try {
    const projectId = projectIdFrom(Constants.expoConfig?.extra);
    if (projectId === undefined) {
      if (!missingProjectIdReported) {
        missingProjectIdReported = true;
        log('skipped', { reason: 'no_project_id' });
      }
      return;
    }

    const plan = planPushRegistration({
      projectId,
      os: Platform.OS,
      permission: await askPermission(),
    });
    if (plan.kind === 'skip') {
      log('skipped', { reason: plan.reason });
      return;
    }

    const { data: token } = await Notifications.getExpoPushTokenAsync({
      projectId: plan.projectId,
    });

    await registerDeviceToken(
      api,
      registrationBody({
        token,
        platform: plan.platform,
        deviceName: Constants.deviceName,
        appVersion: Constants.expoConfig?.version,
      }),
    );
    registeredToken = token;
    log('registered', { platform: plan.platform });
  } catch (thrown: unknown) {
    log('failed', { message: thrown instanceof Error ? thrown.message : 'unknown' });
  }
}

/** Revokes the token registered in this process, if any. Safe to call when there is none. */
export async function revokePush(api: ApiClient): Promise<void> {
  const token = registeredToken;
  if (token === null) return;
  try {
    await revokeDeviceToken(api, { token });
    registeredToken = null;
    log('revoked');
  } catch (thrown: unknown) {
    log('revoke_failed', { message: thrown instanceof Error ? thrown.message : 'unknown' });
  }
}

/**
 * Registers once per server-confirmed identity.
 *
 * Waits for the server's answer rather than the cached record, because a
 * registration made against a stale identity would be filed under the wrong
 * person if the account had changed hands.
 */
export function usePushRegistration(): void {
  const { api, status, authUserId, identitySource, actor } = useSession();
  // A session still held at the second factor would be refused (Doc 2 §19.2).
  const mfaStep = mfaStepOf(actor);
  const registeredFor = useRef<string | null>(null);

  useEffect(() => {
    if (status === 'signed_out') {
      // The next sign-in registers again, whoever it is for.
      registeredFor.current = null;
      return;
    }
    if (status !== 'signed_in' || identitySource !== 'server' || authUserId === null) return;
    if (mfaStep !== 'none') return;
    if (registeredFor.current === authUserId) return;
    registeredFor.current = authUserId;
    void registerForPush(api);
  }, [api, status, authUserId, identitySource, mfaStep]);
}
