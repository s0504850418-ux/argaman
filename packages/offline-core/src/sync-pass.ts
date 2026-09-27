import type { PhotoUploader, SyncEngine } from './sync.ts';
import type { PhotoReport, SyncReport } from './types.ts';

/**
 * One sync pass, in the order the app runs it — here rather than in the app
 * so the offline suite runs the same order against the real server.
 *
 *   1. **The photos' records** (`registerPhotos`): small requests, so the
 *      server holds a photo before a `done` that depends on it arrives
 *      (STATE_MACHINES.md §1). If one of them never got an answer, the change
 *      queue waits for the next pass: sending a `done` whose photo the server
 *      may not have would get it refused, and a refusal is permanent where a
 *      wait is not. The engine's own drain stops at a transport failure for
 *      the same reason.
 *   2. **The change queue** (`drain`), oldest first (OFFLINE_SYNC_SPEC.md §4).
 *   3. **The photos' bytes** (`uploadPhotos`), last and apart, so a slow image
 *      never holds up a status change (§6).
 *
 * The cache refresh (§4.7) follows in the app, after the pass.
 */
export async function runSyncPass(
  engine: SyncEngine,
  upload: PhotoUploader,
): Promise<{ changes: SyncReport; photos: PhotoReport }> {
  const registration = await engine.registerPhotos();

  const changes = registration.unreachable ? await waitingReport(engine) : await engine.drain();

  const photos = await engine.uploadPhotos(upload);
  return { changes, photos };
}

/** The report of a drain that did not run: everything still queued is deferred. */
async function waitingReport(engine: SyncEngine): Promise<SyncReport> {
  const summary = await engine.pendingSummary();
  return {
    applied: 0,
    alreadyApplied: 0,
    conflicted: 0,
    rejected: 0,
    deferred: summary.pendingChanges,
    sessionRevoked: false,
  };
}
