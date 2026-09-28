import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';

import { registerDeviceToken, revokeDeviceToken } from '@argaman/api-client';
import type { ApiClient } from '@argaman/api-client';
import {
  PUSH_CHANNELS,
  devicePlatform,
  mfaStepOf,
  planPushRegistration,
  projectIdFrom,
  pushPermissionStep,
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
 *
 * Round 2a item 1 (owner instruction, 2026-09-29) added three things: the two
 * Android channels a push names (`sos` and `updates`), created before
 * anything is asked; a notification that arrives while the app is open is
 * shown and heard, not swallowed; and the phone's permission prompt is never
 * the first thing a person sees — an explanation in Hebrew comes first, and
 * "not now" is respected until the app next starts.
 */

/*
 * A notification that arrives while the app is in front is presented like one
 * that arrives while it is closed: in the list, as a banner, with its
 * channel's sound. Without a handler expo-notifications drops it silently,
 * and a technician looking at the app would miss the emergency the phone in
 * their pocket would have announced. Posted through the channel, so silent
 * mode and "do not disturb" still decide whether it is heard.
 */
Notifications.setNotificationHandler({
  handleNotification: () =>
    Promise.resolve({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
});

/** The token this device registered in this process, for revocation on sign-out. */
let registeredToken: string | null = null;

/** Reported once per process, so a build without a project id does not fill the log. */
let missingProjectIdReported = false;

/** "Not now" was answered in this process: not asked again until the app starts afresh. */
let declinedThisSession = false;

/** The channels, created once per process (and tried again after a failure). */
let channelsReady: Promise<void> | null = null;

function log(event: string, detail: Record<string, unknown> = {}): void {
  console.warn('[push]', JSON.stringify({ event, ...detail }));
}

/**
 * Creates the `sos` and `updates` channels on Android; nothing elsewhere.
 *
 * Safe to repeat on the phone: creating a channel that exists changes only its
 * name and description, never the importance, sound or vibration the person
 * may have adjusted since.
 */
export function ensurePushChannels(): Promise<void> {
  if (Platform.OS !== 'android') return Promise.resolve();
  channelsReady ??= Promise.all(
    PUSH_CHANNELS.map((channel) =>
      Notifications.setNotificationChannelAsync(channel.id, {
        name: channel.name,
        description: channel.description,
        importance:
          channel.importance === 'high'
            ? Notifications.AndroidImportance.HIGH
            : Notifications.AndroidImportance.DEFAULT,
        sound: 'default',
        // Never: silent mode and "do not disturb" are the person's decision.
        bypassDnd: false,
        ...(channel.vibrationPattern === null
          ? {}
          : { enableVibrate: true, vibrationPattern: [...channel.vibrationPattern] }),
      }),
    ),
  ).then(
    () => undefined,
    (thrown: unknown) => {
      channelsReady = null;
      log('channels_failed', { message: thrown instanceof Error ? thrown.message : 'unknown' });
    },
  );
  return channelsReady;
}

/** The person's answer to the explanation; `withdrawn` when it closed because they signed out. */
export type ExplanationAnswer = 'allow' | 'not_now' | 'withdrawn';

/**
 * Whether notifications are allowed, asking only as `pushPermissionStep`
 * says: the explanation first, the phone's own prompt only on "אישור".
 */
async function settlePermission(
  explainFirst: () => Promise<ExplanationAnswer>,
): Promise<PushPermission | 'not_now'> {
  const current = await Notifications.getPermissionsAsync();
  const step = pushPermissionStep({
    granted: current.granted,
    status: String(current.status),
    canAskAgain: current.canAskAgain,
    declinedThisSession,
  });
  if (step.kind === 'ready') return 'granted';
  if (step.kind === 'skip') return step.reason === 'not_now' ? 'not_now' : 'denied';

  const answer = await explainFirst();
  if (answer !== 'allow') {
    if (answer === 'not_now') declinedThisSession = true;
    return 'not_now';
  }
  const asked = await Notifications.requestPermissionsAsync();
  return asked.granted ? 'granted' : 'denied';
}

/**
 * Registers this device for the signed-in person. Returns nothing: the
 * outcome is logged, and no caller's flow depends on it.
 *
 * `explainFirst` shows the explanation and resolves with the answer; it is
 * called only when the phone has never been asked.
 */
export async function registerForPush(
  api: ApiClient,
  explainFirst: () => Promise<ExplanationAnswer>,
): Promise<void> {
  try {
    const projectId = projectIdFrom(Constants.expoConfig?.extra);
    if (projectId === undefined) {
      if (!missingProjectIdReported) {
        missingProjectIdReported = true;
        log('skipped', { reason: 'no_project_id' });
      }
      return;
    }
    // Nothing to explain on a platform the registry does not take.
    if (devicePlatform(Platform.OS) === null) {
      log('skipped', { reason: 'unsupported_platform' });
      return;
    }

    // Android 13 wants the channels before the permission and the token.
    await ensurePushChannels();

    const permission = await settlePermission(explainFirst);
    if (permission === 'not_now') {
      log('skipped', { reason: 'not_now' });
      return;
    }

    const plan = planPushRegistration({ projectId, os: Platform.OS, permission });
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

/** The explanation window's state, for the root layout to render as a ConfirmDialog. */
export interface PushExplanation {
  visible: boolean;
  allow: () => void;
  notNow: () => void;
}

/**
 * Registers once per server-confirmed identity.
 *
 * Waits for the server's answer rather than the cached record, because a
 * registration made against a stale identity would be filed under the wrong
 * person if the account had changed hands.
 *
 * Returns the explanation window's state: when the phone has never been
 * asked, the registration waits on the person's answer, and the caller shows
 * the window (`ConfirmDialog`, never the system's Alert).
 */
export function usePushRegistration(): PushExplanation {
  const { api, status, authUserId, identitySource, actor } = useSession();
  // A session still held at the second factor would be refused (Doc 2 §19.2).
  const mfaStep = mfaStepOf(actor);
  const registeredFor = useRef<string | null>(null);
  const [explaining, setExplaining] = useState(false);
  const pendingAnswer = useRef<((answer: ExplanationAnswer) => void) | null>(null);

  const answer = useCallback((given: ExplanationAnswer) => {
    const resolve = pendingAnswer.current;
    pendingAnswer.current = null;
    setExplaining(false);
    resolve?.(given);
  }, []);

  const explainFirst = useCallback(
    () =>
      new Promise<ExplanationAnswer>((resolve) => {
        pendingAnswer.current = resolve;
        setExplaining(true);
      }),
    [],
  );

  // The channels exist from start-up, whoever signs in and whenever.
  useEffect(() => {
    void ensurePushChannels();
  }, []);

  useEffect(() => {
    if (status === 'signed_out') {
      // The next sign-in registers again, whoever it is for; a question
      // still on screen belonged to the person who left.
      registeredFor.current = null;
      answer('withdrawn');
      return;
    }
    if (status !== 'signed_in' || identitySource !== 'server' || authUserId === null) return;
    if (mfaStep !== 'none') return;
    if (registeredFor.current === authUserId) return;
    registeredFor.current = authUserId;
    void registerForPush(api, explainFirst);
  }, [api, status, authUserId, identitySource, mfaStep, answer, explainFirst]);

  return {
    visible: explaining,
    allow: () => answer('allow'),
    notNow: () => answer('not_now'),
  };
}
