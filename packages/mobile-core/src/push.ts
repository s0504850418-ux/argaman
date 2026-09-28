import type { DevicePlatform } from '@argaman/shared-types';

/**
 * The decisions behind push registration, with no device in them.
 *
 * The app asks the OS for permission and Expo for a token; what to do with the
 * answers is decided here, so it can be tested without either. Nothing in this
 * file touches a network or a native module.
 */

export type PushPermission = 'granted' | 'denied' | 'undetermined';

export type PushPlan =
  | { kind: 'register'; projectId: string; platform: DevicePlatform }
  | { kind: 'skip'; reason: 'no_project_id' | 'permission_denied' | 'unsupported_platform' };

/** Which registry platform this OS is. The web is a browser's business, not the app's. */
export function devicePlatform(os: string): DevicePlatform | null {
  if (os === 'ios' || os === 'android') return os;
  return null;
}

/**
 * Whether to register, and why not when not.
 *
 * The project id is checked before the permission on purpose: a build with no
 * EAS project cannot obtain a token whatever the person answers, so asking
 * them would spend the one permission prompt the OS allows on nothing.
 */
export function planPushRegistration(input: {
  projectId: string | undefined;
  os: string;
  permission: PushPermission;
}): PushPlan {
  const platform = devicePlatform(input.os);
  if (platform === null) return { kind: 'skip', reason: 'unsupported_platform' };
  if (input.projectId === undefined || input.projectId === '') {
    return { kind: 'skip', reason: 'no_project_id' };
  }
  if (input.permission !== 'granted') return { kind: 'skip', reason: 'permission_denied' };
  return { kind: 'register', projectId: input.projectId, platform };
}

export interface DeviceRegistrationBody {
  token: string;
  platform: DevicePlatform;
  device_name: string | null;
  app_version: string | null;
}

/** The registration body, with the optional metadata settled to null rather than left out. */
export function registrationBody(input: {
  token: string;
  platform: DevicePlatform;
  deviceName: string | null | undefined;
  appVersion: string | null | undefined;
}): DeviceRegistrationBody {
  return {
    token: input.token,
    platform: input.platform,
    device_name: input.deviceName == null || input.deviceName === '' ? null : input.deviceName,
    app_version: input.appVersion == null || input.appVersion === '' ? null : input.appVersion,
  };
}

/**
 * The Android notification channels (owner instruction, round 2a item 1,
 * 2026-09-29).
 *
 * The server names one of these on every push (server-core `pushRoutingFor`:
 * an emergency, its escalation and its reminders on `sos`, everything else on
 * `updates`), and the channel decides how the phone announces it. The app
 * creates both at start-up, before it asks for the permission or a token —
 * Android 13 wants a channel first. `tests/unit/push-channels.test.ts` holds
 * this list to the server's.
 *
 * Neither bypasses Do Not Disturb: silent mode and "do not disturb" are the
 * person's decision, and an emergency is heard only when the phone is allowed
 * to ring. Android fixes a channel's importance, sound and vibration when it
 * is first created — after that they are the person's to change in the
 * phone's settings — so a change here reaches existing phones only under a
 * new channel id.
 */
export type PushChannelId = 'sos' | 'updates';

export interface PushChannelDefinition {
  id: PushChannelId;
  /** What the phone's notification settings call it. */
  name: string;
  description: string;
  /** `high` makes a heads-up alert with sound; `default` sounds without popping up. */
  importance: 'high' | 'default';
  /** Milliseconds, alternating wait and vibrate. Null leaves vibration to the phone. */
  vibrationPattern: readonly number[] | null;
}

export const PUSH_CHANNELS: readonly PushChannelDefinition[] = [
  {
    id: 'sos',
    name: 'קריאות חירום',
    description: 'קריאת חירום חדשה, הסלמה ותזכורות. עם צליל ורטט.',
    importance: 'high',
    vibrationPattern: [0, 500, 250, 500],
  },
  {
    id: 'updates',
    name: 'עדכונים',
    description: 'קריאות שירות, ביקורים, אישורים ועדכונים שוטפים.',
    importance: 'default',
    vibrationPattern: null,
  },
];

/**
 * The window shown before the phone's own permission prompt, which Android 13
 * and iOS each allow to be shown only so many times. Asked without an
 * explanation, a person refuses a prompt they did not expect; once refused,
 * only the phone's settings can undo it.
 */
export const PUSH_PERMISSION_EXPLANATION = {
  title: 'התראות מארגמן',
  message:
    'כדי שקריאות חירום ועדכונים יגיעו אליכם מיד ועם צליל, נבקש את אישורכם לשלוח התראות. מצב שקט ו"נא לא להפריע" בטלפון תמיד נשמרים.',
  confirmLabel: 'אישור',
  cancelLabel: 'לא עכשיו',
} as const;

export type PushPermissionStep =
  /** Already allowed: register. */
  | { kind: 'ready' }
  /** Never asked: explain first, and ask the phone only if the person agrees. */
  | { kind: 'explain' }
  | { kind: 'skip'; reason: 'permission_denied' | 'not_now' };

/**
 * What to do with the phone's answer to "may this app notify?".
 *
 * Only a question never put is asked, and only after the explanation: a
 * person who refused at the phone's prompt has answered, and asking again on
 * every start would be nagging (the phone's settings are where they change
 * their mind). "Not now" in the explanation holds until the app next starts.
 */
export function pushPermissionStep(input: {
  /** What the OS reports: granted, or a status of granted, denied or undetermined. */
  granted: boolean;
  status: string;
  canAskAgain: boolean;
  declinedThisSession: boolean;
}): PushPermissionStep {
  if (input.granted) return { kind: 'ready' };
  if (input.status !== 'undetermined' || !input.canAskAgain) {
    return { kind: 'skip', reason: 'permission_denied' };
  }
  if (input.declinedThisSession) return { kind: 'skip', reason: 'not_now' };
  return { kind: 'explain' };
}

/** The EAS project id, as `expo-constants` exposes it, or undefined when the build has none. */
export function projectIdFrom(extra: unknown): string | undefined {
  if (typeof extra !== 'object' || extra === null) return undefined;
  const eas = (extra as { eas?: unknown }).eas;
  if (typeof eas !== 'object' || eas === null) return undefined;
  const projectId = (eas as { projectId?: unknown }).projectId;
  return typeof projectId === 'string' && projectId !== '' ? projectId : undefined;
}
