# ARGAMAN — MASTER_PLAN.md

Status: CONFIRMED — the two open questions from the previous draft have been resolved by the owner. This is now the authoritative execution roadmap.

Reconciled with the tracked documents on 2026-09-13. Where this file and they disagreed, this file was corrected and the decisions were recorded in `DECISIONS.md` §14–21. **Phase numbers here are roadmap phases.** The build phases 1–18 in `IMPLEMENTATION_PLAN.md` are a different axis: "phase 13" means notifications there and mobile releases here. Say which when it matters.

This is the execution roadmap that comes *after* the Final Architecture Freeze (see PRE_IMPLEMENTATION_CHECKLIST.md) and *after* the first vertical slice already reviewed in a prior code audit. It sequences everything from "temporary CRM" through Production launch and finally personal branding.

---

## Resolved decisions (supersede the previous draft's open questions)

### WhatsApp for SOS — resolved
SOS launches with **Push + In-App only**. WhatsApp is added to the same channel once the owner completes the WhatsApp Business Platform setup — which **has not started**: this repository holds no evidence of owner-side setup, and nothing may describe it as in progress (`DECISIONS.md` §10). This was a timing choice, not a reversal of the underlying requirement. No architecture change: the WhatsApp channel adapter stays wired and ready, simply inactive until credentials exist, exactly as already implemented and reviewed in the codebase. Doc 1 / Doc 2's SOS fan-out requirement (WhatsApp + Push + In-App) remains the target end-state — this only sequences *when* the WhatsApp leg goes live.

### Client shells — resolved
- **One mobile app**, role-aware (owner_admin / office_staff / senior_technician / technician, and primary_account_owner / site_employee for customers) — not separate mobile codebases per role. Navigation and screens adapt to the authenticated role; server-side RLS/Permission Matrix enforcement is unaffected by which shell the request came through, so this is a pure UI/navigation decision, not a security one. **Confirmed 2026-09-13 (`DECISIONS.md` §18):** the two Expo apps that existed until then are merged into one, `apps/mobile-app`, id `co.il.argaman.app`, before Staging validation. `senior_technician` is a field role and uses the technician surface, offline included. Owner and office roles get a minimal mobile surface until the Phase 3 review says what they need on a phone.
- **One desktop app**, role-aware, covering owner_admin, office_staff (on the office computer), and — per this decision — the customer as well. At Staging this is the web application extended with a customer portal under `/portal`; the shell chooses by actor type, not by hostname (`DECISIONS.md` §19).
- **Technical note (transparency, not a problem):** because the mobile app now serves every role from one codebase, and the technician role requires the encrypted-SQLite Offline layer (SQLCipher, linked by `useSQLCipher` and keyed in code), **the whole mobile app needs the custom EAS development build from early on** — the lighter plain-Expo-Go path (previously usable for a customer-only app) no longer applies once customer and technician share one app. This doesn't add cost or change the eventual Production pipeline (everyone goes through the app stores either way); it only means early testing always requires the fuller build process, not the shortcut.
- **Offline layer isolation — confirmed:** the encrypted-SQLite Offline layer is **lazy-loaded only when a technician-role session authenticates**, not initialized for every app launch regardless of role. A non-technician user (owner_admin, office_staff, customer) never triggers this code path, which contains the risk of the most complex/failure-prone part of the app (encryption, conflict resolution) to the one role that actually needs it, without requiring a second app. This is not just a plan — the codebase already reflects this separation: the Offline logic lives in its own package (`@argaman/offline-core`), distinct from shared UI/screen code, which is exactly what makes the lazy-load-by-role approach straightforward rather than a refactor. It also means that if Argaman's scale eventually justifies splitting into separate technician/customer apps later, that split would be a reorganization of already-separated code, not a rewrite.
- **Staging: web only**, for all desktop-bound roles (owner_admin, office_staff, customer). No installer work happens at the Staging stage. The customer web surface did not exist before 2026-09-13; it is built as part of the client-shell alignment rather than assumed.
- **Production: real installed Windows software (.exe/.msi)** for the desktop app, covering owner_admin, office_staff, and customer — per Phase 11 below. This resolves the earlier ambiguity: "Argaman Customer" on Windows is confirmed as a genuine, intentional client surface for customers who prefer desktop, not a naming mix-up with Admin/Office.

### Sequencing, as of 2026-09-13

1. **The client-shell alignment** (`DECISIONS.md` §18–19): one mobile app, the customer web portal, `pnpm run verify` green — before Staging validation.
2. **Phase 1, the temporary CRM:** the import contract and importer, then Airtable — only after item 1 is green and reviewed.
3. **Phase 2, Staging deploy and validation.**

The owner's Supabase Staging configuration (`STAGING_RUNBOOK.md` step 3) is independent of all three and proceeds in parallel.

### Minor items noted, not blocking
- **Phase 4 vs Phase 5 overlap**: both list forms/errors/empty-states/loading. Suggested distinction to make explicit when these phases are actually worked: Phase 4 defines the design system and its components; Phase 5 validates that system applied across real, live flows end-to-end. No action needed now beyond keeping this distinction in mind.

---

## Phase 1 — Temporary CRM

The most urgent item, first thing after the holiday. Goal: the team can start working leads now. **The real Argaman CRM is already built** and verified on real PostgreSQL (`DECISIONS.md` §4, build phase 17); Airtable is a temporary operational stopgap because Argaman is not yet deployed or Production-ready for staff use.

- **Decision:** the temporary CRM is **Airtable**, not a new in-code system.
- **Before setting up Airtable:** Claude prepares a future import pipeline inside the real Argaman system:
  - `TEMP_CRM_IMPORT_CONTRACT.md` — the data contract for the eventual one-time migration.
  - An importer capable of ingesting: Leads, Activities, Follow-ups, Stage, Source, Owner, Won/Lost, Lost reason, original dates.
  - Required: Dry Run mode, validation, duplicate prevention, idempotency, audit logging, external IDs (to map Airtable records to system records), owner mapping by email.
- **Then** Airtable is built to match that same contract exactly. Airtable includes: Leads, Activities, Pipeline, Follow-ups, Owners, Notes, Today, Overdue, Unassigned, Won/Lost views, Export to CSV/XLSX.
- **No live sync** between Airtable and the real system — this is a one-time cutover, not an ongoing integration.
- **Sequencing:** the importer work starts only after the client-shell alignment (`DECISIONS.md` §18–19) is green and reviewed.
- **Status 2026-09-14:** the alignment landed; `TEMP_CRM_IMPORT_CONTRACT.md` and the importer are built and verified. What remains of this phase is the owner's — the Airtable base, built to §7 of the contract — and the cutover itself, which runs against Staging.
- **Cutover day:** Airtable → Export → Dry Run → Import → Verification → Airtable retired.

*(Note: this does **not** reverse the "Leads/CRM included in MVP" line in PRE_IMPLEMENTATION_CHECKLIST.md §2. The CRM is in the MVP and built; Airtable is a stopgap that is retired at cutover. Corrected 2026-09-13 — `DECISIONS.md` §20.)*

## Phase 2 — Continue Staging setup

Once the temporary CRM is in hand, resume from where Staging setup was paused:
- Vercel setup + deployment token, as already specified in `EXTERNAL_SETUP_CHECKLIST.md` §4 and `STAGING_RUNBOOK.md` step 4.
- `STAGING_WEB_BASE_URL`, E2E test users, staging branch/deployment.
- Supabase migrations applied to Staging, Edge Functions deployed.
- The web application (staff screens and the customer portal) and the one mobile app connected to the real Staging backend.
- Real cloud-based testing (as opposed to the local-machine-only testing done so far).
- Staging is not, by default, meant to hold live customer data.

## Phase 3 — Your own hands-on review

Before any redesign work. You personally go through the system as a real user would:
Office / CRM / Customers / Sites / Visits / Tickets / SOS / Quotes / Billing / Permissions / Customer app / Technician app.

Goal: surface business-logic problems, annoying flows, missing screens, unclear naming — not visual polish. **No Design System work happens before this round is done.**

## Phase 4 — Design System and full visual design

Only after the system has been functionally reviewed (Phase 3). Order:
Argaman brand → Design tokens → Typography → Colors → Spacing → Components → Forms → Tables → Cards → Navigation → States → Errors → Empty states → Loading → Responsive behavior.

Then applied across every surface: Admin, CRM (if still relevant at this point), Technician, Customer, Website.

Argaman's own branding is the priority here — no personal branding enters yet.

## Phase 5 — Final UX pass

After visual design is in place. Validate: clicks-to-complete for each action, mobile speed, RTL correctness, forms, error states, empty states, search, navigation, common actions, basic accessibility.

## Phase 6 — Email / SMS / Push

Only after Staging and UX are stable. Connect against Staging first.
- Push: to technicians and customers.
- Email/SMS: per the business events already defined.
- SOS launches on Push + In-App; WhatsApp joins the same fan-out once the Business Platform setup is complete (see Resolved Decisions above) — no separate implementation step, just activation of an already-wired channel.

## Phase 7 — In-app Support (mandatory for V1)

Every app gets a Support / "Report a Problem" screen, showing: app version, build number, OS, device/platform, environment, user ID, customer/business ID, last sync time (if relevant), timestamp, error ID (if one exists).

Submitting a report creates a Support Report record in the system and notifies the owner. If submission fails, it falls back to email. Never attach passwords, tokens, or secrets to a report.

## Phase 8 — Monitoring and Bug Watcher (mandatory before Production)

Monitoring must cover: API, Sentry, Edge Functions, deployments, sync, background jobs, latency, error spikes — consistent with the Observability requirements already defined in Doc 2 §19.12.

In addition: an "Argaman Health Monitor" / Bug Watcher. Initial behavior: detect → explain → alert. It does not fix Production on its own — consistent with the human-gated Production change philosophy already established.

## Phase 9 — Production Maintenance Pack (Hebrew document, for the owner)

Explains in plain terms: how the system is built, what connects to what (Admin, Customer, Technician, API, Supabase, DB, Auth, Storage, Notifications); where to check for a problem; where logs are; how to tell if an issue is in the App/API/DB; what to do for login failures, upload failures, sync failures, push failures, deploy failures; how rollback works; what must never be changed directly.

The owner does not need to learn the whole codebase — but does need to be able to operate and maintain it day-to-day.

## Phase 10 — Backups and Restore (mandatory before Production)

- Daily database backup, storage backup.
- Multiple restore points kept, not just the most recent backup.
- An extra backup taken before any significant change.
- Periodic Restore Drill run against a test environment.
- Code rollback and data restore are treated as two distinct operations.

*(This reinforces, with concrete operational detail, the RPO/RTO requirement already established in Doc 2 §19.6.)*

## Phase 11 — Windows Desktop

Staging can remain web-only for every desktop-bound role. Before Production, real Windows software is built.
- **Decision:** Electron (not PWA).
- **One Electron app, role-aware** (owner_admin, office_staff, and customer) — consistent with the one-app-per-platform, role-driven-navigation approach confirmed above, mirroring the mobile app's structure rather than shipping separate installers per role.
- Includes: EXE/MSI installer, icon, Start Menu entry, uninstaller, code signing, auto-update, Support screen (per Phase 7).

## Phase 12 — Windows distribution

Pipeline: GitHub → Tests → Build → Code Signing → Release → Cloudflare R2 → Website / Auto-update.

Only a Release you explicitly approve reaches users. If an update fails, users stay on the previous working version. If a release turns out to be problematic, a new patch is issued that restores the last known-stable behavior — never a silent forced rollback on the user's machine.

## Phase 13 — Mobile releases

**One role-aware mobile app** (technician, customer, and management/office roles all included) for Android + iPhone — not separate technician/customer app store listings.

Before Production: internal builds / TestFlight / Google internal testing tracks. After approval: Google Play + App Store. All developer accounts owned and controlled by the business owner.

*(Consistent with the EAS Build decision already frozen in PRE_IMPLEMENTATION_CHECKLIST.md §6/§10 — note the build-process implication under "Client shells — resolved" above: the shared app now always requires the custom EAS development build, since the technician role's encrypted-offline layer is part of the same codebase everyone else uses.)*

## Phase 14 — Argaman website

Stays separate from the operational system. `argaman.co.il`.

Covers: content, photos, services, about, phone/WhatsApp, contact form, SEO, Google Search Console, Google Business Profile, a downloads page, customer login entry point.

A lead form on the website feeds directly into whichever CRM is the active source of truth at the time of launch (`source = Website`). While the temporary CRM (Phase 1) is still in use, leads go there; **in Production, this must point to the real Argaman CRM**, not the temporary Airtable, since Airtable is explicitly a cutover-then-retire tool (per Phase 1) and should not still be the live destination for new leads once the website is public.

*(This matches the external marketing website already scoped early in Doc 1 §17 — good continuity, not a new idea.)*

## Phase 15 — Downloads page

On the website: Windows, Android, iPhone. **One installer/listing per platform** (the app is role-aware after login, so there is no separate "Admin" vs. "Customer" download — everyone gets the same Windows installer or the same App Store/Google Play listing, and sees the screens appropriate to their role once signed in).

## Phase 16 — Domains

- `argaman.co.il` — website.
- `admin.argaman.co.il` — the Staging-stage web entry point for management/office (per the "Staging: web only" decision above); once the Production Windows app ships, this domain mainly serves as the backing API/marketing-adjacent entry point rather than the primary way management works day-to-day.
- `app.argaman.co.il` — the customer entry point into the **same** web application (its `/portal` route group), not a separate application; same caveat once the Production Windows app ships. Both hostnames front one deployment, and the shell decides by actor type.

The apps talk to the Production API behind the scenes regardless of which domain fronts them.

## Phase 17 — Remote support

Windows: AnyDesk, only with the user's explicit approval each time — no standing access to any customer's machine.

Mobile: start with logs/Sentry; escalate to screen sharing only if genuinely needed.

## Phase 18 — Office computer

The office machine is an **Operations** machine, not a development machine.

**Whole-machine baseline:** Windows Update, Defender, BitLocker (if supported), Chrome, Chrome Remote Desktop, Office/Excel, printer/scanner drivers.

**Under the owner's own login:** ChatGPT, GitHub, Supabase, Vercel, Sentry, Expo/EAS, Apple/Google developer portals, management email, Admin shortcuts.

**Not needed there:** Node, pnpm, Git, VS Code, Claude Code, Docker.

**Under the office-representative's login:** Chrome, Argaman (app), CRM, work email, WhatsApp, Office/Excel, PDF viewer, printer.

**Explicitly withheld from that login:** Admin rights, GitHub, Supabase, Vercel, Sentry, any secrets, the owner's own email.

*(This is a direct, sensible real-world extension of the Secrets Management and Permission Matrix principles already frozen — consistent, not contradictory.)*

## Phase 19 — The owner's personal laptop

Remains the primary development machine. From here: Claude Code, VS Code, Git, tests, Staging work, releases, Production maintenance.

No need to turn the office computer into a second development environment unless a backup dev machine is wanted later.

## Phase 20 — Secrets

Infrastructure secrets/passwords are kept by the owner in **two separate places** — never inside Git, application code, Excel, or WhatsApp.

End-user passwords live only in the Auth system, never held by the owner as plain text — except the one-time initial password of an employee without a mailbox (DECISIONS.md §8), shown once and changed at first sign-in.

*(Directly consistent with Doc 2 §19.7 and PRE_IMPLEMENTATION_CHECKLIST.md §4.)*

## Phase 21 — Ongoing maintenance

Monthly: review dependencies (Next.js, React, Supabase, Electron, Expo, React Native) and security advisories. Dependabot and similar tools do the detection; Claude can prepare the update. **No update reaches Production automatically.** A critical security issue is handled immediately, outside the monthly cadence.

## Phase 22 — Privacy and legal (mandatory before Production)

Privacy Policy, Terms of Use, Data Retention Policy. A legal review appropriate for Israel is required before public launch.

## Phase 23 — Data retention policy (concrete numbers)

Recorded as `DECISIONS.md` §21. **Nothing enforces these periods yet**; purge jobs are work under this phase.

- Core business data (customers, sites, tickets, charges, etc.): kept per business/legal need — no fixed expiry.
- A user who has left: disabled, sessions/devices revoked. **History is not deleted.**
- Lost leads: 24 months.
- Technical logs: 90 days.
- Audit/Security logs: at least 24 months.
- Sentry / crash diagnostics: 90 days.
- Support reports: 12 months after closure, unless a longer period is specifically needed.
- Offline technician data: per the existing `OFFLINE_SYNC_SPEC.md`.
- Ticket attachments / photos: retained for as long as the related customer/site remains active. After the customer relationship ends, retained for **at least 24 months**, unless a longer business or legal retention period applies. *(This resolves the open item ERD.md had flagged — no firm number existed there before.)*

## Phase 24 — Production Gate

Nothing goes live until all three of the following are ready: **Business Ready, Design Ready, Technical Ready.** Final sign-off is the owner's alone.

## Phase 25 — How Claude works against Production

Claude can: analyze, read logs, find the problem, propose a fix. Claude does **not** fix Production directly on its own.

Flow: Bug → reproduce → write a regression test → fix → Staging → verify → owner's approval → Production.

*(Exactly consistent with the manual-gated deployment philosophy already frozen in the CI/CD design.)*

## Phase 26 — YW / Shachi personal branding

Only after Argaman's own design work (Phase 4) is fully closed and applied. This is deliberately last.

Includes: Shachi / YW logo, graphic language, the tagline "YW — smart management systems," a phone number, and a subtle credit line in Login/Footer/About.

The personal brand does not influence Argaman's own design before Argaman's design work is finished.

---

## Summary order (condensed)

The numbers are the phase numbers above, so "phase 13" means the same thing in both lists.

1. Temporary CRM
2. Staging
3. Personal hands-on review
4. Design System + full design
5. Final UX
6. Email/SMS/Push
7. In-app Support
8. Monitoring / Bug Watcher
9. Maintenance documentation
10. Backups / Restore
11. Windows (Electron)
12. Windows release/update pipeline
13. Android/iPhone releases
14. Website
15. Downloads page
16. Domains
17. Remote Support
18. Office computer
19. Personal laptop (dev machine)
20. Secrets discipline
21. Ongoing maintenance
22. Privacy / legal
23. Data retention
24. Production Gate — final QA, then Production
25. How Claude works against Production
26. YW / Shachi branding (last, only after Argaman's own design is done)
