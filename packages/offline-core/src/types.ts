import type { ChecklistItemResult, TicketStatus, VisitStatus } from '@argaman/shared-types';

/**
 * The shapes the offline layer stores and moves.
 *
 * Every field here traces to a numbered requirement in OFFLINE_SYNC_SPEC.md,
 * and the ones that look redundant are not:
 *
 *   * `local_base_version` (§3) is what conflicts are detected against. Not the
 *     timestamp — a device clock is not evidence.
 *   * `client_change_id` (§3) is the queue key and the `Idempotency-Key` at
 *     once, so a replayed change is the same operation rather than a second.
 *   * `client_timestamp` (§3) is retained for display and audit only, and is
 *     never sent as an input to any decision.
 */

/** §3. The lifecycle of one locally originated change. */
export const SYNC_STATUSES = ['pending', 'syncing', 'synced', 'failed'] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

/**
 * The entity kinds that can be changed with no connectivity (§1).
 *
 * `checklist` is one row of `visit_checklist_instances`, and its id here is
 * the visit and the template joined by a slash rather than the row id. The
 * row may not exist yet — the first write with no signal is the one that
 * creates it — and the pair is what identifies it either way, because that
 * is the pair the table is unique on.
 */
export const SYNCABLE_ENTITIES = ['ticket', 'visit', 'checklist'] as const;
export type SyncableEntity = (typeof SYNCABLE_ENTITIES)[number];

export type QueuedOperation =
  | {
      kind: 'ticket_status';
      status: TicketStatus;
      incomplete_reason: string | null;
      note: string | null;
    }
  | { kind: 'visit_status'; status: VisitStatus }
  | {
      kind: 'checklist_results';
      /**
       * Null since round 2d part 2, for exactly one case: marking an "other"
       * preventive-maintenance row, which has no template and writes no
       * instance — the completion row is its record. Null requires
       * `planRowId`, and such a change carries no item results.
       */
      templateId: string | null;
      /** Only the items touched since the last successful send. */
      results: Record<string, { result: ChecklistItemResult; note: string | null }>;
      completed: boolean;
      /**
       * What each touched item held on the device when the change was made —
       * null for an item not yet checked. The evidence §5's field-level merge
       * needs: on a version conflict, an item whose server value still equals
       * this was touched by nobody else, and the change can go through on top
       * of the other writer's. Absent on a change queued before it was kept,
       * which is surfaced as a conflict rather than guessed at.
       */
      baseResults?: Record<string, { result: ChecklistItemResult; note: string | null } | null>;
      /**
       * The preventive-maintenance row this change marks (round 2d part 2).
       * With `completed: true` the server also records the row's cycle —
       * `dueDate` names which — in the same transaction. The same queue
       * action as ever: no new kind (owner condition 10).
       */
      planRowId?: string;
      dueDate?: string;
    };

export interface QueuedChange {
  /** Local row id. Distinct from `client_change_id` only so a store can key on it. */
  id: string;
  entity: SyncableEntity;
  entityId: string;
  operation: QueuedOperation;
  /** §3. The server version the change was made against. */
  localBaseVersion: number;
  /** §3. Queue key and idempotency key, generated on the device. */
  clientChangeId: string;
  /** §3. Informational only. Never reaches a server-side decision. */
  clientTimestamp: string;
  /** Position in the queue. FIFO, and per entity it is the order of intent. */
  sequence: number;
  status: SyncStatus;
  attempts: number;
  /** When the next attempt becomes due, per the backoff policy (§4.6). */
  nextAttemptAt: string | null;
  /** Why it failed, in words the technician can act on. Never swallowed (§4.3). */
  lastError: string | null;
}

/** §6. Photos queue separately, so a slow image never blocks a status change. */
export interface QueuedPhoto {
  id: string;
  ticketId: string;
  /** Local filesystem path. The bytes never enter the database. */
  localUri: string;
  sizeBytes: number;
  mimeType: string;
  tag: 'before' | 'after' | 'general';
  clientChangeId: string;
  clientTimestamp: string;
  status: SyncStatus;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  /** Set once the server has a record for it, before the bytes are sent. */
  attachmentId: string | null;
}

/**
 * §1–§2. A server read kept beside the days, for when there is no signal
 * (owner instruction, round 2a item 0, 2026-09-29): a visit, a ticket with its
 * attachments, a visit's checklists, the checklist templates, the maintenance
 * catalog. Keyed by what was read (`field-cache.ts`, `recordKey`); the
 * payload is the server's answer as it came. Wiped with the days.
 */
export interface CachedRecord {
  key: string;
  payload: unknown;
  fetchedAt: string;
}

/** §2. One cached day of the rolling window. */
export interface CachedDay {
  date: string;
  /** The technician-day payload, exactly as the server returned it. */
  payload: unknown;
  fetchedAt: string;
  /** Set when every change touching this day has synced, which starts the 48h clock (§2). */
  fullySyncedAt: string | null;
}

/** §5. Conflicts are logged, not only resolved, so patterns can be reviewed. */
export interface ConflictRecord {
  id: string;
  entity: SyncableEntity;
  entityId: string;
  clientChangeId: string;
  attemptedOperation: QueuedOperation;
  localBaseVersion: number;
  /** What the server held instead, as it sent it back with the refusal. */
  serverState: unknown;
  detectedAt: string;
  /** Whether a person has seen and dismissed it. */
  acknowledged: boolean;
}

export interface SyncReport {
  applied: number;
  alreadyApplied: number;
  conflicted: number;
  rejected: number;
  /** Left pending for a later attempt: no connectivity, or backoff not yet due. */
  deferred: number;
  /**
   * §7. The session was refused mid-drain and unsynced work remains.
   *
   * Reported rather than resolved here: discarding a technician's work because
   * their account was disabled is exactly the silent data loss the spec rules
   * out, so the queue is left intact for the reconciliation flow.
   */
  sessionRevoked: boolean;
}

export interface PhotoReport {
  uploaded: number;
  failed: number;
  deferred: number;
}
