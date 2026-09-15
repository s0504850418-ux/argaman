import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The mobile dependency gate answers from the lockfile, not from the network.
 *
 * `expo install --check` normally asks api.expo.dev what each Expo package's
 * version should be, and that answer moves whenever Expo publishes a patch: on
 * 2026-09-15 the same tree passed at 19:04 and failed at 19:31 with no commit
 * in between. The build now runs the check in offline mode, where the CLI
 * validates against `expo/bundledNativeModules.json` — the map inside the
 * installed `expo` package, which the lockfile pins. These cases state the
 * same contract without spawning the CLI: every Expo and React Native
 * dependency of the app is exactly what the installed SDK bundles.
 */

const MOBILE_APP = new URL('../../apps/mobile-app/', import.meta.url);
const requireFromMobileApp = createRequire(new URL('package.json', MOBILE_APP));

function readJson<T>(url: URL): T {
  return JSON.parse(readFileSync(fileURLToPath(url), 'utf8')) as T;
}

interface PackageJson {
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const pkg = readJson<PackageJson>(new URL('package.json', MOBILE_APP));
const bundled = requireFromMobileApp('expo/bundledNativeModules.json') as Record<string, string>;
const installedExpo = requireFromMobileApp('expo/package.json') as { version: string };

describe('the mobile dependencies and the installed SDK', () => {
  it('install an SDK 57 expo, and package.json asks for that one', () => {
    expect(installedExpo.version).toMatch(/^57\./);
    expect(pkg.dependencies['expo']).toMatch(/^~57\.0\.\d+$/);
  });

  it('are exactly the versions the installed expo bundles, for every package it names', () => {
    const declared = { ...pkg.dependencies, ...(pkg.devDependencies ?? {}) };
    const checked = Object.entries(declared).filter(([name]) => name in bundled);
    // Enough to be meaningful: the Expo modules, React and React Native.
    expect(checked.length).toBeGreaterThanOrEqual(12);
    const mismatched = checked
      .filter(([name, range]) => range !== bundled[name])
      .map(([name, range]) => `${name}: package.json ${range}, expo bundles ${bundled[name]!}`);
    expect(mismatched).toEqual([]);
  });

  it('include the native modules the offline cache and the camera flow depend on', () => {
    for (const name of ['expo-sqlite', 'expo-secure-store', 'expo-crypto', 'expo-camera']) {
      expect(pkg.dependencies[name], name).toBe(bundled[name]);
    }
  });
});

describe('the build gate', () => {
  const gate = readFileSync(
    fileURLToPath(new URL('scripts/check-dependencies.mjs', MOBILE_APP)),
    'utf8',
  );

  it('runs the dependency check through the offline script, before the export', () => {
    const build = pkg.scripts['build']!;
    expect(build).toContain('node scripts/check-dependencies.mjs');
    expect(build).not.toMatch(/&&\s*expo install --check/);
    expect(build.indexOf('check-dependencies')).toBeLessThan(build.indexOf('expo export'));
    expect(pkg.scripts['check:deps']).toBe('node scripts/check-dependencies.mjs');
  });

  it('forces the CLI offline so the verdict comes from the installed SDK, and keeps its exit code', () => {
    expect(gate).toMatch(/EXPO_OFFLINE: '1'/);
    expect(gate).toMatch(/'install', '--check'/);
    expect(gate).toMatch(/process\.exit\(result\.status \?\? 1\)/);
  });
});
