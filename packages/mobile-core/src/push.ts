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

/** The EAS project id, as `expo-constants` exposes it, or undefined when the build has none. */
export function projectIdFrom(extra: unknown): string | undefined {
  if (typeof extra !== 'object' || extra === null) return undefined;
  const eas = (extra as { eas?: unknown }).eas;
  if (typeof eas !== 'object' || eas === null) return undefined;
  const projectId = (eas as { projectId?: unknown }).projectId;
  return typeof projectId === 'string' && projectId !== '' ? projectId : undefined;
}
