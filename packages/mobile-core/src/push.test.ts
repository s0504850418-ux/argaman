import { describe, expect, it } from 'vitest';

import { devicePlatform, planPushRegistration, projectIdFrom, registrationBody } from './push.ts';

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
