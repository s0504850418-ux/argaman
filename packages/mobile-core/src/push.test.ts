import { describe, expect, it } from 'vitest';

import {
  PUSH_CHANNELS,
  PUSH_PERMISSION_EXPLANATION,
  devicePlatform,
  planPushRegistration,
  projectIdFrom,
  pushPermissionStep,
  registrationBody,
} from './push.ts';

/**
 * Registration is skipped, never failed, whenever the phone cannot be
 * registered — and the reason is named, because "no push" on a handset is
 * otherwise indistinguishable from a server that never sent one.
 */

describe('planPushRegistration', () => {
  it('registers a phone with a project id and a granted permission', () => {
    expect(
      planPushRegistration({ projectId: 'proj', os: 'android', permission: 'granted' }),
    ).toEqual({ kind: 'register', projectId: 'proj', platform: 'android' });
  });

  it('skips a build with no EAS project before asking for permission', () => {
    expect(
      planPushRegistration({ projectId: undefined, os: 'ios', permission: 'undetermined' }),
    ).toEqual({ kind: 'skip', reason: 'no_project_id' });
    expect(planPushRegistration({ projectId: '', os: 'ios', permission: 'granted' })).toEqual({
      kind: 'skip',
      reason: 'no_project_id',
    });
  });

  it('skips a refused permission', () => {
    expect(planPushRegistration({ projectId: 'proj', os: 'ios', permission: 'denied' })).toEqual({
      kind: 'skip',
      reason: 'permission_denied',
    });
  });

  it('skips a platform the registry does not take from the app', () => {
    expect(planPushRegistration({ projectId: 'proj', os: 'web', permission: 'granted' })).toEqual({
      kind: 'skip',
      reason: 'unsupported_platform',
    });
  });
});

describe('devicePlatform', () => {
  it('maps the two phone platforms and nothing else', () => {
    expect(devicePlatform('ios')).toBe('ios');
    expect(devicePlatform('android')).toBe('android');
    expect(devicePlatform('windows')).toBeNull();
  });
});

describe('registrationBody', () => {
  it('settles missing metadata to null so the body is always the same shape', () => {
    expect(
      registrationBody({ token: 't', platform: 'ios', deviceName: undefined, appVersion: '' }),
    ).toEqual({ token: 't', platform: 'ios', device_name: null, app_version: null });
    expect(
      registrationBody({ token: 't', platform: 'android', deviceName: 'Pixel', appVersion: '0.1' }),
    ).toEqual({ token: 't', platform: 'android', device_name: 'Pixel', app_version: '0.1' });
  });
});

describe('projectIdFrom', () => {
  it('reads extra.eas.projectId and refuses anything else', () => {
    expect(projectIdFrom({ eas: { projectId: 'abc' } })).toBe('abc');
    expect(projectIdFrom({ eas: { projectId: '' } })).toBeUndefined();
    expect(projectIdFrom({ eas: {} })).toBeUndefined();
    expect(projectIdFrom(undefined)).toBeUndefined();
    expect(projectIdFrom({ eas: { projectId: 42 } })).toBeUndefined();
  });
});

/**
 * Owner instruction, round 2a item 1 (2026-09-29): two channels, an
 * emergency one that is loud and an everyday one that is ordinary, and the
 * phone's silent mode respected by both — nothing here may bypass it.
 */
describe('PUSH_CHANNELS', () => {
  it('has the emergency channel at high importance, with vibration', () => {
    const sos = PUSH_CHANNELS.find((channel) => channel.id === 'sos');
    expect(sos).toMatchObject({ name: 'קריאות חירום', importance: 'high' });
    expect(sos?.vibrationPattern?.some((milliseconds) => milliseconds > 0)).toBe(true);
  });

  it('has the updates channel at default importance', () => {
    expect(PUSH_CHANNELS.find((channel) => channel.id === 'updates')).toMatchObject({
      name: 'עדכונים',
      importance: 'default',
    });
  });

  it('declares no way around Do Not Disturb', () => {
    for (const channel of PUSH_CHANNELS) {
      expect(Object.keys(channel)).not.toContain('bypassDnd');
    }
  });
});

describe('pushPermissionStep', () => {
  const never = { granted: false, status: 'undetermined', canAskAgain: true };

  it('registers a phone that already allows notifications, without asking', () => {
    expect(
      pushPermissionStep({
        granted: true,
        status: 'granted',
        canAskAgain: true,
        declinedThisSession: false,
      }),
    ).toEqual({ kind: 'ready' });
  });

  it('explains before the first question, and never puts the question bare', () => {
    expect(pushPermissionStep({ ...never, declinedThisSession: false })).toEqual({
      kind: 'explain',
    });
  });

  it('does not ask again in the same run after "not now"', () => {
    expect(pushPermissionStep({ ...never, declinedThisSession: true })).toEqual({
      kind: 'skip',
      reason: 'not_now',
    });
  });

  it('leaves a refusal at the phone to the phone, rather than asking on every start', () => {
    expect(
      pushPermissionStep({
        granted: false,
        status: 'denied',
        canAskAgain: true,
        declinedThisSession: false,
      }),
    ).toEqual({ kind: 'skip', reason: 'permission_denied' });
    expect(
      pushPermissionStep({
        granted: false,
        status: 'undetermined',
        canAskAgain: false,
        declinedThisSession: false,
      }),
    ).toEqual({ kind: 'skip', reason: 'permission_denied' });
  });

  it('explains in Hebrew that silent mode is kept, with a way to say not now', () => {
    expect(PUSH_PERMISSION_EXPLANATION.message).toContain('נא לא להפריע');
    expect(PUSH_PERMISSION_EXPLANATION.confirmLabel).toBe('אישור');
    expect(PUSH_PERMISSION_EXPLANATION.cancelLabel).toBe('לא עכשיו');
  });
});
