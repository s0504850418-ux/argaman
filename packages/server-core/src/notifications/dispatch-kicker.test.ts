import { describe, expect, it } from 'vitest';

import { createDispatchKicker } from './dispatch-kicker.ts';

/**
 * The immediate-dispatch kicker (owner instruction, round 2a item 1,
 * 2026-09-29), with a hand-driven run in place of the dispatcher.
 *
 * What matters: one run at a time; a burst of kicks during a run costs
 * exactly one more run, never zero (the running dispatch may have claimed
 * before the kicking request committed) and never one per kick; a failing run
 * is reported, never thrown at the request, and does not wedge the next kick.
 */

interface Gate {
  release: () => void;
  fail: (error: Error) => void;
}

/** A run that waits until the test lets it finish, and counts itself. */
function manualRuns() {
  const gates: Gate[] = [];
  let running = 0;
  let mostAtOnce = 0;
  const run = () => {
    running += 1;
    mostAtOnce = Math.max(mostAtOnce, running);
    return new Promise<void>((resolve, reject) => {
      gates.push({
        release: () => {
          running -= 1;
          resolve();
        },
        fail: (error) => {
          running -= 1;
          reject(error);
        },
      });
    });
  };
  return {
    run,
    gates,
    started: () => gates.length,
    mostAtOnce: () => mostAtOnce,
  };
}

/** Lets every queued microtask and the next macrotask run. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('createDispatchKicker', () => {
  it('runs once for a kick, and the kick resolves when the run is done', async () => {
    const runs = manualRuns();
    const kicker = createDispatchKicker(runs.run);

    let finished = false;
    const kicked = kicker.kick().then(() => {
      finished = true;
    });
    await settle();
    expect(runs.started()).toBe(1);
    expect(finished).toBe(false);

    runs.gates[0]!.release();
    await kicked;
    expect(finished).toBe(true);
    expect(runs.started()).toBe(1);
  });

  it('turns a burst of kicks during a run into exactly one more run, one at a time', async () => {
    const runs = manualRuns();
    const kicker = createDispatchKicker(runs.run);

    const first = kicker.kick();
    await settle();
    const burst = [kicker.kick(), kicker.kick(), kicker.kick()];
    await settle();
    // Still the one run: the follow-up waits for it.
    expect(runs.started()).toBe(1);

    runs.gates[0]!.release();
    await settle();
    expect(runs.started()).toBe(2);

    runs.gates[1]!.release();
    await Promise.all([first, ...burst]);
    expect(runs.started()).toBe(2);
    expect(runs.mostAtOnce()).toBe(1);
  });

  it('queues another run for a kick that arrives during the follow-up', async () => {
    const runs = manualRuns();
    const kicker = createDispatchKicker(runs.run);

    void kicker.kick();
    await settle();
    void kicker.kick();
    runs.gates[0]!.release();
    await settle();
    expect(runs.started()).toBe(2);

    const late = kicker.kick();
    runs.gates[1]!.release();
    await settle();
    expect(runs.started()).toBe(3);

    runs.gates[2]!.release();
    await late;
    await kicker.idle();
    expect(runs.started()).toBe(3);
    expect(runs.mostAtOnce()).toBe(1);
  });

  it('reports a failed run instead of rejecting, and runs again on the next kick', async () => {
    const runs = manualRuns();
    const reported: unknown[] = [];
    const kicker = createDispatchKicker(runs.run, { onError: (error) => reported.push(error) });

    const failing = kicker.kick();
    await settle();
    runs.gates[0]!.fail(new Error('the database went away'));
    await expect(failing).resolves.toBeUndefined();
    expect(reported).toHaveLength(1);
    expect((reported[0] as Error).message).toBe('the database went away');

    const next = kicker.kick();
    await settle();
    expect(runs.started()).toBe(2);
    runs.gates[1]!.release();
    await expect(next).resolves.toBeUndefined();
  });

  it('is not wedged by a run that throws before it returns a promise, or by a failing reporter', async () => {
    let calls = 0;
    const kicker = createDispatchKicker(
      () => {
        calls += 1;
        throw new Error('synchronous failure');
      },
      {
        onError: () => {
          throw new Error('the reporter is down too');
        },
      },
    );

    await expect(kicker.kick()).resolves.toBeUndefined();
    await expect(kicker.kick()).resolves.toBeUndefined();
    expect(calls).toBe(2);
    await expect(kicker.idle()).resolves.toBeUndefined();
  });

  it('is idle when nothing was kicked', async () => {
    const runs = manualRuns();
    const kicker = createDispatchKicker(runs.run);
    await expect(kicker.idle()).resolves.toBeUndefined();
    expect(runs.started()).toBe(0);
  });
});
