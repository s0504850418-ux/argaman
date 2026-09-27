# ARGAMAN — PRE_IMPLEMENTATION_CHECKLIST.md

Status: FINAL FOR IMPLEMENTATION — Final Architecture Freeze complete.

Purpose: the single gate to check before running the first migration / writing the first line of application code. This version supersedes the earlier checklist skeleton — every open technical decision has now been made and documented below. This is also the single source of truth for the exact tool/stack choices (Doc 2 covers architecture principles; this file covers the concrete tooling).

---

## 1. Documents frozen

- [x] `ERD.md` — FINAL FOR IMPLEMENTATION (updated during this freeze: added `credit_notes` table to close the compensation/waiver gap — see §7 below)
- [x] `STATE_MACHINES.md` — FINAL FOR IMPLEMENTATION
- [x] `PERMISSION_MATRIX.md` — FINAL FOR IMPLEMENTATION (updated: added `credit_notes` row)
- [x] `API_CONTRACTS.md` — FINAL FOR IMPLEMENTATION (updated: added `POST /api/v1/credit-notes`)
- [x] `OFFLINE_SYNC_SPEC.md` — FINAL FOR IMPLEMENTATION
- [x] Cross-document consistency pass completed — no contradictions on roles, permissions, status transitions, API ownership, offline behavior, payment/financial rules, or tenant isolation. The one gap found (no mechanism for compensation/goodwill credits) was closed via the new `credit_notes` table rather than left as an inconsistency.
- [x] Doc 2 (Technical Architecture) Stack table updated to match the frozen stack in §6 below — single source of truth maintained, no second contradicting stack description left anywhere.

## 2. Business decisions confirmed (no remaining silent assumptions)

- [x] Site-level (not network-level) billing/plan ownership confirmed
- [x] Plan changes: upgrade-only, no downgrade — confirmed
- [x] Freeze default (50% price / 2 visits minimum, per-site overridable) — confirmed
- [x] Hours do not roll over / do not accumulate — confirmed
- [x] Ticket cancellation windows (7 days for visits, 1 day + 16:00 for tickets) — confirmed, hard cutoff, no override path
- [x] Overage tolerance (20-minute standard deviation before counted as overage) — confirmed
- [x] Two-stage overage approval (customer digital / manual-by-office-staff fallback, management_reviewed required before charge) — confirmed
- [x] Partial payments not supported in MVP (binary unpaid/paid) — confirmed
- [x] Payment recording restricted to owner_admin only — confirmed
- [x] Preventive maintenance checklist included in MVP — confirmed
- [x] Assets/Equipment tracking deferred to Phase 2 (schema present, feature not built) — confirmed
- [x] Leads/CRM included in MVP — confirmed. **Built** (`DECISIONS.md` §4, build phase 17). Airtable is a temporary operational stopgap only until Argaman is deployed for staff use, retired at a one-time cutover (`DECISIONS.md` §20); it does not reverse this line
- [x] SOS late arrival (from the 4th hour onward) — **no compensation; management is told.** The owner's decision: a late arrival earns the customer no compensation, neither automatic nor per incident. The system flags it (`compensation_due` on the call and on its charge — the column keeps its name) so that Argaman's management knows. The flag never reduces a charge and never calls for a credit note; `credit_notes` (§7) remain management's tool for goodwill and waivers, not for lateness. Recorded in writing on 2026-09-27 (`DECISIONS.md` §38) — confirmed
- [x] No unresolved OPEN DECISION markers remain in any of the five core documents (verified by search — none found)
- [x] A site has exactly one plan in effect at a time — no concurrent plans on the same site (enforced via a partial unique index and an exclusion constraint, `ERD.md` §3/§13; `DECISIONS.md` §14) — confirmed 2026-09-13
- [x] Parts/materials cost is, by default, passed on to the customer; the existing `credit_notes` mechanism (added during the freeze) already covers the exception case where the owner chooses to absorb it as a goodwill gesture — no separate mechanism was needed (`DECISIONS.md` §15) — confirmed 2026-09-13
- [x] Expense categories are a closed list managed by the business owner, extendable by the owner — not free text (`ERD.md` §8, `expense_categories`; `DECISIONS.md` §16) — confirmed 2026-09-13
- [x] **Quotes are exclusively for parts/materials cost — never for labor/work time, and never for selling a subscription plan.** Labor is always covered either by the site's existing plan hours or by the `time_overages` mechanism; there is no third "quote the job" path. Offering a subscription plan to a new prospective customer is not a `quotes` record at all — it's the sales conversation that, if accepted, directly creates a new `site_plans` row. This was a genuine modeling correction made during this round of review — `ERD.md`'s `quotes.is_standard` field was previously described in a way that conflated "standard plan pricing" with "standard/inexpensive part" and has been corrected. No numeric threshold for `is_standard` is defined, and a lead-owned quote is still a parts quote (`DECISIONS.md` §17) — confirmed 2026-09-13

## 3. Environment Strategy — DECIDED

- [x] **Three fully separate Supabase projects**: `argaman-dev`, `argaman-staging`, `argaman-production` — separate databases, separate Auth instances, separate Storage buckets, separate API keys/secrets for each. This is stronger isolation than schema-based separation within one project, and is Supabase's recommended pattern.
- [x] **Development**: local Supabase (via `supabase start`, Docker-based) for day-to-day coding; the shared `argaman-dev` cloud project used only when real-device testing is needed (push notifications, WhatsApp webhook callbacks, mobile builds that can't reach `localhost`).
- [x] **Staging**: mirrors Production schema/config exactly (enforced by the migration pipeline in §5 — Staging and Production are always migrated together, never diverge). Used for E2E tests, mobile app internal testing tracks (TestFlight internal / Play internal testing), and the business owner's own pre-release review.
- [x] **Production**: real customer data. Access restricted per §4/§8.

## 4. Secrets Management — DECIDED

- [x] Secrets live in **Supabase CLI project secrets** (`supabase secrets set`, per-project) for anything the Edge Functions layer needs (WhatsApp API credentials, SMS/Email provider keys, Sentry DSN, etc.) — never in the Git repository.
- [x] Local development secrets live in a git-ignored `.env.local`; a `.env.example` with key names (no values) is committed so the shape is documented.
- [x] Mobile/web client apps only ever receive the Supabase **anon key** (public by design — security comes from RLS, not from keeping this key secret) and public-facing config (API base URLs). The Supabase **service role key** never leaves the Edge Functions runtime.
- [x] Full separation between Dev/Staging/Production secrets — enforced structurally by the three-separate-projects decision in §3 (there is no shared secret store to accidentally cross-contaminate).
- [x] Production secret access restricted to the business owner (`owner_admin`) only. Day-to-day development (including AI-assisted development via Claude Code) operates against Dev/Staging credentials by default; deploying a change that touches Production secrets is a deliberate, separate manual step.

## 5. Migration Strategy — DECIDED

- [x] **Tool: Supabase CLI migrations** (`supabase migration new <name>`, versioned SQL files under `supabase/migrations/`). No second schema-definition tool (e.g. Prisma/Drizzle) layered on top — one source of schema truth, simpler for solo + AI-assisted maintenance.
- [x] **Flow**: write migration locally → apply to local Supabase → commit to repo → CI applies the migration to a fresh ephemeral database as part of the test run (verifies it runs cleanly from zero) → merge to the `staging` branch auto-applies to the `argaman-staging` project → promotion to Production is a separate, manually-triggered pipeline step (see §8) applied only after Staging verification.
- [x] **Rollback policy**: forward-fix is the default for Production (writing a corrective migration is safer than reversing one that may already have live data changes riding on it). Down-migrations are still written per migration where mechanically simple, but are not relied upon as the primary safety net for Production.
- [x] **Seed strategy**: `supabase/seed.sql` provides fake customers/sites/employees/visits for Development and Staging only. It never runs against Production — Production data is only ever created through the real application (owner_admin onboarding real customers) or explicit one-off admin action, never a seed script.
- [x] **No manual Production DB edits**: only the CI/CD service role (§8) holds credentials capable of altering the Production schema; there is no standing interactive `psql`/dashboard-SQL-editor workflow for ad hoc schema changes. Any needed change is a migration file, reviewed like code, applied through the pipeline — preserving one auditable source of truth.
- [x] **Backward compatibility**: migrations are additive-only while any older mobile app version may still be in the field (per Doc 2 §19.14/§19.19). Breaking changes (column removal/rename, meaning changes) always go through a two-step pattern: add the new shape → dual-write/backfill → confirm minimum supported app version has adopted it (§8 mobile release gate) → only then remove the old shape in a later migration.

## 6. Development Stack Freeze — DECIDED

| Layer | Choice | Why |
|---|---|---|
| Monorepo/package manager | **pnpm workspaces** | Fast, disk-efficient, strong monorepo support; single repo with `apps/admin-web`, `apps/mobile-app` (one role-aware app since 2026-09-13 — `DECISIONS.md` §18; two apps before that), `packages/shared-types`, `supabase/`. |
| Admin/Desktop | **Next.js + Tailwind CSS + shadcn/ui** | Strong TypeScript support, easy deploy, large ecosystem — solo-maintainable, matches the "Desktop-friendly web interface" requirement from Doc 1. |
| Technician + Customer apps | **React Native + Expo** (already decided earlier) | Cross-platform installable apps without maintaining two native codebases; Expo Router for navigation. |
| Backend/API | **Supabase Edge Functions (Deno + TypeScript)** | Keeps the entire backend inside one platform (fewer moving parts, no separate server to operate) — directly serves the "no DevOps team" requirement from Doc 1/Doc 2. Business-logic-sensitive endpoints only (pricing, overage, SOS, approvals, notifications, imports); simple reads go direct through the Supabase client + RLS. |
| Database | **Supabase-managed PostgreSQL** | Already decided (Doc 2). |
| Auth | **Supabase Auth** | Already decided. |
| Storage | **Supabase Storage** | Already decided. |
| Local encrypted DB (Offline) | **Encrypted SQLite**, key held in OS keychain (`expo-secure-store` or equivalent) | Matches `OFFLINE_SYNC_SPEC.md` §2's encrypted-local-storage requirement; concrete package pinned at implementation time against the current Expo SDK, approach is frozen now. |
| Validation | **Zod** | TypeScript-first; one shared validation source (`packages/shared-types`) used by both Edge Functions request validation and client-side forms — avoids validation-rule drift between server and client. |
| Testing — unit/integration | **Vitest** | Fast, native TS/ESM support, one runner for both Edge Functions and frontend unit tests. |
| Testing — Admin web E2E | **Playwright** | Industry-standard, reliable, good CI support. |
| Testing — mobile E2E | **Maestro** | Simpler YAML-based flows than Detox, lower long-term maintenance burden for a solo-maintained project, solid Expo support. |
| Logging/Monitoring | **Sentry** (errors, all platforms) + Supabase's built-in project logs/metrics (DB-level) | One error-tracking vendor across Node/Edge/React/React Native minimizes operational surface. |
| CI/CD | **GitHub Actions** | Zero infrastructure to maintain, native GitHub integration. |
| Mobile builds/release | **EAS Build** (Expo Application Services) | Standard companion to Expo; batched per release, not per commit (per Doc 2 §19.15). |
| Dependency scanning | **GitHub Dependabot** (automatic) + `npm audit` in CI | Free, zero-maintenance baseline. |

- [x] All rows above chosen with explicit priority on: solo/AI-assisted long-term maintainability, security, and the "no dedicated DevOps team" constraint from Doc 1 — not on fastest-to-prototype.

## 7. Architecture completeness fix made during this freeze

- [x] **`credit_notes` table added** to `ERD.md` §8, with a corresponding `PERMISSION_MATRIX.md` row and `API_CONTRACTS.md` endpoint. This was a genuine gap found during the final consistency pass: already-confirmed business rules (full waiver of an overage charge as a goodwill gesture, and goodwill credits generally) had no data structure to be recorded in. A late SOS arrival is not one of them: it earns the customer no compensation, and the late-arrival flag (`compensation_due`, which keeps its name) only tells management (line 33 above, `DECISIONS.md` §38). This is a technical/architectural completeness decision, not a new business policy — the business rules themselves were already decided earlier; only their representation in the schema was missing.

## 8. Security Baseline — DECIDED (mechanism for every item; see also Doc 2 §19 for the "what/why")

- [x] **RLS**: policy per table per `PERMISSION_MATRIX.md`, tested via the Integration suite (§9) — Postgres RLS + Supabase, dual-layered with API middleware, never relied on alone.
- [x] **API authorization**: Edge Functions middleware resolves JWT → actor + tenant scope on every request before any handler runs (per `API_CONTRACTS.md` §3).
- [x] **Tenant isolation**: RLS + middleware dual-layer; every cross-tenant negative case gets an explicit automated test, not just the "obvious" ones (per `PERMISSION_MATRIX.md` enforcement notes).
- [x] **Auth/session security**: Supabase Auth with shortened access-token lifetime + refresh-token rotation enabled; "logout all devices" via Supabase's session invalidation API; a disabled employee's existing session is rejected on their *next* request (server-side check per request), not only at their next login.
- [x] **Rate limiting**: Supabase's built-in Auth rate limits (login, password reset, OTP) as the baseline; additional per-IP/per-user throttling implemented inside Edge Functions for sensitive custom endpoints (ticket creation, SOS creation) to blunt abuse/duplicate-spam beyond what idempotency alone prevents.
- [x] **Input validation**: Zod schema validation at every Edge Function entry point — reject before touching the database.
- [x] **File upload security**: real MIME-type inspection (not extension-only) + size limits enforced in Edge Functions before accepting a Storage upload; Storage buckets deny public access by default; reads happen via short-lived signed URLs.
- [x] **Audit logging**: `audit_log` populated exclusively by the server-side (Edge Functions) service layer on every covered action — never trusted from the client.
- [x] **Secrets**: per §4 above.
- [x] **Secure local storage / offline data protection**: per `OFFLINE_SYNC_SPEC.md` in full (encrypted SQLite, OS keychain-held key, remote-wipe on disable/logout).
- [x] **Dependency/security scanning**: GitHub Dependabot (automatic PRs for vulnerable dependencies) + `npm audit` in CI — non-blocking warning initially, promoted to a blocking check once the current dependency tree is clean.
- [x] **Production logging without sensitive data exposure**: Sentry scrubbing rules strip auth headers/tokens/PII by default; the shared logger wrapper never logs raw request bodies for auth-related endpoints.

## 9. Testing Strategy — DECIDED

- [x] **Stack**: Vitest (unit + integration), Playwright (Admin web E2E), Maestro (mobile E2E) — see §6 rationale.
- [x] **Unit**: pure business logic — pricing/overage calculation, visit-generation logic, plan-versioning logic, state-machine transition validators.
- [x] **Integration (API + RLS)**: run against a real ephemeral Postgres (local Supabase spun up in CI) — never mocked, since Tenant Isolation must be proven against real RLS policies, not a simulation.
- [x] **Permission Matrix / cross-tenant / IDOR**: a dedicated, **data-driven** test suite generated directly from the role×resource×action pairs in `PERMISSION_MATRIX.md` — every pair gets both a positive ("allowed role can do X") and negative ("disallowed role/tenant cannot do X") automated test, keeping the matrix document and the test suite from drifting apart.
- [x] **State Machines**: exhaustive per-entity tests asserting every listed transition in `STATE_MACHINES.md` succeeds and every transition *not* listed is rejected — not just happy-path coverage.
- [x] **Offline Sync**: a dedicated harness (mocked network on/off against the mobile app's local DB layer) covering every scenario explicitly listed in `OFFLINE_SYNC_SPEC.md` §9 (airplane-mode mid-workflow, conflicting online+offline edits, force-quit mid-sync, photo upload failure/retry, revoked session while offline data pending).
- [x] **E2E**: Playwright/Maestro cover the core Vertical Slice flows only (per Doc 2's Vertical Slices philosophy) — not exhaustive UI coverage, which would be disproportionate maintenance burden for a solo-maintained system.
- [x] **Security**: dependency scanning (§8) + auth-bypass/IDOR/rate-limit-trigger cases folded into the Integration suite rather than a separate late-stage "security testing phase."
- [x] **Regression**: the full automated suite re-runs on every PR — no separate manual regression pass is needed at this team size; the automated suite *is* the regression suite.
- [x] **Required to pass before Merge**: lint + typecheck + unit + integration (including the Permission Matrix and State Machine suites) — fast feedback, blocks merge to `main`/`staging` on failure.
- [x] **Required to pass before Production deploy specifically**: the above, plus the full E2E suite against Staging (slower, so gated at deploy time rather than on every PR, per the CI/CD pipeline in §10).

## 10. CI/CD — DECIDED

- [x] **Platform**: GitHub Actions.
- [x] **On every PR**: lint → typecheck → unit tests → integration tests (ephemeral local Supabase via CLI in the runner) → build (Admin web + mobile bundle type-check). All required (branch protection) before merge.
- [x] **On merge to `staging` branch**: auto-apply pending migrations + deploy Edge Functions + deploy Admin web to the `argaman-staging` project; then run the full E2E suite against Staging.
- [x] **Production deployment**: a separate, **manually-triggered** GitHub Actions workflow, run only after Staging E2E is green — deliberate human-in-the-loop friction for the one environment where a mistake is costly, appropriate given the solo-maintainer model.
- [x] **Mobile app builds**: EAS Build, triggered per release (manual dispatch or tag-based), not on every commit.

## 11. Genuine remaining business blockers

**None.** Every previously-open business decision has either been confirmed directly by the business owner in earlier discovery sessions, or — where it was a pure technical/architectural representation gap (the compensation/waiver mechanism) — closed via a technical completeness fix that does not change any customer-facing business behavior already agreed.

---

## Stack (final, one-line summary)

pnpm monorepo · Next.js (Admin) + React Native/Expo (Technician + Customer apps) · Supabase (Postgres + Auth + Storage + Edge Functions) · Zod validation · Encrypted SQLite offline · Vitest/Playwright/Maestro testing · Sentry monitoring · GitHub Actions CI/CD · EAS Build mobile releases.

## Decisions made during this freeze (technical, not business)

1. Three fully separate Supabase projects per environment (Dev/Staging/Production).
2. Supabase CLI secrets per project; anon key only ever reaches clients; service role key confined to Edge Functions; Production secrets restricted to owner_admin.
3. Supabase CLI migrations as the single schema-truth tool; forward-fix default; seed data never touches Production; no standing ad hoc Production DB access.
4. Full concrete stack freeze per the table in §6.
5. `credit_notes` table added to represent compensation/goodwill credits (closes a real gap; no business-policy change).
6. Full Testing Strategy (tools + required-before-merge vs. required-before-deploy gates).
7. Full CI/CD pipeline (PR checks → Staging auto-deploy → manual-gated Production deploy → batched mobile releases).
8. Full Security Baseline mechanism list (§8) — the "how" behind every "what" already required by Doc 2 §19.

## Blockers

None.

---

READY FOR IMPLEMENTATION: YES

Next step happens in VS Code + Claude Code, not here. Implementation has not been started as part of this freeze.
