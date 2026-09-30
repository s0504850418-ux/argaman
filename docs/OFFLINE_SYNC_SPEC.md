# ARGAMAN — OFFLINE_SYNC_SPEC.md

Status: FINAL FOR IMPLEMENTATION

Purpose: this is the mandatory dedicated specification required before implementing Offline support in the Technician App (per Doc 2 §5 and §17, step 12). Offline is an MVP requirement, not optional — this document defines the full algorithm so implementation doesn't rely on a vague "add offline support" instruction.

## 1. Scope — what must work fully offline

A technician, with zero connectivity, must be able to:
- View their already-loaded day (visits, ticket details, addresses, notes from prior visits).
- Start / pause / resume / end work on a ticket.
- Change ticket status (within the legal transitions defined in STATE_MACHINES.md).
- Write notes.
- Take photos (mandatory photo requirement on "done" status must still be enforceable locally).
- Mark a checklist item (preventive maintenance) complete.

Round 2d (2026-09-30, `DECISIONS.md` §46): the preventive-maintenance marks of
the site's plan ride this same scope. A due row behind a template is its
checklist, filled as above; completing it also records the row's cycle on the
same queued `checklist_results` action (`templateId` may now be null, and
`planRowId`/`dueDate` ride along — no new operation kind). An "other" row is
one queued confirming tap with no item results and no instance. The visit
payload the rolling window caches (§2) carries each visit's
`maintenance_due[]`/`maintenance_done[]`, so the day's rows are known with no
signal, and the server's `UNIQUE (plan_row_id, due_date)` answers an offline
replay or a second same-day visit with "already done", never a duplicate.

Explicitly OUT of offline scope (require connectivity, queue for later or block):
- Creating an SOS escalation (requires live notification fan-out).
- Requesting a customer overage approval (requires live customer notification).
- Anything requiring a value from the server that hasn't been pre-fetched (e.g. another technician's real-time location).

## 2. What is stored locally, and for how long

- On each successful sync (app open with connectivity, or periodic background sync), the app downloads and stores locally: the technician's schedule for **today + next 2 calendar days** (rolling window — not the full 6-month schedule, to bound local storage size).
- Local data is stored in an encrypted local database (per Doc 2 §19.3 — not plain AsyncStorage) using SQLite with OS-level encryption (e.g. SQLCipher or equivalent per chosen framework).
- Retention: local cache for a given day is purged automatically 48 hours after that day has passed and has been confirmed fully synced. Data for a disabled/logged-out employee is wiped immediately on logout or on remote-disable detection (see §7).

## 3. Change tracking (dirty flags + server-side revision)

- Every syncable server-side entity (`tickets`, `visit_checklist_instances`, and any other entity mutable offline) carries a server-authoritative `version INTEGER NOT NULL DEFAULT 1` column, incremented by the server on every successful update. This — not `client_timestamp` — is the source of truth used to detect conflicts (see §5).
- On each inbound sync (§2), the locally cached copy of an entity stores the `version` it was last fetched at (`local_base_version`).
- Every locally-created or locally-modified record (ticket status change, note, photo, checklist entry) gets a local-only `sync_status` field: `pending` | `syncing` | `synced` | `failed`.
- Each locally originated change also carries a client-generated `client_change_id` (UUID) — this is what powers idempotency on the server (paired with the `Idempotency-Key` mechanism in API_CONTRACTS.md §5) — and a `client_timestamp`. **`client_timestamp` is retained for informational/audit/display purposes only** (e.g. showing the technician "you made this change at 14:32") and must never be used by the server to decide which of two conflicting writes "wins" — that decision is made exclusively via the `version`/revision comparison in §5, since device clocks are not a trustworthy source of truth for conflict resolution.
- A local outbound queue table holds all `pending` changes in the order they occurred; the sync process processes this queue FIFO per entity type where order matters (e.g. status transitions on the same ticket must apply in original order). Each queued change carries the `local_base_version` it was made against.

## 4. Sync algorithm (on connectivity restored)

1. App detects connectivity (network listener) or user manually triggers sync.
2. For each `pending` item in the outbound queue, in order: send to server with its `client_change_id` as the `Idempotency-Key`, and its `local_base_version` as the expected current server version (optimistic concurrency check).
3. Server compares the submitted `local_base_version` against the entity's current server-side `version`:
   - **Match** → apply the change, increment `version`, respond `applied`.
   - **Already applied** (same `client_change_id` seen before) → respond `already_applied` (idempotent replay, no-op).
   - **Mismatch** (server `version` has moved on since the client's base) → respond `conflict` with the current server state attached (see §5).
   - **Illegal transition** (violates STATE_MACHINES.md regardless of version) → respond `rejected`, surfaced to the technician, never silently dropped.
4. On `applied`/`already_applied`: mark local record `synced`, update `local_base_version` to the new server `version`, remove from outbound queue.
5. On `conflict`: apply the resolution strategy in §5, then mark accordingly.
6. On network failure mid-sync: leave remaining queue items `pending`, retry with exponential backoff (per Doc 2 §19.13 retry/backoff principle), resume from where it left off — never re-send already-`synced` items.
7. After outbound queue drains, pull fresh server state (including current `version` numbers) for the rolling 3-day window to refresh local cache (inbound sync).

## 5. Conflict resolution — when both server and technician changed the same entity

- **Conflict detection is version-based, not timestamp-based.** A conflict exists when the client's `local_base_version` no longer matches the server's current `version` for that entity — meaning something else (office staff online, another assigned technician, a system process) changed it since the technician's local copy was last refreshed. `client_timestamp` plays no role in detecting or resolving this — see §3.
- Default resolution strategy once a version conflict is detected: **field-level merge where safe, with two hard exceptions that always require explicit handling rather than automatic merging:**
  - **Status transitions never silently overwrite.** If the server-side status has moved to a terminal-adjacent state (e.g. someone in the office already cancelled the ticket) while the technician's queued change tries to move it forward (e.g. to `done`), this is a `conflict` — the technician's app must surface it explicitly ("This ticket was cancelled by the office while you were offline — your update was not applied") rather than silently discard or silently force it through.
  - **Financial/approval-adjacent records are never resolved automatically.** Any offline change touching a `time_overage` is queued but requires the online approval flow to run fresh once connectivity returns — offline never creates an approved financial state.
- All conflicts are logged (not just resolved silently) so patterns of frequent conflict can be reviewed later.

## 6. Photos

- Photos taken offline are stored locally (device filesystem, referenced by local path) and queued in a **separate upload queue** from the data-record sync queue (photos are large; don't block small status-change syncs behind slow image uploads).
- Each queued photo carries the `ticket_id` (or local placeholder ID if the ticket itself hasn't synced yet — resolved via `client_change_id` mapping once the ticket sync completes) and an upload `sync_status`.
- Upload retries independently per photo; a ticket can show as "synced" for its status/notes while a photo is still uploading — the UI must reflect this distinction (see §8), and the "done" status is not considered fully synced server-side until its mandatory photo has also successfully uploaded.

## 7. Edge cases — explicit handling required

| Scenario | Required behavior |
|---|---|
| Technician closes the app before sync completes | Outbound queue persists on disk; resumes automatically next app open or next connectivity event — no data loss. |
| Device loses power mid-write | Local DB writes are transactional (atomic per record); a half-written change is not left in an ambiguous state — either the pre-change or post-change value is recovered, never a corrupt partial value. |
| Technician logs out / is remotely disabled while offline data is unsynced | On next connectivity, an explicit reconciliation flow: attempt to sync outstanding queue with the *previous* valid session token if still cryptographically valid and not yet revoked; if revoked, surface unsynced items to an admin/office-staff queue for manual reconciliation rather than silently discarding technician work. |
| Two technicians assigned to the same visit both offline, both editing | Each technician's changes queue independently; sync conflict resolution (§5) applies per field; the app must not merge their local caches with each other directly (only through the server). |
| Same ticket edited by office staff online while technician offline | Covered under status-transition hard exception in §5. |

## 8. UI requirement — visibility of sync state

- Every screen showing ticket/visit data displays a persistent, unambiguous indicator when there is unsynced local data: not a passive icon only, but a visible "X items waiting to sync" state, per the business requirement that sync status must never be silent.
- A dedicated "Sync Status" screen lists all pending/failed items with retry controls, for cases where automatic retry has exhausted its backoff policy and needs a manual nudge (e.g. after many hours offline).

## 9. Testing requirements specific to Offline

(Cross-reference: Doc 2 §15 Testing.) At minimum:
- Simulate airplane-mode mid-workflow (start ticket offline → go online → verify correct final state).
- Simulate conflicting online + offline edits to the same ticket, verify §5 resolution.
- Simulate app kill / force-quit mid-sync, verify queue resumes correctly.
- Simulate photo upload failure + retry.
- Simulate revoked session while offline data pending, verify §7 reconciliation path (no silent data loss).
