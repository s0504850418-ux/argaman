import {
  ApiClientError,
  confirmTicketAttachment,
  createTicketAttachment,
  getTechnicianDay,
} from '@argaman/api-client';
import type { ApiClient, TicketSummary } from '@argaman/api-client';
import {
  addDaysToIsoDate,
  businessDate,
  businessLocalToInstant,
  isValidIsoDate,
} from '@argaman/business-rules';
import { OFFLINE_ROLLING_WINDOW_DAYS } from '@argaman/shared-types';

import { isDue, nextAttemptAt } from './backoff.ts';
import { fieldMergeBase } from './merge.ts';
import type { LocalStore } from './store.ts';
import type {
  PhotoReport,
  QueuedChange,
  QueuedOperation,
  QueuedPhoto,
  SyncReport,
  SyncableEntity,
} from './types.ts';

/**
 * The sync algorithm from OFFLINE_SYNC_SPEC.md §4, §5, §6 and §7.
 *
 * Pure TypeScript with two ports — a local store and the ordinary API client —
 * so the whole thing can be driven under Node against the real server. That is
 * deliberate: this is the code that decides whether a technician's morning
 * survives a bad signal, and testing it only through a simulator would mean
 * testing it rarely.
 *
 * Three rules run through everything here:
 *
 *   * Nothing is ever silently discarded. A refusal becomes a visible failed
 *     item with a reason, never a dropped queue entry.
 *   * Conflicts are decided by version, never by a clock. A device's clock is
 *     not evidence about who wrote last.
 *   * Order is preserved per entity. Two status changes on one ticket must
 *     reach the server in the order the technician made them, so a later one is
 *     held back whenever an earlier one has not landed.
 */

export interface SyncEngineOptions {
  store: LocalStore;
  api: ApiClient;
  /** The clock, injectable so backoff and retention can be asserted exactly. */
  now: () => Date;
  newId: () => string;
  /** Jitter source for the retry policy. */
  random?: () => number;
  /** §5 requires conflicts to be logged, not only resolved. */
  log?: (entry: Record<string, unknown>) => void;
}

export interface QueueChangeInput {
  entity: SyncableEntity;
  entityId: string;
  operation: QueuedOperation;
  /** The server version the local copy was last fetched at (§3). */
  localBaseVersion: number;
  clientChangeId: string;
}

export interface QueuePhotoInput {
  ticketId: string;
  localUri: string;
  sizeBytes: number;
  mimeType: string;
  tag: 'before' | 'after' | 'general';
  clientChangeId: string;
}

/**
 * Sends one photo's bytes to the signed URL the server issued.
 *
 * A port because reading a file and speaking to object storage are both
 * device concerns; the queue, the retries and the confirm step are not.
 */
export type PhotoUploader = (input: {
  localUri: string;
  mimeType: string;
  uploadUrl: string;
  uploadToken: string;
  uploadPath: string;
}) => Promise<void>;

export interface PendingSummary {
  /** Changes still to send. What §8 requires every screen to show. */
  pendingChanges: number;
  pendingPhotos: number;
  /** Refused or conflicted, waiting for a person. */
  failed: number;
  unacknowledgedConflicts: number;
}

/** Codes that mean trying again later could work. */
function isRetryable(error: ApiClientError): boolean {
  if (error.code === 'NETWORK_ERROR' || error.code === 'MALFORMED_RESPONSE') return true;
  // Another replay of the same key is still running; it will have finished by
  // the next attempt.
  if (error.code === 'CONFLICT') return true;
  return error.status >= 500;
}

/** §7. The session itself is gone, so nothing in the queue can be sent. */
function isSessionRevoked(error: ApiClientError): boolean {
  return error.code === 'UNAUTHENTICATED' || error.code === 'ACCOUNT_DISABLED';
}

export class SyncEngine {
  private readonly options: SyncEngineOptions;

  constructor(options: SyncEngineOptions) {
    this.options = options;
  }

  private get store(): LocalStore {
    return this.options.store;
  }

  /** Records a change made locally. Safe with no connectivity; that is the point. */
  async queueChange(input: QueueChangeInput): Promise<QueuedChange> {
    return this.store.enqueueChange({
      id: this.options.newId(),
      entity: input.entity,
      entityId: input.entityId,
      operation: input.operation,
      localBaseVersion: input.localBaseVersion,
      clientChangeId: input.clientChangeId,
      // §3: kept for display and audit. Never sent as an input to a decision.
      clientTimestamp: this.options.now().toISOString(),
    });
  }

  async queuePhoto(input: QueuePhotoInput): Promise<QueuedPhoto> {
    return this.store.enqueuePhoto({
      id: this.options.newId(),
      ticketId: input.ticketId,
      localUri: input.localUri,
      sizeBytes: input.sizeBytes,
      mimeType: input.mimeType,
      tag: input.tag,
      clientChangeId: input.clientChangeId,
      clientTimestamp: this.options.now().toISOString(),
    });
  }

  async pendingSummary(): Promise<PendingSummary> {
    const [changes, photos, conflicts] = await Promise.all([
      this.store.listChanges(),
      this.store.listPhotos(),
      this.store.listConflicts(),
    ]);

    return {
      pendingChanges: changes.filter((change) => change.status !== 'failed').length,
      pendingPhotos: photos.filter((photo) => photo.status !== 'failed').length,
      failed:
        changes.filter((change) => change.status === 'failed').length +
        photos.filter((photo) => photo.status === 'failed').length,
      unacknowledgedConflicts: conflicts.filter((conflict) => !conflict.acknowledged).length,
    };
  }

  /**
   * Makes every waiting change and photo due now.
   *
   * The backoff paces retries while requests are failing (§4.6); the network
   * coming back, or a technician asking, is the moment it was waiting for
   * (§4 step 1). Without this a morning's work queued in a basement sat out
   * a delay of up to fifteen minutes after the signal returned (owner
   * instruction, round 2a item 0, 2026-09-29: "נשלח לבד כשתחזור הרשת"). A
   * refused item stays as it is: it waits for a person, not for a network.
   */
  async clearBackoff(): Promise<void> {
    for (const change of await this.store.listChanges()) {
      if (change.status !== 'failed' && change.nextAttemptAt !== null) {
        await this.store.updateChange(change.id, { nextAttemptAt: null });
      }
    }
    for (const photo of await this.store.listPhotos()) {
      if (photo.status !== 'failed' && photo.nextAttemptAt !== null) {
        await this.store.updatePhoto(photo.id, { nextAttemptAt: null });
      }
    }
  }

  /**
   * Sends the outbound queue, oldest first.
   *
   * An entity whose earlier change did not land blocks its own later changes
   * and nothing else: a ticket stuck on a conflict must not stop the rest of
   * the day from syncing, and its own next status change must not be applied
   * on top of a base that never existed.
   */
  async drain(): Promise<SyncReport> {
    const report: SyncReport = {
      applied: 0,
      alreadyApplied: 0,
      conflicted: 0,
      rejected: 0,
      deferred: 0,
      sessionRevoked: false,
    };

    const now = this.options.now();
    const items = await this.store.listChanges();
    const blocked = new Set<string>();

    for (const item of items) {
      const key = `${item.entity}:${item.entityId}`;

      if (item.status === 'synced') {
        await this.store.removeChange(item.id);
        continue;
      }

      // A failed item stays in the queue and visible (§8), and holds back
      // everything queued behind it for the same entity.
      if (item.status === 'failed' || blocked.has(key) || !isDue(item, now)) {
        if (item.status !== 'failed') report.deferred += 1;
        blocked.add(key);
        continue;
      }

      await this.store.updateChange(item.id, { status: 'syncing' });

      try {
        const outcome = await this.sendMergingFields(item);

        // §4.4. Later changes for this entity were made on top of this one, so
        // their base moves to the version this call produced. Without it every
        // second change in a sequence would conflict with the device's own
        // first.
        //
        // Before this change leaves the queue, not after: an app killed between
        // the two writes then relaunches with this change still queued, which
        // replays harmlessly under its idempotency key. The other order left the
        // next change on the old base with nothing to move it, and it came back
        // as a conflict with the technician's own work (§7, app closed mid-sync).
        await this.rebase(items, item, outcome.version);
        await this.store.removeChange(item.id);
        if (outcome.replayed) report.alreadyApplied += 1;
        else report.applied += 1;
      } catch (thrown: unknown) {
        const stop = await this.handleFailure(item, thrown, now, report);
        blocked.add(key);
        if (stop) {
          // No connectivity, or no session. Everything else stays pending and
          // the drain resumes from here next time (§4.6).
          report.deferred += items.length - items.indexOf(item) - 1;
          break;
        }
      }
    }

    return report;
  }

  /**
   * Sends one queued change.
   *
   * Uses the client directly rather than the resource wrappers because this is
   * the one caller that needs the envelope's meta: OFFLINE_SYNC_SPEC.md §4
   * distinguishes `applied` from `already_applied`, and that distinction only
   * exists on `meta.replayed`.
   */
  private async send(item: QueuedChange): Promise<{ version: number; replayed: boolean }> {
    const options = { idempotencyKey: item.clientChangeId };

    if (item.operation.kind === 'checklist_results') {
      /*
       * The entity id is `<visit>/<template>` rather than a row id, because
       * the row may not exist yet: the first write with no signal is the one
       * that creates it. A base version of zero says so, and the server is
       * told nothing about a version it has not issued.
       */
      const [visitId] = item.entityId.split('/');
      const response = await this.options.api.post<{ version?: number }>(
        `/visits/${String(visitId)}/checklists`,
        {
          template_id: item.operation.templateId,
          results: item.operation.results,
          completed: item.operation.completed,
          expected_version:
            item.operation.templateId !== null && item.localBaseVersion > 0
              ? item.localBaseVersion
              : null,
          client_change_id: item.clientChangeId,
          // When the marks were made on the device (round 2c part ד.8): the
          // server stamps the merged items' `marked_at` with it. Additive —
          // display only, never an input to ordering or conflict decisions.
          client_timestamp: item.clientTimestamp,
          // The preventive-maintenance row this change marks (round 2d part
          // 2): with `completed`, the server records the cycle too — and for
          // an "other" row (templateId null) that record is the whole answer.
          ...(item.operation.planRowId === undefined
            ? {}
            : { plan_row_id: item.operation.planRowId, due_date: item.operation.dueDate }),
        },
        options,
      );
      // A template-less mark answers with no instance and no version.
      return { version: response.data.version ?? 0, replayed: response.meta.replayed === true };
    }

    if (item.operation.kind === 'ticket_status') {
      const response = await this.options.api.patch<TicketSummary>(
        `/tickets/${item.entityId}/status`,
        {
          status: item.operation.status,
          incomplete_reason: item.operation.incomplete_reason,
          note: item.operation.note,
          expected_version: item.localBaseVersion,
          client_change_id: item.clientChangeId,
        },
        options,
      );
      return { version: response.data.version, replayed: response.meta.replayed === true };
    }

    const response = await this.options.api.patch<{ version: number }>(
      `/visits/${item.entityId}/status`,
      {
        status: item.operation.status,
        expected_version: item.localBaseVersion,
        client_change_id: item.clientChangeId,
      },
      options,
    );
    return { version: response.data.version, replayed: response.meta.replayed === true };
  }

  /**
   * §5's default: field-level merge where safe (`merge.ts`).
   *
   * A version conflict the merge rule says is safe — a checklist entry whose
   * items nobody else touched — is sent once more against the version the
   * server just reported, and the server merges it item by item. The new base
   * is stored first, so a retry of that second send carries the same body
   * under the same key. Anything else, including a second conflict, goes on to
   * `handleFailure` and is surfaced. Logged either way (§5: "all conflicts are
   * logged, not just resolved silently").
   */
  private async sendMergingFields(
    item: QueuedChange,
  ): Promise<{ version: number; replayed: boolean }> {
    try {
      return await this.send(item);
    } catch (thrown: unknown) {
      if (!(thrown instanceof ApiClientError) || thrown.code !== 'VERSION_CONFLICT') throw thrown;
      const mergeBase = fieldMergeBase(item, thrown.current);
      if (mergeBase === null) throw thrown;

      this.options.log?.({
        event: 'sync.merged',
        client_change_id: item.clientChangeId,
        entity: item.entity,
        entity_id: item.entityId,
        local_base_version: item.localBaseVersion,
        server_version: mergeBase,
      });
      item.localBaseVersion = mergeBase;
      await this.store.updateChange(item.id, { localBaseVersion: mergeBase });
      return await this.send(item);
    }
  }

  private async rebase(
    items: readonly QueuedChange[],
    applied: QueuedChange,
    newVersion: number,
  ): Promise<void> {
    for (const other of items) {
      if (other.id === applied.id) continue;
      if (other.entity !== applied.entity || other.entityId !== applied.entityId) continue;
      if (other.sequence < applied.sequence) continue;
      if (other.status === 'failed') continue;
      other.localBaseVersion = newVersion;
      await this.store.updateChange(other.id, { localBaseVersion: newVersion });
    }
  }

  /** Returns true when the whole drain should stop. */
  private async handleFailure(
    item: QueuedChange,
    thrown: unknown,
    now: Date,
    report: SyncReport,
  ): Promise<boolean> {
    const attempts = item.attempts + 1;

    if (!(thrown instanceof ApiClientError)) {
      // Something unexpected on the device rather than a refusal from the
      // server. Retried, because the alternative is discarding work over a bug.
      await this.store.updateChange(item.id, {
        status: 'pending',
        attempts,
        nextAttemptAt: nextAttemptAt(now, attempts, this.options.random),
        lastError: 'שגיאה בלתי צפויה בשליחת העבודה.',
      });
      report.deferred += 1;
      return false;
    }

    if (isSessionRevoked(thrown)) {
      /*
       * §7. The account was disabled, or the token was revoked, while work was
       * still queued. The queue is left exactly as it is: discarding a
       * technician's afternoon because their access changed is precisely the
       * silent data loss the spec rules out. Surfacing it for reconciliation
       * is the caller's job.
       */
      await this.store.updateChange(item.id, {
        status: 'pending',
        attempts,
        nextAttemptAt: null,
        lastError: 'החיבור למערכת פג. יש להתחבר מחדש כדי לשלוח את השינויים.',
      });
      report.sessionRevoked = true;
      report.deferred += 1;
      this.options.log?.({
        event: 'sync.session_revoked',
        client_change_id: item.clientChangeId,
        code: thrown.code,
      });
      return true;
    }

    if (thrown.code === 'VERSION_CONFLICT') {
      await this.recordConflict(item, thrown, now);
      report.conflicted += 1;
      return false;
    }

    if (isRetryable(thrown)) {
      await this.store.updateChange(item.id, {
        status: 'pending',
        attempts,
        nextAttemptAt: nextAttemptAt(now, attempts, this.options.random),
        lastError: thrown.message,
      });
      report.deferred += 1;
      // A transport failure means the next item will fail the same way.
      return thrown.code === 'NETWORK_ERROR';
    }

    // §4.3 rejected: an illegal transition, a missing photo, a permission that
    // changed. Never dropped — it becomes a visible failed item carrying the
    // server's own message, which is written to be shown to a person.
    await this.store.updateChange(item.id, {
      status: 'failed',
      attempts,
      nextAttemptAt: null,
      lastError: thrown.message,
    });
    report.rejected += 1;
    this.options.log?.({
      event: 'sync.rejected',
      client_change_id: item.clientChangeId,
      code: thrown.code,
      entity: item.entity,
      entity_id: item.entityId,
    });
    return false;
  }

  /**
   * §5. A version conflict is surfaced, never merged and never forced.
   *
   * Both hard exceptions in the spec land here. A status transition that
   * collided with the office is not something a device may decide; and a
   * financial record is never resolved automatically. So the change stops,
   * keeps its reason, and waits for a person — with the server's current state
   * beside it so they can see what they are choosing between.
   */
  private async recordConflict(
    item: QueuedChange,
    error: ApiClientError,
    now: Date,
  ): Promise<void> {
    await this.store.recordConflict({
      id: this.options.newId(),
      entity: item.entity,
      entityId: item.entityId,
      clientChangeId: item.clientChangeId,
      attemptedOperation: item.operation,
      localBaseVersion: item.localBaseVersion,
      serverState: error.current ?? null,
      detectedAt: now.toISOString(),
      acknowledged: false,
    });

    await this.store.updateChange(item.id, {
      status: 'failed',
      attempts: item.attempts + 1,
      nextAttemptAt: null,
      lastError: error.message,
    });

    this.options.log?.({
      event: 'sync.conflict',
      client_change_id: item.clientChangeId,
      entity: item.entity,
      entity_id: item.entityId,
      local_base_version: item.localBaseVersion,
    });
  }

  /**
   * §6. The photo queue, drained independently of the change queue.
   *
   * Each photo retries on its own: one image failing must not hold up the
   * next, and a ticket's status can be fully synced while its photo is still
   * on the device. The record is created before the bytes are sent, which is
   * what lets the ticket be closed at all.
   */
  async uploadPhotos(upload: PhotoUploader): Promise<PhotoReport> {
    const report: PhotoReport = { uploaded: 0, failed: 0, deferred: 0 };
    const now = this.options.now();
    const photos = await this.store.listPhotos();

    for (const photo of photos) {
      if (photo.status === 'failed' || !isDue(photo, now)) {
        if (photo.status !== 'failed') report.deferred += 1;
        continue;
      }

      try {
        await this.store.updatePhoto(photo.id, { status: 'syncing' });

        /*
         * The record is asked for on every attempt, not only the first.
         *
         * It is idempotent on the photo's client_change_id: a retry is answered
         * with the first response — the same record, the same signed upload
         * URL — and never creates a second record. Asking again is what
         * brings the upload URL back. Skipping the request when a previous
         * attempt had the id also skipped the bytes, and the confirmation
         * that followed marked a photo uploaded whose bytes never left the
         * phone; the queue entry was then removed, and the photo was lost.
         */
        const attachment = await createTicketAttachment(
          this.options.api,
          photo.ticketId,
          {
            file_name: `${photo.tag}.jpg`,
            declared_mime_type: photo.mimeType,
            file_size_bytes: photo.sizeBytes,
            tag: photo.tag,
            client_change_id: photo.clientChangeId,
          },
          { idempotencyKey: photo.clientChangeId },
        );
        const attachmentId = attachment.id;
        if (photo.attachmentId === null) {
          await this.store.updatePhoto(photo.id, { attachmentId });
        }

        if (attachment.upload_url !== null && attachment.upload_token !== null) {
          await upload({
            localUri: photo.localUri,
            mimeType: photo.mimeType,
            uploadUrl: attachment.upload_url,
            uploadToken: attachment.upload_token,
            uploadPath: attachment.upload_path,
          });
        }

        await confirmTicketAttachment(this.options.api, photo.ticketId, attachmentId);
        await this.store.removePhoto(photo.id);
        report.uploaded += 1;
      } catch (thrown: unknown) {
        const attempts = photo.attempts + 1;
        const retryable = !(thrown instanceof ApiClientError) || isRetryable(thrown);

        await this.store.updatePhoto(photo.id, {
          status: retryable ? 'pending' : 'failed',
          attempts,
          nextAttemptAt: retryable ? nextAttemptAt(now, attempts, this.options.random) : null,
          lastError:
            thrown instanceof ApiClientError
              ? thrown.message
              : 'ההעלאה נכשלה. תנוסה שוב מאוחר יותר.',
        });

        if (retryable) report.deferred += 1;
        else report.failed += 1;
      }
    }

    return report;
  }

  /**
   * Registers the record of every queued photo that has none yet — the small
   * request, not the bytes — so it is on the server before the change queue
   * is sent.
   *
   * STATE_MACHINES.md §1 lets a ticket reach `done` only with an "after"
   * photo, and the server counts the attachment record, not the upload. A
   * technician who photographed and closed a job with no signal queued both;
   * sent in queue order, the `done` reached the server before the record and
   * was refused, a permanent failed item for work that was done correctly.
   * §6 keeps the bytes off the status path; the record is small and is not.
   *
   * The same request, with the same idempotency key, as `uploadPhotos` sends,
   * so that pass is answered with this record rather than making a second.
   * Anything that fails here is left to `uploadPhotos`, which owns the retry,
   * the backoff and the message. `unreachable` says a request never got an
   * answer, so a `done` behind it should wait for the next pass rather than be
   * sent to be refused.
   */
  async registerPhotos(): Promise<{ registered: number; unreachable: boolean }> {
    let registered = 0;

    for (const photo of await this.store.listPhotos()) {
      if (photo.attachmentId !== null || photo.status === 'failed') continue;
      try {
        const attachment = await createTicketAttachment(
          this.options.api,
          photo.ticketId,
          {
            file_name: `${photo.tag}.jpg`,
            declared_mime_type: photo.mimeType,
            file_size_bytes: photo.sizeBytes,
            tag: photo.tag,
            client_change_id: photo.clientChangeId,
          },
          { idempotencyKey: photo.clientChangeId },
        );
        await this.store.updatePhoto(photo.id, { attachmentId: attachment.id });
        registered += 1;
      } catch (thrown: unknown) {
        if (thrown instanceof ApiClientError && thrown.code === 'NETWORK_ERROR') {
          return { registered, unreachable: true };
        }
      }
    }

    return { registered, unreachable: false };
  }

  /** The dates the cache covers: today plus the next two (§2). */
  windowDates(): string[] {
    const today = businessDate(this.options.now());
    return Array.from({ length: OFFLINE_ROLLING_WINDOW_DAYS }, (_, offset) =>
      addDaysToIsoDate(today, offset),
    );
  }

  /**
   * §4.7. Refreshes the local cache once the outbound queue has drained.
   *
   * After the queue, not before: pulling first would overwrite the local copy
   * of a record whose change has not been sent yet, and the technician would
   * watch their own work disappear.
   */
  async pullWindow(employeeId: string): Promise<{ days: number; fullySynced: boolean }> {
    const summary = await this.pendingSummary();
    const fullySynced = summary.pendingChanges === 0 && summary.failed === 0;
    const fetchedAt = this.options.now().toISOString();
    let days = 0;

    for (const date of this.windowDates()) {
      const payload = await getTechnicianDay(this.options.api, employeeId, date);
      await this.store.putDay({
        date,
        payload,
        fetchedAt,
        // §2 starts the retention clock only once a day is confirmed synced.
        fullySyncedAt: fullySynced ? fetchedAt : null,
      });
      days += 1;
    }

    return { days, fullySynced };
  }

  /**
   * §2. Drops a cached day 48 hours after it has passed, once it is confirmed
   * synced.
   *
   * A day with work still queued is kept however old it is: the queue refers to
   * records the technician may need to see, and purging their context would
   * leave them with a failed item and no idea what it was.
   */
  async purgeExpiredDays(): Promise<number> {
    const now = this.options.now();
    const cutoff = now.getTime() - RETENTION_AFTER_DAY_MS;
    let purged = 0;

    for (const day of await this.store.listDays()) {
      if (day.fullySyncedAt === null) continue;
      // A cached day is a business day, so it ends at midnight in Jerusalem —
      // three hours before UTC midnight in summer, two in winter. Measuring
      // from UTC midnight kept every day up to three hours past its 48 hours
      // (QA low finding 7).
      if (!isValidIsoDate(day.date)) continue;
      const dayEnded = businessLocalToInstant(addDaysToIsoDate(day.date, 1)).getTime();
      if (dayEnded > cutoff) continue;
      await this.store.removeDay(day.date);
      purged += 1;
    }

    return purged;
  }

  /**
   * §2/§7. Everything local, gone — unsent work included. For an explicit
   * discard; a session ending goes through `disposeOnSessionEnd` instead.
   */
  async wipe(): Promise<void> {
    await this.store.clearAll();
  }
}

const RETENTION_AFTER_DAY_MS = 48 * 60 * 60 * 1000;
