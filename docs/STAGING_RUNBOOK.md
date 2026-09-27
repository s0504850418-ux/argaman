# ARGAMAN — Staging runbook

The exact procedure, in order. Steps 1 to 4 and most of step 5 are done;
**nothing has been deployed yet.**

Rationale for each choice is in `STAGING_SETUP.md`; this file is the sequence to
follow with it open. Tracking of what is done lives in
`EXTERNAL_SETUP_CHECKLIST.md`.

## How each step is marked

| Mark | Meaning |
|---|---|
| **[OWNER]** | Only you can do it. An account, a payment, a credential, an approval |
| **[AUTOMATABLE]** | Claude does it in the repository once the inputs exist |
| **[VERIFY]** | A check with a definite pass or fail. **Do not proceed past a failed one** |

## The stop condition

**Stop and report at the first [VERIFY] that fails.** Do not work around it, do
not retry it more than once, and do not proceed to the next step. Every step
below is a prerequisite of the one after it, so continuing past a failure just
moves the symptom somewhere harder to read.

**Rollback.** Staging holds nothing worth keeping. There is no rollback
procedure and none is needed: the recovery from any broken Staging state is
`supabase db reset --linked`, which drops everything and reapplies the
migrations. **That command is forbidden anywhere but Staging.**

## Secret handling, throughout

Secrets go **from the dashboard that issued them into the dashboard that needs
them.** They are never pasted into a chat message, never written into a file in
this repository, and never echoed into a terminal that is being recorded. The
GitHub CLI is not installed on this machine, so every secret below is entered
through a web form, which is the safer flow anyway.

The **service role key** is the sharp one: it bypasses every RLS policy. It
belongs in exactly two places — Supabase's own project secrets, and one GitHub
Actions secret — and nowhere else.

---

# Step 0 — Preconditions

**[VERIFY]** All of these are true today:

- [x] `pnpm run verify` exits 0
- [x] Working tree clean
- [x] `main` pushed to `https://github.com/s0504850418-ux/argaman`
- [x] Migration version prefixes unique — held by a test since `1dffb18`
- [x] No tracked file contains a credential — held by a test

---

# Step 1 — GitHub — **DONE 2026-09-11**

**[OWNER]** ~~Create the private repository and report the URL.~~ Done.
**[AUTOMATABLE]** ~~Set `origin` and push `main`.~~ Done.

**[VERIFY]** Open the repository's **Actions** tab. The CI workflow ran
automatically on the first push, and it has never run on GitHub before. It runs
lint, typecheck, the unit and offline suites, the integration and permission
suites against a real Supabase started in the runner, and a build.

*Pass:* all jobs green except **Dependency audit**, which is deliberately
non-blocking.

**Passed.** The first run failed twice — every test database lacked Supabase's
`auth` schema, and the audit found two HIGH advisories — and both were fixed in
`a129463`, on which CI run #6 is green, the audit included.
*Fail:* report the failing job's log. It is far cheaper to fix here than during
a deploy.

---

# Step 2 — Supabase Staging project — **DONE 2026-09-11**

| | |
|---|---|
| Project | `argaman-staging` |
| Ref | `rxupwboaoqxcndmhusiy` |
| URL | `https://rxupwboaoqxcndmhusiy.supabase.co` |
| Region | Central EU, Frankfurt |
| Status | Healthy |

Neither the ref nor the URL is a secret: the URL is compiled into every client
bundle by design. The database password was never reported and is not recorded
anywhere in this repository.

**Still to confirm:** the PostgreSQL major version. It is checked in step 3.

<details><summary>The original instructions, kept for the Production project</summary>

**[OWNER]** At `https://supabase.com/dashboard`:

1. Sign in, creating an account if needed.
2. Create an organization named **`Argaman`** on the **Free** plan, if you have
   none.
3. **New project**, with exactly these values:

| Field | Value |
|---|---|
| Name | `argaman-staging` |
| Region | Frankfurt, `eu-central-1` |
| Plan | Free |
| PostgreSQL version | **17**, if offered |
| Database password | Generate a strong one, store it in a password manager |

The name matters: the deploy workflow refuses to deploy anywhere it was not
pointed at, and a project called plain `argaman` is what later gets mistaken for
Production. Version 17 matters: the config pins it, CI runs it, and every
migration has only ever met it.

**[OWNER]** Report back **only these**, none of which is a secret: the project
ref from the dashboard URL, the project URL, the region, and the PostgreSQL
version it actually got. **Do not report the password or any key.**

**[VERIFY]** The project reaches "Active healthy" in the dashboard.

</details>

---

# Step 3 — Supabase settings, buckets and a token — **DONE, confirmed by the owner 2026-09-14**

| | |
|---|---|
| PostgreSQL | **17.6** |
| Buckets | `ticket-attachments` and `expense-imports`, both private |
| Auth settings | reviewed and configured |
| CI access token | exists, stored as `SUPABASE_ACCESS_TOKEN` |

The instructions are kept below for the Production project.

All dashboard work, all of it in the project from step 2. **[OWNER]**
throughout.

**3a. Auth settings.** None of these is a credential.

| Setting | Value |
|---|---|
| Auth → Email → Confirm email | on |
| Auth → Sessions → Access token expiry | 1800 seconds — the same as `supabase/config.toml`. Supabase's default is 3600, which is not the shortened lifetime `PRE_IMPLEMENTATION_CHECKLIST.md` §8 asks for. **If it was already set to 3600, change it to 1800** |
| Auth → Sessions → Refresh token rotation | on |
| Auth → Multi-Factor → TOTP (authenticator app) | **enabled** — Supabase's default; leave it on. The API holds management to a TOTP factor (Doc 2 §19.2, `packages/server-core/src/mfa.ts`), and `supabase/config.toml` pins the same for the local stack (`tests/unit/mfa-config.test.ts`). Leave the phone and WebAuthn factors off: the API counts TOTP factors only |
| Auth → URL Configuration → Site URL | **deferred to step 4** — it is the Vercel URL, which does not exist yet |

**3e. Account links — invitations and password recovery.** **[OWNER]**, dashboard
only, none of it a credential. Without these, an invited person cannot choose a
password (QA finding B2). The web application handles the links at
`/auth/confirm`; the mobile app handles none, so an invited technician opens the
link in the phone's browser, chooses a password there, and signs in to the app
with it.

| Setting | Value |
|---|---|
| Auth → URL Configuration → Site URL | `https://argaman-admin-web.vercel.app` |
| Auth → URL Configuration → Redirect URLs | add `https://argaman-admin-web.vercel.app/auth/confirm` |
| Auth → Email Templates → **Invite user** → subject | `הזמנה למערכת ארגמן` |
| Auth → Email Templates → **Invite user** → body | the whole of `supabase/templates/invite.html` |
| Auth → Email Templates → **Reset password** → subject | `איפוס סיסמה למערכת ארגמן` |
| Auth → Email Templates → **Reset password** → body | the whole of `supabase/templates/recovery.html` |
| Auth → Providers → Email → Minimum password length | `8`, the same minimum the web page enforces |

Both templates link to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=…`.
The stock templates put the tokens in a URL `#hash`, which a server-rendered
application can never read; a link in that shape lands on a page that says so
and offers a new link, never on /login.

**[VERIFY]** after step 6, with a plus-addressed mailbox you control: invite a
test address from the staff screen; the e-mail's link opens "בחירת סיסמה",
saving a password lands in the right place for the role, and the same link
opened a second time says it has expired or been used. Then "שכחתי סיסמה" on the
sign-in page sends a reset link that does the same.

**3b. Storage buckets.** `supabase/config.toml` describes buckets for the local
stack only and is never applied to a hosted project, so both are created by
hand. **Both private.** A public bucket would undo the whole signed-URL design.

| Bucket | Limit | MIME allow-list |
|---|---|---|
| `ticket-attachments` | 15 MiB | `image/jpeg`, `image/png`, `image/heic`, `image/webp`, `application/pdf` |
| `expense-imports` | 15 MiB | the two spreadsheet types and `text/csv` — exact strings in `STAGING_SETUP.md` §2 |

**3c. Access token.** Supabase → Account → Access Tokens → generate one for CI.
Keep the tab open; it is shown once.

**3d. PostgreSQL version.** Settings → Database, or Settings → Infrastructure.
Read the major version off the page.

**[VERIFY]** Both buckets exist, both are listed as private, and the PostgreSQL
major version is **17**. If it is 15, stop and report it: every migration in
this repository has only ever been applied to 17, and Staging finding that out
during a deploy is the surprise Staging exists to prevent.

---

# Step 4 — Vercel — **DONE, confirmed by the owner 2026-09-14**

| | |
|---|---|
| Project | `argaman-admin-web` |
| Root Directory | `apps/admin-web` |
| Stable URL | `https://argaman-admin-web.vercel.app` |
| Staging variables | set in the project's **Production** environment |

The instructions are kept below for the Production project.

**[OWNER]**

1. Create a Vercel account and link the GitHub repository.
2. Create the project for `apps/admin-web`. One deployment serves both the
   staff screens and the customer portal (`DECISIONS.md` §19).
3. Create a deploy token: Account → Settings → Tokens.
4. Note the deployment URL.

**[OWNER]** Report the deployment URL. It is not a secret and three other
things need it.

---

# Step 5 — Secrets — **nine of eleven done**; the two Vercel ids are ← **the current next action**

**[OWNER]** All of it. Nothing here passes through a chat message.

The owner confirmed the nine secrets below as present on 2026-09-14. The deploy
workflow now also needs `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`: its web step
was written for `vercel deploy --prebuilt` after a plain `next build`, which
leaves nothing for `--prebuilt` to upload and names no Vercel project, so the
CLI would have picked or created one on its own. Fixed in the workflow after
`a129463`; the two ids are the only input it needs.

**5a. GitHub → Settings → Secrets and variables → Actions.** Exactly these
names. The workflow fails on a missing one rather than guessing a default.

| Secret | Where the value comes from |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | Step 3c |
| `SUPABASE_STAGING_PROJECT_REF` | The project ref from step 2 |
| `SUPABASE_STAGING_DB_PASSWORD` | Chosen in step 2 |
| `STAGING_SUPABASE_URL` | Project → Settings → API |
| `STAGING_SUPABASE_ANON_KEY` | Project → Settings → API |
| `STAGING_API_BASE_URL` | `<project url>/functions/v1/api` — the `api` function itself. The deploy checks the shape before touching the database |
| `STAGING_WEB_BASE_URL` | The Vercel URL from step 4 |
| `VERCEL_TOKEN` | Step 4 |
| `VERCEL_ORG_ID` | Vercel → the team (or personal account) → Settings → General → ID. **Not yet added** |
| `VERCEL_PROJECT_ID` | Vercel → `argaman-admin-web` → Settings → General → Project ID. **Not yet added** |

Neither id is a credential; both are secrets only so the workflow reads every
name from one place.

No `E2E_*` secrets: the deploy reads the test accounts from the Staging Vault
(`staging_e2e.accounts()`). `SUPABASE_STAGING_SERVICE_ROLE_KEY` and any `E2E_*`
secret still in GitHub are unused and can be deleted (2026-09-24).

**5b. GitHub → Settings → Environments.** Optional. The deploy job names an
environment called **`staging`**, and GitHub creates an environment the first
time a job references one. Create it by hand only to add protection rules to it.

**5c. Supabase → Project → Settings → Edge Functions → Secrets.** Two, and a third recommended:

| Secret | Value |
|---|---|
| `ARGAMAN_AUTH_REDIRECT_URL` | `https://argaman-admin-web.vercel.app/auth/confirm`. Where invitations and resets land; must be in the Redirect URLs of 3e |
| `SENTRY_DSN` | Step 10. **Leave unset for now** — failures are logged and not reported |
| `NOTIFICATION_DELIVERY_MODE` | `sink` (recommended on Staging, 2026-09-27). Every WhatsApp, SMS, e-mail and push message is recorded in `notification_sink` instead of being sent; in-app is unchanged. The owner reads it at `/notification-sink`. Unset or `live` sends as before; any other value is treated as `sink`. Never set on Production |

`ARGAMAN_ENV` and `ARGAMAN_RELEASE` are set by the pipeline itself; do not set
them by hand. `ARGAMAN_AUTH_REDIRECT_URL` is optional to the deploy — the
function starts without it — and needed before step 8, where invitations land.

**5d. Vercel → `argaman-admin-web` → Settings → Environment Variables,
Production.** The web build takes its configuration from here, and nowhere else:

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_ARGAMAN_ENV` | `staging` |
| `NEXT_PUBLIC_SUPABASE_URL` | the same value as `STAGING_SUPABASE_URL` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the same value as `STAGING_SUPABASE_ANON_KEY`, not marked Sensitive |
| `NEXT_PUBLIC_API_BASE_URL` | the same value as `STAGING_API_BASE_URL` |

The deploy workflow pulls these first and compares them with the GitHub
secrets **before it touches the Staging database**, and stops naming the one
that is missing or different. A variable marked Sensitive cannot be read by the
CLI and fails the same check.

**[VERIFY]** Eleven Actions secrets listed, and the four variables present in
Vercel's Production environment.

---

# Step 6 — First deploy

**[AUTOMATABLE]** Create the `staging` branch from `main` and push it. That is
what fires the pipeline, and it is why the branch does not exist yet: pushing it
before steps 2 to 5 would have guaranteed a failure that told nobody anything.

The pipeline then does this, in this order, for these reasons:

| # | What | Why here |
|---|---|---|
| 0 | Pin the Vercel project, pull its Production settings, and check its four variables agree with the GitHub secrets | Before anything touches Staging, so a Vercel mistake stops the run with the database untouched |
| 1 | `supabase db push` — 21 migrations onto an empty hosted database | **The single most valuable thing Staging proves.** They have only ever been applied by the test harness |
| 2 | Stamp `ARGAMAN_ENV=staging`, `ARGAMAN_RELEASE=<commit>` and `ARGAMAN_DB_POOLER_HOST` | So a report names the build it came from, and the function reaches the database through the pooler rather than one direct connection per isolate |
| 3 | Deploy the `api` Edge Function | After the migrations, because the function is written against the schema |
| 4 | `GET /ready` | A 200 means the function started and reached the database. Fails here rather than leaving a broken deploy for whoever opens the site next |
| 5 | `vercel build --prod` then `vercel deploy --prebuilt --prod`, CLI pinned | Last, because it is the only part a person sees. "Production" here is the Staging Vercel project's own production environment, which moves the stable URL |

**[VERIFY]** after the run, in this order:

- The `deploy` job is green through all five steps.
- `GET <api base>/health` answers without a credential.
- The Vercel URL loads the sign-in page in Hebrew, right-to-left.

**Expected failure, and it is not a problem.** The workflow's **second job**,
`e2e`, will fail on this first run: it needs the four test-account secrets,
which cannot exist until step 8. Read the `deploy` job only. The pipeline is
green for real after step 8.

**[VERIFY]** Confirm in the Supabase dashboard that the tables exist and that
`supabase_migrations.schema_migrations` lists **21 distinct versions**. This is
the check that the version-collision fix worked in the one place it mattered.

---

# Step 7 — Seed data

**[OWNER]**, with Claude preparing anything needed.

The pipeline does **not** seed, and should not: `supabase db push` applies
migrations only.

- On a project holding nothing worth keeping: `supabase db reset --linked`.
  **It drops everything.** Never anywhere but Staging.
- Safer on a project already in use: paste `supabase/seed.sql` into the SQL
  editor. It is written to be idempotent, `on conflict do nothing` throughout.

**The seed creates nobody who can sign in.** Its nine fictional identities —
`owner@argaman.test` among them — have no password, so neither command leaves a
login anybody could read in this repository (QA finding H3). They exist to own
the fake visits and tickets. Real sign-in on Staging is only ever the accounts
of step 8, each with a password its person chose. (`pnpm db:local-logins` gives
the seeded identities a password on a developer's own machine; it refuses any
database that is not local.)

**[VERIFY]** In Authentication → Users, none of the `.test` identities can sign
in: "Sign in" with `owner@argaman.test` and any password is refused.

**[VERIFY]** The four seeded plan templates are present and each carries an
`sos_hourly_rate` of 400, 400, 300 or 200. That confirms the confirmed pricing
rule reached the hosted database.

---

# Step 8 — Test accounts, one per role

**[OWNER]** Six accounts, created through **the invitation flow the system
actually has**, not by inserting rows. Using the real flow exercises the
identity boundary at the same time, which is one of the things that has never
run.

| Role | How |
|---|---|
| `owner_admin` | **The bootstrap exception**, below. No account exists yet that could invite it |
| `office_staff` | Admin web → staff screen → invite |
| `senior_technician` | ditto |
| `technician` | ditto |
| `primary_account_owner` | Admin web → customer users → invite |
| `site_employee` | ditto, with one site ticked |

Every invitation sends a real e-mail and **the person sets their own password**,
on the web page the link opens (`/auth/set-password`, step 3e). **Nothing in this
system ever chooses one.** Use addresses you control; plus-addressing on one
mailbox works and keeps them together.

**8a. The first owner_admin.** **[OWNER]**, dashboard only, no credential in
any file:

1. Authentication → Users → **Invite user**, with the owner's own address.
2. Open the e-mail on that mailbox and choose a password on the page it opens
   (`/auth/set-password`, step 3e). Until the next step the screens show
   "לא מזוהה" and every request is refused — expected, the identity has no role
   yet.
3. Copy `supabase/bootstrap/owner-admin.sql` into the SQL editor. Replace
   `REPLACE_WITH_OWNER_EMAIL` and `REPLACE_WITH_OWNER_FULL_NAME`, and nothing
   else. Run it once.

The script attaches an active `owner_admin` row to that invited identity and
writes an `employee.bootstrapped` audit entry. It refuses, changing nothing, if
the placeholders are still there, if no Auth user has the address, or if the
address already belongs to an employee or a customer user. Do not save the
edited copy anywhere.

**[VERIFY]** Sign in as that owner: the staff screens open. Then invite the
other five from inside the application, as the table says.

**[VERIFY]** Sign in as each of the six. Confirm each sees only what its role
should: a technician sees no money, a site employee sees one site. On the web,
a customer account lands in the customer portal and an employee in the staff
screens (`DECISIONS.md` §19).

**[OWNER]** Nothing to add here: the test accounts live in the Staging Vault. Delete any `E2E_*` secret left in GitHub.

---

# Step 9 — Playwright

**[OWNER]** Worth running once from a laptop before trusting CI; a failure is
easier to read locally. Commands in `tests/e2e/README.md`.

**[AUTOMATABLE]** Re-run the staging pipeline by workflow dispatch. Both jobs
should now be green.

**It writes real rows** — tickets, assignments, approvals, payments. That is why
it targets Staging always and has no Production configuration.

**[VERIFY]** The full Admin suite green against the deployed site. **This is the
project's stated Production gate**, and it is the first time it can be met.

---

# Step 10 — Sentry

**[OWNER]** Create the account, organization and a project for the API. Put the
DSN into the Supabase function secret from step 5c.

**[VERIFY]** Trigger one deliberate error and confirm it appears in Sentry with
the release stamp from step 6.

**Alerting is not this step.** It is a Production blocker and is listed in
`EXTERNAL_SETUP_CHECKLIST.md` §14.

---

# Step 11 — Restore drill

**[OWNER]**, following `OPERATIONS.md` §2.5.

Do it on Staging, where the stakes are nothing. **An untested backup is a
hope.** Section 2.4 step 5 — re-pointing mobile clients after a restore — is
exactly the sort of thing a drill surfaces before it matters.

**[VERIFY]** The drill checklist completed and its result written into
`OPERATIONS.md` §2.5 with the date.

---

# Step 12 — Mobile

**[OWNER]** The longest pole. **Android first**: an EAS build can be installed
straight from a link with no Play account, which is the fastest route to a real
device.

1. Create an Expo account and a project for the one mobile app.
2. Report the EAS project id.
3. **[AUTOMATABLE]** Write `eas.json` with the profiles specified in
   `RELEASE.md` §3.1. It cannot be written before the ids exist.
4. Build for Android — the custom development build, always; Expo Go does not
   apply — and install on a handset.

**[VERIFY]** — none of this has ever happened:

- The app **starts at all**, and each of the six roles lands on its own
  surface: field, portal or staff
- A customer or office session never opens the encrypted store; a
  technician's does
- Hebrew right-to-left layout at a phone's width
- The camera and the photograph upload on a weak connection
- The encrypted SQLite cache surviving a force-quit
- Airplane-mode behaviour on a real radio
- A session surviving a backgrounded app whose refresh timer was suspended

iOS follows, and needs a paid Apple Developer membership.

---

# Notification providers — deferred, deliberately

**Not part of this runbook, and they block none of it.**

| Channel | Status |
|---|---|
| `in_app` | **Works.** No credential needed |
| `push` | Server half built and tested. Needs an Expo project and provider credentials |
| `email` | Adapter built. Needs a provider. **Supabase Auth sends its own invitation and reset e-mail independently**, so step 8 works without this |
| `sms` | Adapter built. Needs a provider |
| `whatsapp` | **Deferred furthest by decision.** Needs business verification and per-template approval, which are the slowest to obtain of any provider |

An unregistered channel **fails closed and is retried**. Nothing silently
pretends to have sent. Deferring them costs nothing.

---

# When Staging is done

**READY FOR INTERNAL STAGING TESTING** means steps 1 to 9 complete, with every
[VERIFY] passed.

That is **not** ready for Production. Production additionally needs the restore
drill (step 11), alerting, the Maestro flows on a real device, a separate
`argaman-production` project, and the manual dispatch gate with its typed
confirmation phrase. **Do not begin Production.**

The design system is applied after internal Staging validation and before
serious external demos — see `DECISIONS.md` §13. The interface today is
deliberately plain.
