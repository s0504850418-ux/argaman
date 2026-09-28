/**
 * Dispatching now, rather than on the next scheduled run.
 *
 * Owner instruction, round 2a item 1 (2026-09-29): a notification goes out
 * within seconds of the act that queued it, not up to five minutes later when
 * pg_cron next calls the delivery job. The job stays as the safety net — it
 * sends whatever this missed: a delivery whose kick landed on an isolate that
 * was shut down, a retry whose time has come, an SOS reminder the job itself
 * queues.
 *
 * A kick starts a dispatch in the background. Kicks are coalesced, so a burst
 * of requests costs one or two runs rather than one each:
 *
 *   * at most one run is in flight;
 *   * a kick during a run queues exactly one more, however many arrive. The
 *     follow-up is not optional: the running dispatch may already have
 *     claimed its batch before the kicking request's deliveries committed,
 *     and without a second pass they would wait for the job.
 *
 * Nothing here may fail a request. A run that throws is reported through
 * `onError` and swallowed, and the next kick starts afresh. Concurrent runs
 * in other isolates are safe for the same reason two scheduled runs are: the
 * dispatcher claims with `for update skip locked` and a lease.
 *
 * The runtime-neutral half. The Edge Function wires a kicker to the same
 * adapters and delivery mode the job uses, and hands the promise `kick`
 * returns to `EdgeRuntime.waitUntil`, so the isolate is kept alive until the
 * sends are done (supabase/functions/api/index.ts).
 */

export interface DispatchKicker {
  /**
   * Starts a run, or queues one behind the run in flight. Never rejects.
   *
   * Resolves when the work this kick asked for is done — the run it started,
   * or the follow-up it queued — so a runtime can keep itself alive for
   * exactly that long.
   */
  kick: () => Promise<void>;
  /** Resolves once nothing is running or queued. For tests and shutdown. */
  idle: () => Promise<void>;
}

export function createDispatchKicker(
  run: () => Promise<unknown>,
  options: { onError?: (error: unknown) => void } = {},
): DispatchKicker {
  let inFlight: Promise<void> | null = null;
  let again = false;

  const drain = async (): Promise<void> => {
    // Yield first, so `inFlight` is set before anything below can clear it —
    // a run that threw synchronously would otherwise reach the `finally`
    // before `kick` had stored the promise, and leave it stored for ever.
    // A kick that arrives in this gap joins the run: it has not claimed yet.
    await Promise.resolve();
    try {
      do {
        again = false;
        try {
          await run();
        } catch (error) {
          try {
            options.onError?.(error);
          } catch {
            // A reporter that fails must not take the loop, or the next kick,
            // down with it.
          }
        }
      } while (again);
    } finally {
      inFlight = null;
    }
  };

  return {
    kick: () => {
      if (inFlight !== null) {
        again = true;
        return inFlight;
      }
      inFlight = drain();
      return inFlight;
    },
    idle: () => inFlight ?? Promise.resolve(),
  };
}
