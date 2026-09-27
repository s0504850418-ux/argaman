import type { LocalStore } from './store.ts';
import type { ConflictRecord } from './types.ts';

/**
 * What a person decides about a change the server refused
 * (OFFLINE_SYNC_SPEC.md §5 and §8).
 *
 * §5 surfaces a conflict rather than resolving it — "your update was not
 * applied" — and §8 gives the technician retry controls. The two decisions
 * here are what those controls do, kept out of the screen so the offline
 * suite can drive them against the real server:
 *
 *   * **Keep it** ("נסו שוב"). For a refusal that was not a conflict, the
 *     change goes back as it was. For a conflict, it goes back against the
 *     version the technician was shown — the server state that travelled with
 *     the refusal. Sending it against the old base again was the same conflict
 *     for ever: the retry could never succeed. Against the version they have
 *     now seen, the server judges the change afresh — applied if it is legal
 *     from there, refused with its reason if not. Never silently: the person
 *     chose it with the other side in front of them.
 *   * **Drop it** ("ביטול השינוי"). The change leaves the queue.
 *
 * Either way the conflict has been seen and decided on, so it is acknowledged:
 * it stays in the log (§5, "all conflicts are logged"), and it stops asking for
 * attention — in the banner, in the sign-out count, and in what is handed to
 * the office when someone else signs in on the phone. Left unacknowledged, a
 * dropped change's conflict went to the office as unsent work the technician
 * had explicitly discarded.
 */

export async function keepChange(store: LocalStore, changeId: string): Promise<void> {
  const change = (await store.listChanges()).find((candidate) => candidate.id === changeId);
  if (change === undefined) return;

  const conflicts = await openConflictsOf(store, change.clientChangeId);
  const shown = conflicts.at(-1);
  const shownVersion = shown === undefined ? null : versionOf(shown.serverState);

  await store.updateChange(changeId, {
    status: 'pending',
    attempts: 0,
    nextAttemptAt: null,
    lastError: null,
    ...(shownVersion === null ? {} : { localBaseVersion: shownVersion }),
  });
  for (const conflict of conflicts) await store.acknowledgeConflict(conflict.id);
}

export async function dropChange(store: LocalStore, changeId: string): Promise<void> {
  const change = (await store.listChanges()).find((candidate) => candidate.id === changeId);
  if (change === undefined) return;

  for (const conflict of await openConflictsOf(store, change.clientChangeId)) {
    await store.acknowledgeConflict(conflict.id);
  }
  await store.removeChange(changeId);
}

/** This change's conflicts not yet decided on, oldest first. */
async function openConflictsOf(
  store: LocalStore,
  clientChangeId: string,
): Promise<ConflictRecord[]> {
  return (await store.listConflicts())
    .filter((conflict) => conflict.clientChangeId === clientChangeId && !conflict.acknowledged)
    .sort((left, right) => (left.detectedAt < right.detectedAt ? -1 : 1));
}

function versionOf(state: unknown): number | null {
  if (typeof state !== 'object' || state === null) return null;
  const version = (state as { version?: unknown }).version;
  return typeof version === 'number' && Number.isInteger(version) && version >= 1 ? version : null;
}
