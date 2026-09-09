import { useCallback, useEffect, useRef, useState } from 'react';

import { displayMessage, errorReference } from './errors.ts';

/**
 * Reading from the API inside a screen.
 *
 * Every screen in both apps needs the same four things — is it loading, did it
 * fail, what came back, and how do I try again — and getting any of them
 * slightly wrong produces a screen that shows nothing and explains nothing.
 * Writing it once means a screen that fails, fails visibly.
 *
 * Results arriving out of order are dropped rather than rendered: a slow first
 * request must not overwrite the fast second one that replaced it.
 */

export interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  /** The request id behind a failure, for a support call. */
  errorReference: string | null;
  /** The original throw, so a caller can branch on the error code. */
  cause: unknown;
  reload: () => void;
}

export function useAsync<T>(load: () => Promise<T>, deps: readonly unknown[]): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [cause, setCause] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  // Only the newest request may write to state.
  const generation = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    generation.current += 1;
    const current = generation.current;

    setLoading(true);
    setError(null);
    setReference(null);
    setCause(null);

    loadRef.current().then(
      (value) => {
        if (!mounted.current || current !== generation.current) return;
        setData(value);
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
    // The caller owns the dependency list, the same way useEffect does; the
    // reload counter is appended so a retry re-runs an otherwise unchanged
    // query.
  }, [...deps, attempt]);

  const reload = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  return { data, loading, error, errorReference: reference, cause, reload };
}
