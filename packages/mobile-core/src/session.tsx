import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { AppState } from 'react-native';
import type { Session } from '@supabase/supabase-js';

import { ApiClient, getMe } from '@argaman/api-client';
import type { CurrentActor } from '@argaman/api-client';

import { displayMessage, isSessionEnded } from './errors.ts';
import { newClientChangeId } from './ids.ts';
import { createMobileSupabaseClient } from './supabase.ts';
import type { MobileSupabaseClient } from './supabase.ts';

/**
 * Who is signed in, and the client that speaks for them.
 *
 * One provider holds all of it because the three parts are not independent:
 * the API client is only usable with a session, the identity is only knowable
 * by asking the API, and a rejected identity has to end the session. Splitting
 * them across three hooks would leave each one able to be mounted without the
 * others.
 *
 * The identity comes from `GET /me` rather than from the token, because a
 * Supabase JWT says which auth user is calling and nothing about what they may
 * do. That call is also the revocation check: an account disabled since the
 * token was issued fails it, and the app signs out rather than showing a shell
 * of a screen whose every request will be refused.
 */

export type SessionStatus = 'loading' | 'signed_in' | 'signed_out';

export interface SignInResult {
  ok: boolean;
  message: string | null;
}

export interface SessionValue {
  status: SessionStatus;
  session: Session | null;
  /** The resolved identity. Null until `/me` has answered. */
  actor: CurrentActor | null;
  /** Set when the identity could not be loaded — usually no connectivity. */
  actorError: string | null;
  api: ApiClient;
  supabase: MobileSupabaseClient;
  signIn: (email: string, password: string) => Promise<SignInResult>;
  signOut: () => Promise<void>;
  /**
   * Ends every session this account holds, on every device.
   *
   * `PRE_IMPLEMENTATION_CHECKLIST.md` section 8 asks for it by name. Separate
   * from `signOut` because they answer different questions: one is "I am
   * finished with this phone", the other is "I do not know where my other one
   * is". The second revokes every refresh token the account holds, so a
   * session on a device nobody can reach stops working at its next refresh
   * rather than at its own expiry.
   */
  signOutEverywhere: () => Promise<void>;
  reloadActor: () => void;
}

const SessionContext = createContext<SessionValue | null>(null);

export interface SessionProviderProps {
  supabaseUrl: string;
  supabaseAnonKey: string;
  apiBaseUrl: string;
  children: ReactNode;
}

/**
 * Deliberately one message for every sign-in failure.
 *
 * Distinguishing "no such address" from "wrong password" turns the sign-in
 * form into a way to discover who has an account, which is exactly the
 * enumeration Doc 2 section 19.2 rules out.
 */
const SIGN_IN_FAILED = 'הפרטים שהוזנו אינם נכונים.';

export function SessionProvider(props: SessionProviderProps) {
  const { supabaseUrl, supabaseAnonKey, apiBaseUrl, children } = props;

  const supabase = useMemo(
    () => createMobileSupabaseClient({ url: supabaseUrl, anonKey: supabaseAnonKey }),
    [supabaseUrl, supabaseAnonKey],
  );

  const api = useMemo(
    () =>
      new ApiClient({
        baseUrl: apiBaseUrl,
        // Asked for per request rather than captured: supabase-js rotates the
        // access token underneath us and a captured one goes stale mid-shift.
        getAccessToken: async () => {
          const { data } = await supabase.auth.getSession();
          return data.session?.access_token ?? null;
        },
        // React Native does not guarantee globalThis.crypto.randomUUID, and a
        // missing idempotency key is a rejected request rather than a
        // degraded one.
        newIdempotencyKey: newClientChangeId,
      }),
    [apiBaseUrl, supabase],
  );

  const [status, setStatus] = useState<SessionStatus>('loading');
  const [session, setSession] = useState<Session | null>(null);
  const [actor, setActor] = useState<CurrentActor | null>(null);
  const [actorError, setActorError] = useState<string | null>(null);
  const [actorAttempt, setActorAttempt] = useState(0);

  // Restore whatever is in secure storage, then follow every later change.
  useEffect(() => {
    let active = true;

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!active) return;
        setSession(data.session);
        setStatus(data.session === null ? 'signed_out' : 'signed_in');
      })
      .catch(() => {
        if (!active) return;
        setStatus('signed_out');
      });

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, next) => {
      if (!active) return;
      setSession(next);
      setStatus(next === null ? 'signed_out' : 'signed_in');
      if (next === null) {
        setActor(null);
        setActorError(null);
      }
    });

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, [supabase]);

  /*
   * Token refresh follows the foreground.
   *
   * supabase-js refreshes on a timer, and a timer in a backgrounded React
   * Native app is throttled or suspended. Restarting on foreground is what
   * makes a technician's first tap after lunch work rather than fail once and
   * then recover.
   */
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        void supabase.auth.startAutoRefresh();
      } else {
        void supabase.auth.stopAutoRefresh();
      }
    });

    if (AppState.currentState === 'active') void supabase.auth.startAutoRefresh();

    return () => {
      subscription.remove();
      void supabase.auth.stopAutoRefresh();
    };
  }, [supabase]);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    setActor(null);
    setActorError(null);
  }, [supabase]);

  const signOutEverywhere = useCallback(async () => {
    /*
     * The local session is cleared whatever the server says.
     *
     * A global sign-out needs the network, and the moment somebody reaches for
     * it is not the moment to leave them signed in because a request failed.
     * The local half always happens; the revocation is attempted and, if it
     * fails, the account is still signed out here and the other devices keep
     * their sessions until their tokens expire.
     */
    try {
      await supabase.auth.signOut({ scope: 'global' });
    } finally {
      setActor(null);
      setActorError(null);
    }
  }, [supabase]);

  // Resolve the identity once there is a session to resolve it with.
  useEffect(() => {
    if (session === null) return;

    let active = true;

    getMe(api).then(
      (value) => {
        if (!active) return;
        setActor(value);
        setActorError(null);
      },
      (thrown: unknown) => {
        if (!active) return;
        if (isSessionEnded(thrown)) {
          // The token is still valid to Supabase but the account behind it is
          // not usable here any more. Ending the session locally is the only
          // honest response.
          void signOut();
          return;
        }
        setActorError(displayMessage(thrown));
      },
    );

    return () => {
      active = false;
    };
  }, [session, api, actorAttempt, signOut]);

  const signIn = useCallback(
    async (email: string, password: string): Promise<SignInResult> => {
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error !== null) return { ok: false, message: SIGN_IN_FAILED };
      return { ok: true, message: null };
    },
    [supabase],
  );

  const reloadActor = useCallback(() => {
    setActorAttempt((value) => value + 1);
  }, []);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      session,
      actor,
      actorError,
      api,
      supabase,
      signIn,
      signOut,
      signOutEverywhere,
      reloadActor,
    }),
    [
      status,
      session,
      actor,
      actorError,
      api,
      supabase,
      signIn,
      signOut,
      signOutEverywhere,
      reloadActor,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (value === null) {
    throw new Error('useSession must be used inside a SessionProvider');
  }
  return value;
}

/** The API client for the signed-in caller. */
export function useApi(): ApiClient {
  return useSession().api;
}
