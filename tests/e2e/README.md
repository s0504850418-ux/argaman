# End-to-end suites

Two suites, both complete, neither runnable in the environment this repository
was written in. What each needs is stated exactly, so running them is a matter
of a machine with a network rather than of writing anything further.

They are also the only tests in this repository that run against a deployed
environment rather than an ephemeral database of their own. That environment is
**Staging, always**. Both suites write real rows — tickets, assignments,
approvals, payments — and the mobile flows take real photographs on a real
device. Neither has a Production configuration and neither may be given one.

## Why this directory is outside the TypeScript project

`tests/tsconfig.json` excludes `tests/e2e`, and `eslint.config.js` ignores it.
That is deliberate rather than an oversight: `@playwright/test` is not a
dependency of this repository. Installing it downloads browser binaries, which
could not be fetched here, and a dependency that cannot be installed breaks
`pnpm install` for everybody — including CI, which would then not run the
suites that *can* run.

So the suite is written against Playwright's API and installed on the machine
that runs it. The cost is that these files are not typechecked by
`pnpm run verify`; the benefit is that everything else still is.

## Web application (Playwright)

Two specs: the office's vertical slice, and the customer portal — a customer
account lands under `/portal` and opens a ticket. Both run against the one
deployed web application.

Prerequisite: a machine that can reach npm and download Chromium.

```bash
pnpm add -D -w @playwright/test
npx playwright install --with-deps chromium
```

Then, with Staging deployed and its accounts set:

```bash
export E2E_BASE_URL=https://staging.argaman.example
export E2E_OFFICE_EMAIL=... E2E_OFFICE_PASSWORD=...
export E2E_OWNER_EMAIL=... E2E_OWNER_PASSWORD=...
export E2E_TECHNICIAN_EMAIL=... E2E_TECHNICIAN_PASSWORD=...
export E2E_CUSTOMER_EMAIL=... E2E_CUSTOMER_PASSWORD=...

npx playwright test --config tests/e2e/playwright.config.ts
```

There are no default credentials and there is no fallback base URL. A missing
variable fails the run and names itself.

## Mobile (Maestro)

Prerequisites, in order:

1. Maestro on the machine: `curl -Ls https://get.maestro.mobile.dev | bash`.
2. A build of the mobile app installed on the target, and always the custom
   development build. `eas build --profile staging --platform android`
   produces the Android one; `eas build --profile staging --platform ios` the
   iOS one. See `docs/RELEASE.md` for the profiles.
3. A device or emulator attached, with the app installed:
   - Android: a device over `adb`, or an emulator image.
   - iOS: a simulator, or a registered device for an internal TestFlight build.
4. The Staging accounts in the environment.

```bash
export MAESTRO_TECHNICIAN_EMAIL=... MAESTRO_TECHNICIAN_PASSWORD=...
export MAESTRO_ACCOUNT_OWNER_EMAIL=... MAESTRO_ACCOUNT_OWNER_PASSWORD=...

maestro test tests/e2e/mobile/technician-day.yaml
maestro test tests/e2e/mobile/customer-approval.yaml
maestro test tests/e2e/mobile/technician-offline.yaml   # Android device only
```

`technician-offline.yaml` uses `setAirplaneMode`, which Maestro supports on
Android. On a simulator, airplane mode is a setting rather than a radio, and the
scenario it is testing — a technician in a basement — is not reproduced by it.
Run that flow on a handset.

## What these suites do and do not cover

They cover the core vertical slices, per
`PRE_IMPLEMENTATION_CHECKLIST.md` section 9, and nothing wider. Whether an
action is *permitted* is proven in the permission and integration suites,
against real RLS and a real database, far more cheaply and in far more
combinations than a browser could. What only these can prove is that the pages
render, that a form reaches the API, that a refusal arrives as a sentence rather
than as a blank screen, and — on mobile — that the encrypted local database and
its queue survive a force-quit and a dead radio.
