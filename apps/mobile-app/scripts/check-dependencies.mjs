// The dependency gate of the mobile build, made deterministic.
//
// `expo install --check` asks api.expo.dev which version of each Expo package
// the SDK currently expects. That answer changes whenever Expo publishes a
// patch: on 2026-09-15 the same tree passed at 19:04 and failed at 19:31, with
// no commit in between. A gate that turns red without a change is not a gate.
//
// In offline mode the CLI validates against `expo/bundledNativeModules.json`
// instead — the map that ships inside the installed `expo` package, which the
// lockfile pins. The verdict then depends on package.json and the lockfile
// alone: red when they disagree with the SDK they install, never because of a
// publish upstream. The CLI prints "Dependency validation is unreliable in
// offline-mode" to say it is not consulting the network; that is the point.
//
// Taking a newer patch is a decision, made with a network:
//   npx expo install --check     (what upstream expects today)
//   npx expo install --fix       (rewrite package.json to it)
// then `pnpm install`, and this gate follows the new `expo` automatically.

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const expoCli = require.resolve('expo/bin/cli');

const result = spawnSync(process.execPath, [expoCli, 'install', '--check'], {
  stdio: 'inherit',
  env: { ...process.env, EXPO_OFFLINE: '1' },
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
