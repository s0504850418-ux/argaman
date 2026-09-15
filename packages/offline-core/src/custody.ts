import type { OfflineReconciliationItemInput } from '@argaman/api-client';

import type { LocalStore } from './store.ts';
import type { ConflictRecord, QueuedChange, QueuedPhoto } from './types.ts';

/**
 * Who keeps a technician's unsent work when their session ends
 * (OFFLINE_SYNC_SPEC.md §7, QA finding M5).
 *
 * The rule the spec states, and every function here serves: **unsynced work is
 * never silently discarded.** Before this file, signing out, a revoked session
 * and a different person signing in on the same phone all wiped the queue.
 *
 *   * **A session ends** (sign-out, a revoked token, a disabled account, a role
 *     that is no longer a field role): the cached days — customers' addresses
 *     and job notes, which §2 says leave with the person — are removed; the
 *     unsent changes, photos and unresolved conflicts stay, sealed in that
 *     person's own encrypted database. Only an explicit choice to discard them
 *     removes them.
 *   * **The same person signs in again**: their database opens as they left it
 *     and the queue resumes, with their new session.
 *   * **Somebody else signs in on the phone**: that person's database is a
 *     different file, so nothing of the first person's is shown to them. With
 *     a valid session, the sealed work is handed to the office queue for manual
 *     reconciliation, and only once the server has it is it removed from the
 *     device.
 *
 * No React and no native module: the app supplies the ports, and the offline
 * suite drives the same functions against the real API.
 */

export interface UnsentWork {
  changes: QueuedChange[];
  photos: QueuedPhoto[];
  /** A change the server refused as stale, not yet seen by the technician. */
  conflicts: ConflictRecord[];
}

export async function readUnsentWork(store: LocalStore): Promise<UnsentWork> {
  const [changes, photos, conflicts] = await Promise.all([
    store.listChanges(),
    store.listPhotos(),
    store.listConflicts(),
  ]);
  return {
    // The queue lists what has not synced, failed items included; a synced
    // change is removed from it rather than kept with a status.
    changes: changes.filter((change) => change.status !== 'synced'),
    photos: photos.filter((photo) => photo.status !== 'synced'),
    conflicts: conflicts.filter((conflict) => !conflict.acknowledged),
  };
}

export function countUnsent(work: UnsentWork): number {
  return work.changes.length + work.photos.length + work.conflicts.length;
}

export type SessionEndDisposal = 'wiped' | 'sealed';

/**
 * What a session ending does to the store.
 *
 * Wiped only when there is nothing unsent, or when the person explicitly chose
 * to discard it. Otherwise sealed: the cache goes, the work stays.
 */
export async function disposeOnSessionEnd(
  store: LocalStore,
  options: { discardUnsent: boolean },
): Promise<{ disposal: SessionEndDisposal; unsent: number }> {
  const unsent = countUnsent(await readUnsentWork(store));
  if (options.discardUnsent || unsent === 0) {
    await store.clearAll();
    return { disposal: 'wiped', unsent };
  }
  await store.clearCachedData();
  return { disposal: 'sealed', unsent };
}

export type SignOutDecision =
  | { kind: 'sign_out' }
  /** Something is still on the phone: say so, and let the person choose. */
  | { kind: 'choose'; unsent: number };

export function decideSignOut(unsent: number): SignOutDecision {
  return unsent === 0 ? { kind: 'sign_out' } : { kind: 'choose', unsent };
}

/** What the sign-out dialog says when work is still on the phone. */
export function unsentSignOutWarning(unsent: number): string {
  return (
    `יש ${String(unsent)} פריטים שטרם נשלחו. אפשר לצאת ולשמור אותם מוצפנים במכשיר: ` +
    'הם יישלחו כשתתחברו שוב, ואם מישהו אחר יתחבר במכשיר הזה הם יועברו למשרד לטיפול. ' +
    'אפשר גם למחוק אותם — אז הם לא יגיעו לאף אחד.'
  );
}

/** The second question before an explicit discard. */
export function discardConfirmation(unsent: number): string {
  return `${String(unsent)} פריטים יימחקו מהמכשיר לצמיתות ולא יגיעו למשרד. למחוק ולצאת?`;
}

/**
 * The sealed work as office-queue items.
 *
 * The device's own record of each item, minus the local file path of a photo,
 * which means nothing off the phone. A photo's bytes are not sent: the office
 * is told a photo exists and was never uploaded.
 */
export function toReconciliationItems(work: UnsentWork): OfflineReconciliationItemInput[] {
  const changes = work.changes.map((change) => ({
    kind: 'change' as const,
    client_change_id: change.clientChangeId,
    entity: change.entity,
    entity_id: change.entityId,
    payload: {
      operation: change.operation,
      localBaseVersion: change.localBaseVersion,
      sequence: change.sequence,
      status: change.status,
      attempts: change.attempts,
    },
    client_timestamp: change.clientTimestamp,
    last_error: change.lastError,
  }));

  const photos = work.photos.map((photo) => ({
    kind: 'photo' as const,
    client_change_id: photo.clientChangeId,
    entity: 'ticket_attachment',
    entity_id: photo.ticketId,
    payload: {
      ticketId: photo.ticketId,
      tag: photo.tag,
      mimeType: photo.mimeType,
      sizeBytes: photo.sizeBytes,
      attachmentId: photo.attachmentId,
      status: photo.status,
    },
    client_timestamp: photo.clientTimestamp,
    last_error: photo.lastError,
  }));

  // A conflict whose change id is still queued is already in the list above.
  const queued = new Set(work.changes.map((change) => change.clientChangeId));
  const conflicts = work.conflicts
    .filter((conflict) => !queued.has(conflict.clientChangeId))
    .map((conflict) => ({
      kind: 'change' as const,
      client_change_id: conflict.clientChangeId,
      entity: conflict.entity,
      entity_id: conflict.entityId,
      payload: {
        operation: conflict.attemptedOperation,
        localBaseVersion: conflict.localBaseVersion,
        conflict: true,
      },
      client_timestamp: conflict.detectedAt,
      last_error: 'השינוי לא הוחל: הרשומה עודכנה במקום אחר בזמן שהמכשיר היה מנותק.',
    }));

  return [...changes, ...photos, ...conflicts];
}

export interface HandOffPorts {
  /** The person signed in now, with a session the server has accepted. */
  currentAuthUserId: string;
  /** Everyone whose sealed database is on this phone. */
  owners: () => Promise<string[]>;
  /** Opens a person's database. Must refuse, not degrade, when it cannot. */
  open: (ownerAuthUserId: string) => Promise<{ store: LocalStore; close: () => Promise<void> }>;
  /** Sends one batch to the office queue. Throws when the server did not take it. */
  submit: (ownerAuthUserId: string, items: OfflineReconciliationItemInput[]) => Promise<void>;
  /** Removes a person's database file and their entry, once it holds nothing. */
  forget: (ownerAuthUserId: string) => Promise<void>;
  batchSize?: number;
}

export interface HandOffReport {
  handedOver: { ownerAuthUserId: string; items: number }[];
  /** Kept on the phone, to try again: nothing is removed that the server did not take. */
  kept: { ownerAuthUserId: string; reason: string }[];
}

/**
 * Hands every other person's sealed work to the office queue.
 *
 * Order is the safety: submit everything, and only then clear and forget. A
 * failure anywhere keeps the work on the phone for the next attempt; a retry
 * after a submit that did land creates nothing new, because the queue is
 * unique per owner and device change id.
 */
export async function handOffOtherOwnersWork(ports: HandOffPorts): Promise<HandOffReport> {
  const report: HandOffReport = { handedOver: [], kept: [] };
  const batchSize = ports.batchSize ?? 200;

  for (const owner of await ports.owners()) {
    if (owner === ports.currentAuthUserId) continue;

    let handle: { store: LocalStore; close: () => Promise<void> };
    try {
      handle = await ports.open(owner);
    } catch (error: unknown) {
      report.kept.push({ ownerAuthUserId: owner, reason: describe(error) });
      continue;
    }

    let items = 0;
    try {
      const work = toReconciliationItems(await readUnsentWork(handle.store));
      for (let start = 0; start < work.length; start += batchSize) {
        await ports.submit(owner, work.slice(start, start + batchSize));
      }
      items = work.length;
      await handle.store.clearAll();
    } catch (error: unknown) {
      report.kept.push({ ownerAuthUserId: owner, reason: describe(error) });
      await handle.close().catch(() => undefined);
      continue;
    }

    await handle.close().catch(() => undefined);
    await ports.forget(owner);
    report.handedOver.push({ ownerAuthUserId: owner, items });
  }

  return report;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
