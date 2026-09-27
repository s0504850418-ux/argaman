# ARGAMAN — Release and Compatibility

Status: implementation-time document. It records how a change reaches people,
and what may and may not change once it has. It adds no business rule.

One fact shapes everything below: **two of the three clients cannot be updated
on demand.** The Admin web replaces its own front end in a single deploy, but a
technician's phone runs whatever version it last downloaded, on a schedule set
by an app store and by whether that technician has opened the store this month.
A backend change that assumes otherwise takes those installs out of service.

---

## 1. The `/api/v1` compatibility policy

`API_CONTRACTS.md` section 7 states the rule and this document states how it is
kept.

### 1.1 What is safe inside `v1`

- Adding an endpoint.
- Adding an **optional** field to a request.
- Adding a field to a response. Clients read the fields they know and ignore
  the rest; every response type in `@argaman/api-client` is a shape, not an
  exhaustive contract.
- Adding an error code. An older client falls through to its generic handler,
  which is a worse message rather than a broken screen.
- Adding an enum value **only where every client renders unknown values
  safely.** `labelFor` falls back to the raw value rather than rendering
  nothing, which is why it exists. A new enum value still reaches an old app as
  an untranslated word, so it is additive-but-visible, not free.
- Loosening validation: accepting something previously refused.

### 1.2 What is not

- Removing or renaming an endpoint, a field, or an error code.
- Changing a field's type, or its meaning while keeping its name. The second is
  worse than the first, because nothing fails — the old client keeps working and
  is quietly wrong.
- Making an optional request field required.
- Tightening validation so that something previously accepted is refused.
- Changing an HTTP status for an existing code.

Any of these requires `/api/v2`, with `v1` kept working until §3's adoption gate
is met.

### 1.3 How it is enforced

`tests/unit/api-compatibility.test.ts` compares the live surface against
`tests/fixtures/api-v1-surface.json`, a committed record of every route and
every error code that has shipped. Adding either adds a line to the fixture in
the same commit and passes. Removing or renaming one fails, and the failure
names this document rather than inviting the fixture to be edited into
agreement.

The fixture is not a snapshot to be regenerated. Regenerating it to make a test
pass is the exact mistake the test exists to catch.

What the test cannot see: a field removed from a response body, or a meaning
changed behind a name. Those are caught by review, and the reviewer's question
is the one at the top of this document — which installed version breaks.

### 1.4 The v2 process, when it is needed

1. Add `/api/v2/...` beside `v1`. Both are served by the same router; the
   version is a path prefix, not a deployment.
2. Ship a client that uses `v2`, and raise the minimum supported version (§3.5)
   in the same release.
3. Wait for adoption. §3.6 says how it is measured and what "enough" means.
4. Only then remove `v1`, in its own release, after the field has moved.

The same two-step pattern governs the database, per
`PRE_IMPLEMENTATION_CHECKLIST.md` section 5: add the new shape, dual-write and
backfill, confirm adoption, and only then remove the old column in a later
migration. A migration that drops a column an installed app still selects is the
same outage as a removed endpoint.

---

## 2. Versioning

| Thing | Scheme | Where it lives |
|---|---|---|
| Repository release | `vMAJOR.MINOR.PATCH`, a git tag | The tag is what the Production workflow deploys |
| API | `v1`, a path prefix | Changes only when §1.2 forces it |
| Mobile user-facing version | matches the repository release | `app.json` → `expo.version` |
| Android build number | monotonic integer, never reused | `expo.android.versionCode` |
| iOS build number | monotonic integer, never reused | `expo.ios.buildNumber` |
| Deployed backend | the commit or tag | `ARGAMAN_RELEASE`, stamped on every error report |

The build numbers only ever increase, including across a rollback. An app store
refuses a build number it has already seen, so a rollback ships a **higher**
number containing older code — which is why §3.7 calls it a roll-forward.

---

## 3. Mobile releases

One role-aware app, `argaman` — `co.il.argaman.app` on both stores
(`DECISIONS.md` §18) — built with EAS per `PRE_IMPLEMENTATION_CHECKLIST.md`
section 6, batched per release rather than per commit (Doc 2 section 19.15).
Every build is the custom development build: the technician's encrypted layer
is part of the one codebase, so Expo Go does not apply.

### 3.1 Channels

| Profile | Points at | Distribution | Who uses it |
|---|---|---|---|
| `development` | whatever `.env.local` says: local Supabase or `argaman-dev` | dev client, internal | Whoever is developing |
| `preview` | `argaman-staging` (`rxupwboaoqxcndmhusiy`) | internal Android APK, TestFlight internal | E2E runs, and the owner's own review |
| `production` | `argaman-production` | App Store, Play Store | Every role |

The Supabase URL and anon key are compiled into the bundle, so **the channel is
the environment**. A staging build cannot be re-pointed at Production, and that
is a safety property rather than a limitation: there is no configuration change
that turns a test build into a live one.

`apps/mobile-app/eas.json` holds the three profiles. What is in the repository
and what is not:

- The `preview` profile carries `EXPO_PUBLIC_ARGAMAN_ENV`,
  `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_API_BASE_URL` for Staging in its
  `env` block. They are public by design (`src/lib/env.ts`).
- **`EXPO_PUBLIC_SUPABASE_ANON_KEY` is not in the repository.** The owner sets
  it as an EAS environment variable on the project (`eas env:create`,
  visibility "plain text", environment `preview`), and the build reads it from
  there. The `production` profile carries no `env` block at all: all four
  variables are EAS environment variables on the `production` environment, set
  once that Supabase project exists. A build with any of them missing fails at
  startup naming the variable, rather than reaching a wrong backend.
- `android.googleServicesFile` in `app.json` points at
  `apps/mobile-app/google-services.json`, which is in the repository: it is the
  public Firebase client configuration, and EAS needs it to build push into the
  Android binary.
- **TODO (owner): run `eas init` in `apps/mobile-app` with the `argaman-il`
  Expo account** (`npx eas-cli login`, then `npx eas-cli init`, then commit the
  `app.json` it changes). It writes `extra.eas.projectId`, which is what
  `getExpoPushTokenAsync` needs. Until then the app logs
  `[push] {"event":"skipped","reason":"no_project_id"}` once per launch and
  registers nothing; nothing else is affected. The id is not invented here.
  The first internal build is then `npx eas-cli build -p android --profile
  preview`; the Expo connector of the assistant cannot do this until its user
  is a member of the `argaman-il` organisation (expo.dev → Organization →
  Members).

### 3.2 Signing

- **Android.** One upload keystore, generated once and held by EAS
  (`eas credentials`). Play App Signing holds the release key. **Losing the
  upload keystore without Play App Signing enabled means the app can never be
  updated again** — a new package name and every install lost. Confirm Play App
  Signing is on before the first upload, and keep a copy of the upload keystore
  in the owner's password manager.
- **iOS.** An Apple Developer account, a distribution certificate and a
  provisioning profile, managed by EAS. The certificate expires
  annually; an expired one is discovered when a build fails, which is a bad
  moment to discover it. Put the expiry in a calendar.

Neither exists yet. No signing material is in this repository and none may be.

### 3.3 The release procedure

1. Merge to `staging`. The pipeline deploys the backend and runs the Admin E2E
   suite.
2. Bump `expo.version` and both build numbers in `apps/mobile-app/app.json`.
3. `eas build --profile preview --platform all`.
4. Install on a device and run the Maestro flows in `tests/e2e/mobile/`. The
   offline flow needs a handset, not a simulator: airplane mode on a simulator
   is a setting, and the scenario is a radio.
5. The owner reviews the build on TestFlight or Play internal testing.
6. Tag the repository. Run the Production workflow, which deploys the backend
   first — **always the backend before the apps**, because a new app version may
   call an endpoint the old backend does not serve, while the reverse is safe by
   §1.
7. `eas build --profile production --platform all`, then `eas submit`.
8. Release to a **staged rollout**: 10% on Play, phased release on the App
   Store. A crash on 10% of installs is recoverable; on 100% it is a support
   queue.
9. Watch Sentry for the new `ARGAMAN_RELEASE` for 48 hours before widening.

### 3.4 Over-the-air updates

EAS Update can push JavaScript without an app-store review. Two rules:

- **Never for a change that touches the offline database schema, the encrypted
  cache, or the sync queue.** An OTA update lands underneath a technician who
  may have unsynced work on the device, and a schema the queue does not
  recognise loses it.
- **Only within a version already reviewed by the store.** OTA is for fixing a
  Hebrew string or a layout, not for shipping a feature past review.

### 3.5 Minimum supported version

The mechanism does not exist yet and is the honest gap in this document.

**What is needed.** The API learns the client's version, and refuses a version
below the floor with a code that means "update the app" rather than a generic
failure. That requires an agreed header — `X-Argaman-Client: mobile/1.4.0`
is the obvious shape — a configured floor, and a screen in the app that
handles the refusal by sending the person to the store.

**Why it is not implemented.** Adding it means adding an error code and a header
to a frozen contract without a business decision about what the floor is or who
sets it. `API_CONTRACTS.md` section 7 and `PRE_IMPLEMENTATION_CHECKLIST.md`
section 5 both refer to "minimum supported app version" as a gate that exists,
but no document defines how it is enforced.

**Until it exists**, backward compatibility is the whole of the protection: an
old app keeps working because `v1` never breaks. That is the current position
and it is a real one, not a placeholder — it just means the field can lag
indefinitely, and a v2 could never be finished.

### 3.6 Measuring adoption

Before removing anything from `v1`:

- App Store Connect and Play Console both report installs per version.
- Sentry reports the release of every event, including from apps that are
  working.
- The pragmatic rule: **fewer than 1% of active installs on the old version, and
  no technician on it.** A customer on an old build is an inconvenience; a
  technician on one cannot work.

### 3.7 Rollback

| Broken thing | How to undo it | How long |
|---|---|---|
| Edge Functions | Re-run the Production workflow against the previous tag | Minutes |
| Admin web | Same, or Vercel's own instant rollback | Minutes |
| Database migration | **Forward-fix by default.** Write a corrective migration. From `20260927300000` on, a migration marked reversible may instead be undone by its down script (§3.8) | Minutes to hours |
| Mobile, JavaScript only | `eas update --branch production --message "revert"` republishes the previous bundle | Under an hour |
| Mobile, native or a bad build | Halt the staged rollout, then build and submit a **higher** build number containing the older code | Hours to days, store review |

The asymmetry is the point: the backend rolls back in minutes and the apps do
not. That is why the backend deploys first, why `v1` never breaks, and why a
mobile release goes out to 10% before it goes to everybody.

### 3.8 Database migrations: forward-fix, and the down scripts

Doc 2 section 19.19 asks for a forward-fix / rollback strategy. It is this.

**Forward-fix stays the default.** A migration that went wrong is corrected by
a new migration. A down-migration may destroy rows that arrived after the
change, and on a database people are writing to that is usually worse than the
fault.

**Every migration from `20260927300000` on has a down script** at
`supabase/rollbacks/<version>_<name>.down.sql` — never under
`supabase/migrations/`, where the CLI would apply it. It opens with a header
the tests read:

```
-- rollback-of: <the migration's file name>
-- policy: reversible | forward-fix-only
-- reason: <required for forward-fix-only>
-- loses-column: <schema.table.column whose values do not come back>
-- loses-rows-where: <boolean column; rows where it is true are removed>
-- refuses-when: <the condition under which it raises and changes nothing>
```

Which migrations are reversible, and which are forward-fix only:

- **Reversible** — additive structure (a table, a column, a function, a
  trigger, a policy, a view, an index): the down script drops it and loses only
  what lived in it, which the header names. A guarded data load that marks its
  rows (the demonstration month) is reversible too: the down script deletes
  exactly the marked rows.
- **Forward-fix only** — the down file exists, says so, gives the reason, and
  only raises that reason if someone runs it: a migration that drops or renames a column or a table, rewrites
  values in place without keeping the old ones, deletes rows, narrows a type,
  adds an enum label (PostgreSQL cannot remove one), changes anything in
  `auth`, `storage` or an extension (Supabase does not let `postgres` own
  them), or writes into an append-only table (`audit_log`, `business_events`,
  `payments`, the status histories) — its down script would have to rewrite
  history.
- **Reversible, but not on every database** — a down script that would have to
  delete history refuses (`refuses-when`) and changes nothing. On that
  database the migration is forward-fix only.
- **Before the cutoff** (everything up to `20260927200200`): forward-fix only
  by policy. No down scripts are written for them retroactively.

A forward-fix-only migration is also a **barrier**: down scripts run newest
first, so nothing older than it can be rolled back while it stands. Since
`20260927410000`, the demonstration flag and month can no longer be rolled back
on a database that has the later migrations; their down scripts remain for a
database that stops before the barrier. Since `20260927495000` — the newest
migration, and a security control — nothing at all can be rolled back on a
database that has it: the down/up check answers `nothing-to-check` there, and
the reversible scripts below it (`20260927430000` to `20260927490000`) are
proven on a database built up to `20260927490000`.

| Migration | Policy | Declared loss | Refuses when |
|---|---|---|---|
| `20260927300000_demo_data_flag` | reversible | each employee's "show demo data" switch (back to on) | any row is still marked `is_demo` |
| `20260927300100_demo_month_on_staging` | reversible | every `is_demo` row, including rows made later from a demonstration parent; applying the migration again reloads the month as first loaded | a row outside the demonstration data references one — true on Staging on 2026-09-27 (20 `audit_log`, 20 `business_events`, one ticket photograph), so there it is forward-fix only and the month is set aside with the switch |
| `20260927400000_staging_ashdod_service_area` | **forward-fix only** | — | always: a typo correction is not undone; the update kept no record of the rows it changed |
| `20260927410000_client_roles_least_privilege` | **forward-fix only** | — | always: undoing it re-grants TRUNCATE, REFERENCES, TRIGGER and MAINTAIN to the client roles, EXECUTE on the helpers to `anon`, and UPDATE / DELETE / TRUNCATE on `audit_log` to the service role — a security regression, for privileges nothing used |
| `20260927430000_mfa_recovery_codes` | reversible | the table `mfa_recovery_codes` (spent codes only, because of the refusal) | any code is unspent: it is an enrolled person's only way back in after losing the authenticator |
| `20260927440000_charges_one_plan_charge_per_month` | reversible | no row; the guarantee goes back to one plan charge per site per *start date*, so a second charge for the same month starting on another day is accepted again | two plan charges of one site share a start (the older key cannot be built) |
| `20260927460000_sos_reminder_one_per_slot` | reversible | no row; the guarantee goes back to the reminder sweep's lock on the call row, which the code keeps | never |
| `20260927460100_health_check_indexes_and_monitor_key` | reversible | no row (two indexes). The Vault key `argaman_monitor_key` stays: Vault is an extension's schema; left alone it unlocks only `/health/deep`, and the migration applied again finds it | never |
| `20260927460200_list_order_indexes` | reversible | no row (six indexes); the lists slow to the speeds in PERFORMANCE.md §9 before the migration | never |
| `20260927490000_notification_sink_and_sos_test_mode` | reversible | the table `notification_sink` (what would have been sent) | any SOS call or delivery is marked `test_mode`: without the column a test call reads as a real emergency and its deliveries reach real people |
| `20260927495000_data_plane_live_session_and_mfa` | **forward-fix only** | — | always: dropping `live_session_required` lets a signed-out or revoked token keep reading through PostgREST, and a management password without its second factor read the whole tenant — a security regression, while the migration changed nobody's reach. A fault in it is fixed by correcting `auth_session_live_and_assured()` in a new migration |

**How it is proven.** `tests/unit/migration-rollbacks.test.ts`: every migration
from the cutoff has a down script (a branch still being integrated is listed in
`AWAITING_DOWN_SCRIPT` in `scripts/db-rollback/rollback-check.mjs`), the
headers are complete, a forward-fix-only script only raises, nothing sits under
`supabase/migrations`, the text fits WIN1255.
`tests/integration/migration-rollbacks.test.ts`: every run of reversible
migrations between barriers goes down and up on a database built up to it, and
the schema, the privileges and every row not declared lost come back
identical; on the whole checkout the check stops at the newest barrier, and
every forward-fix-only script refuses and changes nothing; on a Staging-like
database the rows that are not demonstration data survive each down script
unchanged, the CLI history comes back row for row, and each guard (history
pointing into the month, a test SOS call, an unspent recovery code, two plan
charges on one start) makes its script refuse with nothing changed. The restore
drill (`docs/OPERATIONS.md` section 2.5) runs the same down/up check on a
restored copy of Staging every week.

**Running a down script on a hosted project.** Rarely, deliberately, in this
order:

1. Take a copy first: the restore drill, or `pg_dump` of `public` and
   `supabase_migrations`.
2. Run the check on a copy of that project, never on the project:
   `node scripts/db-rollback/rollback-check.mjs <local copy url>` (it refuses
   any host but this machine).
3. Put the previous release of the Edge Functions and the web app back first —
   the code that does not read what the down script removes. For a rollback
   the code goes back before the database, the reverse of a deploy.
4. `psql "<database url>" -v ON_ERROR_STOP=1 --single-transaction -f
   supabase/rollbacks/<file>`, newest migration first, one at a time. Each
   script removes its own row from `supabase_migrations.schema_migrations`.
5. Revert the migration file from the branch in the same change, or the next
   `supabase db push` applies it again.
6. Record what was run, when, by whom, and what the header said was lost.

Who: on Production the owner, or someone the owner names for that one
operation (`docs/OPERATIONS.md` section 3.2); on Staging whoever deploys.

**For every new migration:** its down script in the same commit — reversible,
or forward-fix-only with its reason.

---

## 4. Release checklist

- [ ] `pnpm run verify` green on the exact tag.
- [ ] Staging deployed, Admin E2E green.
- [ ] Maestro flows run on a real device, all three.
- [ ] `api-v1-surface.json` unchanged, or changed only by additions.
- [ ] No migration removes or renames anything an installed app reads.
- [ ] Every migration since `20260927300000` has its down script (§3.8), and
      `AWAITING_DOWN_SCRIPT` in `scripts/db-rollback/rollback-check.mjs` is
      empty.
- [ ] The latest restore drill passed (`staging_e2e.reports`, kind
      `restore-drill`; `docs/OPERATIONS.md` section 2.5).
- [ ] Version and both build numbers bumped in `apps/mobile-app/app.json`.
- [ ] Owner has reviewed the build.
- [ ] Backend deployed before the apps.
- [ ] Staged rollout started, not a full release.
- [ ] Sentry watched for 48 hours on the new release.

---

## 5. External prerequisites

None of the following exists in this repository, and none can be created here:

- An Expo account and EAS project ids, for `eas.json`.
- An Apple Developer account, distribution certificate and provisioning
  profiles.
- A Google Play developer account with Play App Signing enabled.
- A hosting account for the Admin web, and its deploy token.
- The three Supabase projects, their refs, keys and database passwords.
- Staging accounts for the E2E suites, one per role.
