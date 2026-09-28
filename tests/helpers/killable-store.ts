import type { LocalStore } from '@argaman/offline-core';

/**
 * A local store whose process can be killed at an exact point.
 *
 * OFFLINE_SYNC_SPEC.md §7: "Technician closes the app before sync completes —
 * outbound queue persists on disk; resumes automatically next app open." The
 * interesting kills are the ones between two writes the engine makes for one
 * change — after the server committed and before the queue was told, or after
 * one queue row moved and before the next did — and a force-quit button cannot
 * aim at those. This can.
 *
 * `disk` is what survives: whatever the wrapped store holds when the process
 * dies is exactly what the next launch finds. A kill lands either just before
 * a write (it never reaches the disk) or just after it (it did); from then on
 * every call rejects, so nothing the dying engine tries afterwards reaches the
 * disk either.
 */

export class ProcessKilled extends Error {
  constructor() {
    super('the app was killed here');
    this.name = 'ProcessKilled';
  }
}

type StoreMethod = keyof LocalStore;

/** The calls that change what is on disk. Reads are not places a kill can lose anything. */
const WRITES: readonly StoreMethod[] = [
  'enqueueChange',
  'updateChange',
  'removeChange',
  'enqueuePhoto',
  'updatePhoto',
  'removePhoto',
  'putDay',
  'removeDay',
  'putRecord',
  'removeRecord',
  'recordConflict',
  'acknowledgeConflict',
  'clearAll',
  'clearCachedData',
];

export interface KillableStore {
  /** The store to hand the engine that is about to die. */
  store: LocalStore;
  /** What the next launch opens: the same rows, untouched by the kill. */
  disk: LocalStore;
  /**
   * Dies at the `nth` write (1-based) from now, either before it lands or
   * just after. Null disarms it.
   */
  killAtWrite: (kill: { nth: number; landed: boolean } | null) => void;
  /** Dies around the first call to `method` for which `when` holds. */
  killAt: (
    method: StoreMethod,
    kill: { landed: boolean; when?: (...args: unknown[]) => boolean },
  ) => void;
  /** Writes performed so far, in order, as `method` names. */
  writes: StoreMethod[];
  killed: () => boolean;
}

export function killableStore(disk: LocalStore): KillableStore {
  let dead = false;
  let trigger: {
    matches: (method: StoreMethod, args: unknown[]) => boolean;
    landed: boolean;
  } | null = null;
  const writes: StoreMethod[] = [];

  const store = Object.fromEntries(
    (Object.keys(disk) as StoreMethod[]).map((method) => [
      method,
      async (...args: unknown[]) => {
        if (dead) throw new ProcessKilled();
        const isWrite = WRITES.includes(method);
        if (isWrite) writes.push(method);
        const fire = trigger !== null && isWrite && trigger.matches(method, args);

        if (fire && trigger?.landed === false) {
          dead = true;
          throw new ProcessKilled();
        }
        const call = disk[method] as (...params: unknown[]) => Promise<unknown>;
        const result = await call(...args);
        if (fire) {
          dead = true;
          throw new ProcessKilled();
        }
        return result;
      },
    ]),
  ) as unknown as LocalStore;

  return {
    store,
    disk,
    writes,
    killAtWrite: (kill) => {
      if (kill === null) {
        trigger = null;
        return;
      }
      const target = writes.length + kill.nth;
      trigger = { matches: () => writes.length === target, landed: kill.landed };
    },
    killAt: (method, kill) => {
      const when = kill.when ?? (() => true);
      let fired = false;
      trigger = {
        matches: (called, args) => {
          if (fired || called !== method || !when(...args)) return false;
          fired = true;
          return true;
        },
        landed: kill.landed,
      };
    },
    killed: () => dead,
  };
}
