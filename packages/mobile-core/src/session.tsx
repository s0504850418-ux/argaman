import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { AppState } from 'react-native';
import type { Session } from '@supabase/supabase-js';

import { ApiClient, getMe } from '@argaman/api-client';
import type { CurrentActor } from '@argaman/api-client';

import { classifyMeFailure, createBootstrapStore, resolveIdentity } from './bootstrap.ts';
import type { BootstrapStore, MeOutcome } from './bootstrap.ts';
import { displayMessage } from './errors.ts';
import { newClientChangeId } from './ids.ts';
import { createSecureSessionStore } from './secure-storage.ts';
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
 *
 * Signing in happens once. The session is persisted in the platform's secure
 * store and restored on every later launch, so the form is not shown again
 * while the session holds. What a launch with no network cannot do is ask the
 * server who this is — so, for a field role only, the app keeps a small record
 * of the last answer in the same secure store and opens the field surface on
 * it (DECISIONS.md section 22, `bootstrap.ts`). The record routes the app; it
 * authorizes nothing. When the network is back the server is asked again, and
 * its answer — the person, a changed role, a disabled account — replaces it.
 */

export type SessionStatus = 'loading' | 'signed_in' | 'signed_out';

/** Where the current identity came from. `cache` means the server has not confirmed it this launch. */
export type IdentitySource = 'server' | 'cache';

export interface SignInResult {
  ok: boolean;
  message: string | null;
}

/**
 * How the provider learns whether the network is there.
 *
 * Injected rather than imported, so the provider stays free of the native
 * module and the app decides what "reachable" means. Without it the provider
 * assumes the network is present and lets the request itself find out.
 */
export interface Connectivity {
  isReachable: () => Promise<boolean>;
  /** Calls the listener on every change; returns the unsubscribe. */
  subscribe: (listener: (reachable: boolean) => void) => () => void;
}

export interface SessionValue {
  status: SessionStatus;
  session: Session | null;
  /** The resolved identity. Null until `/me` has answered or the cached record stood in. */
  actor: CurrentActor | null;
  /** Null until an identity is held. */
  identitySource: IdentitySource | null;
  /** Set when the identity could not be resolved and nothing may stand in. */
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
  /** Asks the server again. Also what a regained connection triggers. */
  reloadActor: () => void;
}

const SessionContext = createContext<SessionValue | null>(null);

export interface SessionProviderProps {
  supabaseUrl: string;
  supabaseAnonKey: string;
  apiBaseUrl: string;
  connectivity?: Connectivity | undefined;
  /** Where the field record lives. Defaults to the platform secure store. */
  bootstrapStore?: BootstrapStore | undefined;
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

const UNRESOLVED_MESSAGES = {
  offline_without_bootstrap:
    'אין חיבור לרשת, והמכשיר הזה עדיין לא זוהה לעבודת שטח. התחברו פעם אחת כשיש רשת.',
  user_mismatch: 'המכשיר זוהה בעבר למשתמש אחר. התחברו מחדש כשיש רשת.',
} as const;

export function SessionProvider(props: SessionProviderProps) {
  const { supabaseUrl, supabaseAnonKey, apiBaseUrl, connectivity, children } = props;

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

  // The same secure store the session lives in, under its own key.
  const bootstrap = useMemo(
    () => props.bootstrapStore ?? createBootstrapStore(createSecureSessionStore()),
    [props.bootstrapStore],
  );

  const [status, setStatus] = useState<SessionStatus>('loading');
  const [session, setSession] = useState<Session | null>(null);
  const [actor, setActor] = useState<CurrentActor | null>(null);
  const [identitySource, setIdentitySource] = useState<IdentitySource | null>(null);
  const [actorError, setActorError] = useState<string | null>(null);
  const [actorAttempt, setActorAttempt] = useState(0);

  const clearIdentity = useCallback(() => {
    setActor(null);
    setIdentitySource(null);
    setActorError(null);
  }, []);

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
        // Ended elsewhere — a revoked refresh token, a global sign-out from
        // another device. The record goes with the session it belonged to.
        clearIdentity();
        void bootstrap.clear();
      }
    });

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, [supabase, bootstrap, clearIdentity]);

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
    // The record first, so a crash between the two cannot leave a phone that
    // still recognises a signed-out technician.
    await bootstrap.clear();
    await supabase.auth.signOut();
    clearIdentity();
  }, [supabase, bootstrap, clearIdentity]);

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
    await bootstrap.clear();
    try {
      await supabase.auth.signOut({ scope: 'global' });
    } finally {
      clearIdentity();
    }
  }, [supabase, bootstrap, clearIdentity]);

  const signOutRef = useRef(signOut);
  signOutRef.current = signOut;

  /*
   * Resolve the identity once there is a session to resolve it with, and again
   * whenever asked — a retry, or a regained connection.
   *
   * The server is asked when the network is there. When it is not, or the
   * request fails on the network, the cached record may stand in for a field
   * role bound to this same auth user. A refusal from the server is never
   * offline: it ends the session and, through the offline provider, the cache.
   */
  useEffect(() => {
    if (session === null) return;

    let active = true;
    const authUserId = session.user.id;

    const resolve = async (): Promise<void> => {
      const cached = await bootstrap.read();

      let reachable = true;
      if (connectivity !== undefined) {
        reachable = await connectivity.isReachable().catch(() => true);
      }

      let me: MeOutcome;
      if (!reachable) {
        me = { ok: false, failure: 'offline' };
      } else {
        try {
          me = { ok: true, actor: await getMe(api) };
        } catch (thrown: unknown) {
          const failure = classifyMeFailure(thrown);
          me = failure === 'error' ? { ok: false, failure, error: thrown } : { ok: false, failure };
        }
      }

      if (!active) return;
      const outcome = resolveIdentity({ authUserId, cached, me, now: new Date() });

      switch (outcome.kind) {
        case 'online':
          if (outcome.bootstrap === null) await bootstrap.clear();
          else await bootstrap.write(outcome.bootstrap);
          if (!active) return;
          setActor(outcome.actor);
          setIdentitySource('server');
          setActorError(null);
          return;
        case 'cached':
          setActor(outcome.actor);
          setIdentitySource('cache');
          setActorError(null);
          return;
        case 'unresolved':
          if (outcome.clearBootstrap) await bootstrap.clear();
          if (!active) return;
          setActor(null);
          setIdentitySource(null);
          setActorError(
            outcome.reason === 'error'
              ? displayMessage(outcome.error)
              : UNRESOLVED_MESSAGES[outcome.reason],
          );
          return;
        case 'sign_out':
          // Revoked, disabled, or no longer a field role. The record is
          // cleared inside signOut; the offline provider wipes the cache when
          // the identity goes.
          await signOutRef.current();
          return;
      }
    };

    resolve().catch((thrown: unknown) => {
      if (!active) return;
      setActor(null);
      setIdentitySource(null);
      setActorError(displayMessage(thrown));
    });

    return () => {
      active = false;
    };
  }, [session, api, bootstrap, connectivity, actorAttempt]);

  // A regained connection asks the server again: the cached identity is
  // provisional, and the server's word — the person, a changed role, a
  // disabled account — replaces it as soon as it can be had.
  useEffect(() => {
    if (connectivity === undefined) return;

    let wasReachable = true;
    return connectivity.subscribe((reachable) => {
      if (reachable && !wasReachable) setActorAttempt((value) => value + 1);
      wasReachable = reachable;
    });
  }, [connectivity]);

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
      identitySource,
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
      identitySource,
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
