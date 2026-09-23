import { useCallback, useState } from 'react';

import { listSites } from '@argaman/api-client';
import type { ApiClient, SiteSummary } from '@argaman/api-client';
import { displayMessage, errorReference, useAsync } from '@argaman/mobile-core';
import type { AsyncState } from '@argaman/mobile-core';

/**
 * What every owner screen on the phone shares.
 *
 * The web pages each carry a server action that calls one api-client function
 * and reports its failure; on the phone that is `useAction`, which runs one
 * request, holds the busy flag and the message, and never lets a screen forget
 * to show a refusal. Site pickers are needed on most forms, so the site list
 * is read once per screen through `useSites`.
 */

export interface ActionState {
  busy: boolean;
  error: string | null;
  reference: string | null;
  /** Set after a success, for the one-line confirmation the web shows. */
  done: string | null;
  /** Runs one request. A string the work resolves to becomes the confirmation line. */
  run: (work: () => Promise<string | void>, doneMessage?: string) => void;
  clear: () => void;
}

export function useAction(): ActionState {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const run = useCallback((work: () => Promise<string | void>, doneMessage = 'הפעולה בוצעה.') => {
    setBusy(true);
    setError(null);
    setReference(null);
    setDone(null);
    work()
      .then((message) => {
        setDone(typeof message === 'string' ? message : doneMessage);
      })
      .catch((thrown: unknown) => {
        setError(displayMessage(thrown));
        setReference(errorReference(thrown));
      })
      .finally(() => {
        setBusy(false);
      });
  }, []);

  const clear = useCallback(() => {
    setError(null);
    setReference(null);
    setDone(null);
  }, []);

  return { busy, error, reference, done, run, clear };
}

/** The largest page the list endpoints allow; the same floor the web dashboard reports. */
export const PAGE_LIMIT = 200;

/**
 * The paging hook lives in mobile-core (`packages/mobile-core/src/paging.ts`)
 * because the customer and the field surfaces page their lists the same
 * way; it is re-exported here so the owner's screens read it beside
 * `useAction` and `useSites`.
 */
export { usePagedList } from '@argaman/mobile-core';
export type { PageLike, PagedState } from '@argaman/mobile-core';

/** `customer · site`, as the web's pickers and headings read. */
export function siteLabel(site: Pick<SiteSummary, 'customer_name' | 'name'>): string {
  return `${site.customer_name} · ${site.name}`;
}

/** Every site the caller may see, for pickers and for naming a site id. Refusals become an empty list. */
export function useSites(api: ApiClient): AsyncState<SiteSummary[]> {
  const load = useCallback(
    () => listSites(api, { limit: PAGE_LIMIT }).then((page) => page.items),
    [api],
  );
  return useAsync(load, [api]);
}

/** A site's name from a list, or a dash the way the web's `orDash` reads. */
export function siteNameFrom(sites: readonly SiteSummary[] | null, siteId: string): string {
  const site = sites?.find((candidate) => candidate.id === siteId);
  return site === undefined ? '—' : siteLabel(site);
}

/** An empty string means "not set": the web's optional fields behave the same way. */
export function optional(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** A page's floor count, marked `+` when the page came back full, as the web dashboard does. */
export function pageCount(
  items: readonly unknown[],
  nextCursor: string | null | undefined,
): string {
  const size = String(items.length);
  return nextCursor == null ? size : `${size}+`;
}

export function orDash(value: string | null | undefined): string {
  return value == null || value === '' ? '—' : value;
}
