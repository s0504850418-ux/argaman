import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { displayMessage, errorReference } from './errors.ts';

/**
 * A cursor-paginated list, read page by page as the person asks for more.
 *
 * Every list endpoint answers one page and a cursor (API_CONTRACTS.md §6).
 * The web's list screens carry a "next page" link on that cursor; a phone
 * accumulates the pages under one scroll instead, and this is the one place
 * that does it. Until 2026-09-23 the phone's lists read a page and stopped —
 * fifty tickets and a note that there were more — which is a list cut short
 * with a caption. `tests/integration/performance-budgets.test.ts` now holds
 * every screen that reads a paginated endpoint to this hook, or to a stated
 * reason one page is the whole answer.
 *
 * The dependencies are the filters: any change starts again from the first
 * page, and a page arriving for a filter that has since changed is dropped,
 * not shown. A later page that fails leaves the pages already read on
 * screen and says what happened under them.
 */

/**
 * One page, whichever way the client shapes it: most list functions answer
 * `{ items, meta: { next_cursor } }`; a few carry the cursor beside the items
 * (`listSiteCharges`, `listNotifications`).
 */
export interface PageLike<T> {
  items: T[];
  next_cursor?: string | null | undefined;
  meta?: { next_cursor?: string | null | undefined } | undefined;
}

function cursorOf(page: PageLike<unknown>): string | null {
  return page.meta?.next_cursor ?? page.next_cursor ?? null;
}

export interface PagedState<T, P = PageLike<T>> {
  /** Every page read so far, in order. */
  items: T[];
  /**
   * The first page as the endpoint answered it, for what a page carries
   * beside its rows — a site's outstanding balance, an inbox's unread count.
   */
  first: P | null;
  /** The first page is in flight; nothing is shown yet. */
  loading: boolean;
  error: string | null;
  errorReference: string | null;
  /** The original throw of a failed first page, so a caller can branch on it. */
  cause: unknown;
  /** The server said there is a next page. */
  hasMore: boolean;
  loadingMore: boolean;
  /** A later page failed; the pages already read stay on screen. */
  moreError: string | null;
  loadMore: () => void;
  /** Starts again from the first page. */
  reload: () => void;
}

/** The row type of a page: what a screen renders. */
export type PageItem<P> = P extends PageLike<infer T> ? T : never;

export function usePagedList<P extends PageLike<unknown>>(
  load: (cursor: string | null) => Promise<P>,
  deps: readonly unknown[],
): PagedState<PageItem<P>, P> {
  type T = PageItem<P>;
  const [pages, setPages] = useState<T[][]>([]);
  const [first, setFirst] = useState<P | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [cause, setCause] = useState<unknown>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Only the newest first-page request may write to state, and a "more"
  // request belongs to the first page it continues.
  const generation = useRef(0);
  const mounted = useRef(true);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    generation.current += 1;
    const current = generation.current;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    setReference(null);
    setCause(null);
    setMoreError(null);
    setPages([]);
    setFirst(null);
    setCursor(null);

    loadRef.current(null).then(
      (page) => {
        if (!mounted.current || current !== generation.current) return;
        setPages([page.items as T[]]);
        setFirst(page);
        setCursor(cursorOf(page));
        setLoading(false);
      },
      (thrown: unknown) => {
        if (!mounted.current || current !== generation.current) return;
        setError(displayMessage(thrown));
        setReference(errorReference(thrown));
        setCause(thrown);
        setLoading(false);
      },
    );
    // The caller owns the dependency list, as with useAsync; the reload
    // counter is appended so a retry re-runs an otherwise unchanged query.
  }, [...deps, attempt]);

  const loadMore = useCallback(() => {
    if (cursor === null || loadingMore) return;
    const current = generation.current;
    setLoadingMore(true);
    setMoreError(null);
    loadRef.current(cursor).then(
      (page) => {
        if (!mounted.current || current !== generation.current) return;
        setPages((previous) => [...previous, page.items as T[]]);
        setCursor(cursorOf(page));
        setLoadingMore(false);
      },
      (thrown: unknown) => {
        if (!mounted.current || current !== generation.current) return;
        setMoreError(displayMessage(thrown));
        setLoadingMore(false);
      },
    );
  }, [cursor, loadingMore]);

  const reload = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  const items = useMemo(() => pages.flat(), [pages]);

  return {
    items,
    first,
    loading,
    error,
    errorReference: reference,
    cause,
    hasMore: cursor !== null,
    loadingMore,
    moreError,
    loadMore,
    reload,
  };
}
