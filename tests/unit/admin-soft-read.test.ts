import { describe, expect, it } from 'vitest';

import { softRead } from '../../apps/admin-web/src/lib/soft-read.ts';

/**
 * A read whose refusal costs one section rather than the whole screen.
 *
 * The ticket list and the CRM home used to read everything in one
 * `Promise.all` with one catch around it, so a refusal of the site list —
 * a join for the names — replaced the tickets with an error panel. Each read
 * is now softened the way the dashboard's always were.
 */
describe('softRead', () => {
  it('hands back the value and no error when the read succeeds', async () => {
    await expect(softRead(() => Promise.resolve({ items: [1, 2] }))).resolves.toEqual({
      value: { items: [1, 2] },
      error: null,
    });
  });

  it('turns a rejection into a null value and keeps the reason beside it', async () => {
    const refused = new Error('FORBIDDEN');
    await expect(softRead(() => Promise.reject(refused))).resolves.toEqual({
      value: null,
      error: refused,
    });
  });

  it('catches a throw from the read itself, not only a rejected promise', async () => {
    const result = await softRead<number>(() => {
      throw new Error('thrown before a promise existed');
    });
    expect(result.value).toBeNull();
    expect(result.error).toBeInstanceOf(Error);
  });

  it('lets the other reads in a Promise.all stand when one is refused', async () => {
    const [tickets, sites] = await Promise.all([
      softRead(() => Promise.resolve(['a ticket'])),
      softRead(() => Promise.reject(new Error('FORBIDDEN'))),
    ]);
    expect(tickets.value).toEqual(['a ticket']);
    expect(sites.value).toBeNull();
  });
});
