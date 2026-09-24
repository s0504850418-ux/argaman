# ARGAMAN — External setup checklist

Everything that must be created or connected outside this repository.

**This file never contains a secret.** No key, no token, no password, no
database URL with credentials in it. It records *what* exists and *who* must
act, never the value. Where a value is needed, it names the field it goes into
and the dashboard it comes from.

## Status vocabulary

| Mark | Meaning |
|---|---|
| **DONE** | Exists and is connected |
| **NOT STARTED** | Nothing has been done yet, and nothing is stopping it |
| **BLOCKED** | Cannot start until something earlier is finished |
| **REQUIRES OWNER ACTION** | Only the owner can do it: an account, a payment, a credential, an approval, a DNS record |
| **AUTOMATABLE** | Claude can do it in the repository once the inputs exist |

An item can carry two marks. Most owner actions unblock an automatable one.

---

## 1. GitHub

| Item | Status |
|---|---|
| Repository created — `s0504850418-ux/argaman`, private | **DONE** (2026-09-11) |
| `origin` remote set, `main` pushed | **DONE** (2026-09-11) |
| First CI run on GitHub Actions | **DONE** (2026-09-14) — the first run's two failures fixed in `a129463`; run #6 green |
| `staging` branch created and pushed | **BLOCKED** by Supabase Staging and the secrets. Pushing it fires the deploy workflow immediately, and a deploy with no project fails at its first command. **AUTOMATABLE** once unblocked |
| `staging` GitHub environment | **Not required** — GitHub creates it the first time the deploy job references it. By hand only to add protection rules |
| `production` GitHub environment, with a required reviewer | **REQUIRES OWNER ACTION**, and not yet |
| Branch protection on `main` | **REQUIRES OWNER ACTION**, recommended before other people commit |
| The nine deploy secrets | **DONE** (confirmed 2026-09-14). Names in `STAGING_RUNBOOK.md` step 5a |
| `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` | **REQUIRES OWNER ACTION** ← **the current next action**. Identifiers, not credentials; the fixed web deploy step needs them |
| `E2E_*` secrets and `SUPABASE_STAGING_SERVICE_ROLE_KEY` | **NOT USED — delete from GitHub** (2026-09-24): the test accounts are read from the Staging Vault, and readiness uses the project's secret key |

---

## 2. Supabase Staging

| Item | Status |
|---|---|
| Supabase account | **DONE** (2026-09-11) |
| Organization and free plan | **DONE** (2026-09-11) |
| Project `argaman-staging`, Frankfurt, ref `rxupwboaoqxcndmhusiy` | **DONE** (2026-09-11), Healthy |
| PostgreSQL major version confirmed as 17 | **DONE** (confirmed 2026-09-14) — 17.6 |
| Database password chosen and stored in a password manager | **DONE** (2026-09-11), never reported here |
| Personal access token for the CLI | **DONE** (confirmed 2026-09-14) |
| Auth settings | **DONE** (confirmed 2026-09-14) — reviewed and configured by the owner |
| Storage bucket `ticket-attachments`, **private** | **DONE** (confirmed 2026-09-14) |
| Storage bucket `expense-imports`, **private** | **DONE** (confirmed 2026-09-14) |
| Apply migrations | **AUTOMATABLE** by the pipeline, once the secrets exist |
| Deploy the `api` Edge Function | **AUTOMATABLE** by the pipeline |
| Two Supabase project secrets: the auth redirect URL, and the Sentry DSN | **BLOCKED** by the Vercel URL and the Sentry project |
| Six test accounts, one per role | **BLOCKED** by the first deploy. Created through the real invitation flow |

Exact values and the reason behind each in `STAGING_SETUP.md` §2.

### 2a. Corrections from the 2026-09-15 QA round

Every one is a dashboard value, and none is a secret to paste anywhere. They are
listed because values configured before that round may not match.

| Item | Status |
|---|---|
| GitHub secret `STAGING_API_BASE_URL` and Vercel `NEXT_PUBLIC_API_BASE_URL` are the project URL followed by **`/functions/v1/api`** — the `api` function, not `/functions/v1` | **DONE** — Deploy to Staging #5 and #6 passed the shape check (2026-09-22/23) |
| Auth → URL Configuration: Site URL the Vercel URL; Redirect URLs include `<Vercel URL>/auth/confirm` | **DONE** (owner, 2026-09-23); proven by the six invitations of 2026-09-23 landing on `/auth/set-password` |
| Auth → Email Templates: **Invite user** and **Reset password** bodies replaced with `supabase/templates/invite.html` and `recovery.html` | **DONE** (owner, 2026-09-23); the links in the received mail carry `token_hash` and `type` |
| Auth → SMTP Settings: custom SMTP (Gmail, `smtp.gmail.com:587`, sender `argaman1439@gmail.com`) | **DONE** (owner, 2026-09-23). Invitations and recovery mail arrive; the first batch took 20–30 minutes to be delivered by Gmail, later ones seconds |
| Vercel → Project → Settings → Functions → Function Region = **Frankfurt (fra1)** | **DONE** (owner, 2026-09-23). Before it the Next.js server ran in Washington while the database is in Frankfurt, and every API call cost about two seconds (`PERFORMANCE.md` §1) |
| Auth → minimum password length 8 | **REQUIRES OWNER ACTION** (runbook 3e) |
| Auth → access token expiry **1800** seconds, not 3600 | **DONE** (owner, 2026-09-23) |
| Supabase function secret `ARGAMAN_AUTH_REDIRECT_URL` = `<Vercel URL>/auth/confirm` | **DONE** (owner, 2026-09-23); the invite calls of 2026-09-23 carry `redirect_to=…/auth/confirm` in the auth log |
| Vault row `argaman_api_url` = `https://<ref>.supabase.co/functions/v1/api`, read by the scheduled jobs (`OPERATIONS.md` §5) | **DONE** on Staging (2026-09-23). Required once per environment, before migration `20260923100000` runs there |
| Supabase function secret `ALLOWED_ORIGIN` | **Leave unset.** No browser calls the API (QA low 1) |
| The first `owner_admin`: invite from the dashboard, the person chooses a password, then `supabase/bootstrap/owner-admin.sql` | **BLOCKED** by the first deploy (runbook 8a). The seed creates no login (QA H3) |

---

## 3. Supabase Production

| Item | Status |
|---|---|
| Everything in section 2, for a separate `argaman-production` project | **NOT STARTED**, deliberately |
| Paid plan, for backups that meet the recovery objectives | **REQUIRES OWNER ACTION**, later |
| Point-in-time recovery | **REQUIRES OWNER ACTION**, later |
| A separate Vercel project for Production, and the Production-only secrets `deploy-production.yml` names (`docs/OPERATIONS.md` §6) | **NOT STARTED**, deliberately. Until they exist the workflow stops before the database |

**Do not begin Production.** The next target is internal Staging testing. The
three-project separation is structural: the anon key and API URL are compiled
per environment, so a Staging build cannot be re-pointed at Production.

---

## 4. Vercel — web application hosting

One deployment serves both the staff screens and the customer portal
(`DECISIONS.md` §19).

| Item | Status |
|---|---|
| Vercel account | **DONE** (confirmed 2026-09-14) |
| Project `argaman-admin-web`, Root Directory `apps/admin-web`, stable URL `https://argaman-admin-web.vercel.app` | **DONE** (confirmed 2026-09-14) |
| Deploy token for GitHub Actions | **DONE** — stored as `VERCEL_TOKEN` |
| Staging variables in the project's Production environment | **DONE** (confirmed 2026-09-14). The deploy workflow checks the four `NEXT_PUBLIC_*` values agree with the GitHub secrets before touching Staging |
| `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` as GitHub secrets | **REQUIRES OWNER ACTION** — see §1 |

The deployed URL is needed by three other things: the Supabase auth redirect,
the Playwright base URL, and one GitHub secret.

---

## 5. Sentry

| Item | Status |
|---|---|
| Sentry account and organization | **REQUIRES OWNER ACTION** |
| Project for the API | **REQUIRES OWNER ACTION** |
| DSN into Supabase project secrets | **BLOCKED** by the project above |
| The error boundary and transport | **DONE** — built. Absent a DSN, failures are logged and not reported |

---

## 6. Expo / EAS

| Item | Status |
|---|---|
| Expo account | **DONE** (owner, 2026-09-23) — organisation `argaman-il` |
| EAS project id for the one mobile app (`DECISIONS.md` §18) | **REQUIRES OWNER ACTION** |
| `eas.json` with the staging and production profiles | **BLOCKED**, then **AUTOMATABLE**. It cannot be written without the ids Expo assigns. The profile shape it needs is specified in `RELEASE.md` §3.1 |
| `expo-notifications` client half of push | **BLOCKED** by the Expo project id |
| Over-the-air update channels | **BLOCKED** |

This is the longest pole in the whole checklist.

---

## 7. Apple Developer

| Item | Status |
|---|---|
| Apple Developer Program membership, paid annually | **REQUIRES OWNER ACTION** |
| Distribution certificate | **REQUIRES OWNER ACTION** |
| Provisioning profiles | **REQUIRES OWNER ACTION** |
| APNs key for push | **REQUIRES OWNER ACTION** |
| TestFlight internal testing | **BLOCKED** |

**NOT STARTED.** Android comes first; see `STAGING_SETUP.md` §10.

---

## 8. Google Play

| Item | Status |
|---|---|
| Play developer account, one-off fee | **REQUIRES OWNER ACTION** |
| Play App Signing enabled | **REQUIRES OWNER ACTION** |
| Internal testing track | **BLOCKED** |
| Service account for automated upload | **REQUIRES OWNER ACTION**, optional |

**NOT STARTED.** An Android build can be installed directly from an EAS build
link without a Play account, which is the fastest route to a real device.

---

## 9. Push notifications

| Item | Status |
|---|---|
| Server-side token registry, revocation, rotation | **DONE** — built and VERIFIED ON REAL POSTGRES |
| The send adapter | **BLOCKED** by an Expo project and provider credentials |
| Client-side token acquisition from the operating system | **BLOCKED** by `expo-notifications` and an Expo project id |
| APNs key (iOS), FCM credentials (Android) | **IN PROGRESS** — the owner is setting the FCM V1 key in expo.dev (2026-09-23); `apps/mobile-app/google-services.json` (public) is in the repository and referenced from `app.json` |

**Deferred deliberately, and it blocks nothing.** The channel fails closed and
is retried; nothing pretends to have sent.

---

## 10. E-mail

| Item | Status |
|---|---|
| Transactional provider account | **REQUIRES OWNER ACTION** |
| API credential | **REQUIRES OWNER ACTION** |
| Sender domain verification, SPF and DKIM records | **REQUIRES OWNER ACTION**, and depends on the domain |
| The adapter | **BLOCKED**, then **AUTOMATABLE** |

Supabase Auth sends its own invitation and password-reset e-mail independently
of this channel, so **account invitations work on Staging without an e-mail
provider.**

---

## 11. SMS

| Item | Status |
|---|---|
| SMS provider account | **REQUIRES OWNER ACTION** |
| Sender id registration, where Israeli regulation requires it | **REQUIRES OWNER ACTION** |
| API credential | **REQUIRES OWNER ACTION** |
| The adapter | **BLOCKED**, then **AUTOMATABLE** |

**NOT STARTED.** Deferred.

---

## 12. WhatsApp

| Item | Status |
|---|---|
| WhatsApp Business API access | **REQUIRES OWNER ACTION** |
| Business verification | **REQUIRES OWNER ACTION** |
| Message template approval | **REQUIRES OWNER ACTION** |
| The adapter | **BLOCKED**, then **AUTOMATABLE** |

**NOT STARTED, and deferred furthest by explicit decision.** See `DECISIONS.md`
§10, reaffirmed 2026-09-13: nothing here has begun, and no document may say
otherwise. It is the slowest to obtain of any provider here, because it needs
business verification and per-template approval.

---

## 13. DNS and domain

| Item | Status |
|---|---|
| Domain registered | **REQUIRES OWNER ACTION** |
| Staging subdomain pointed at Vercel | **REQUIRES OWNER ACTION**, optional |
| Production domain and TLS | **REQUIRES OWNER ACTION**, later |
| Mail records for the e-mail sender domain | **REQUIRES OWNER ACTION**, blocked by section 10 |

**NOT STARTED, and not required for Staging.** Vercel issues a working URL of
its own. A custom domain is cosmetic until external demos.

The names, when they exist (`MASTER_PLAN.md` phase 16): `argaman.co.il` for the
website; `admin.argaman.co.il` and `app.argaman.co.il` both fronting the **one**
web deployment, which chooses staff screens or the customer portal by the
signed-in actor, never by hostname.

---

## 14. Monitoring and alerting

| Item | Status |
|---|---|
| Structured logging, metrics, health and readiness endpoints | **DONE** — built and tested |
| The three operational queries | **DONE** — in `OPERATIONS.md` §4.2 |
| Sentry alert on any server-side fault | **BLOCKED** by section 5 |
| Alert on a scheduled job that has not succeeded in 24 hours | **REQUIRES OWNER ACTION** to configure the destination; the query exists |
| Alert on undeliverable notifications older than a day | **REQUIRES OWNER ACTION**, same |
| Supabase platform alerts: CPU, disk, connections | **REQUIRES OWNER ACTION**, dashboard only |

**This is the largest remaining operational gap, and it is a Production
blocker, not a Staging one.** Every signal is emitted and nothing watches them.
Going live without it means the first notice of an outage is a customer
telephoning.

---

## 15. Airtable — the temporary CRM

| Item | Status |
|---|---|
| The import contract, `TEMP_CRM_IMPORT_CONTRACT.md` | **DONE** (2026-09-14) |
| The importer, with dry run — `/crm/import` in the web application | **DONE** (2026-09-14), VERIFIED ON REAL POSTGRES |
| Airtable base built to the contract | **REQUIRES OWNER ACTION** — the field-by-field setup is `TEMP_CRM_IMPORT_CONTRACT.md` §7; templates in `docs/templates/temp-crm/` |
| Cutover: export, dry run, import, verify, retire | **BLOCKED** by Staging: the import runs against the deployed system |

**No live sync**, by decision (`DECISIONS.md` §20). Airtable is retired at
cutover, and the website lead form never points at it in Production.

---

## The order that actually matters

Everything else can wait.

1. ~~GitHub~~ **done**
2. **Supabase Staging project configuration** ← now, owner
3. ~~The temporary-CRM contract and importer~~ **done 2026-09-14**; the Airtable base (owner) — `MASTER_PLAN.md` phase 1, `TEMP_CRM_IMPORT_CONTRACT.md` §7
4. Secrets into GitHub, and Vercel
5. First deploy, and validate it
6. Test accounts
7. Playwright against Staging
8. Restore drill
9. Sentry
10. Expo, then a real device
