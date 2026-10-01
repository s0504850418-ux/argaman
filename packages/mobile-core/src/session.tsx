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

import { ApiClient, getMe, startDisplayMode, stopDisplayMode } from '@argaman/api-client';
import type { CurrentActor, DisplayUserType, DisplayedUser } from '@argaman/api-client';
import { SIGN_OUT_SCOPE } from '@argaman/shared-types';

import {
  accessTokenFor,
  authEventEffect,
  authStorageKeyFor,
  resolveLaunchIdentity,
  restoreSession,
  signOutOfDevice,
} from './auth-restore.ts';
import { createBootstrapStore } from './bootstrap.ts';
import type { BootstrapStore } from './bootstrap.ts';
import { displayMessage, signInFailureMessage } from './errors.ts';
import { newClientChangeId } from './ids.ts';
import { createSecureSessionStore } from './secure-storage.ts';
import { refusalAwareFetch } from './session-refusal.ts';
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
 *
 * "Signed in" is decided from storage as well as from supabase-js, because the
 * library reports `null` for a session whose access token expired while the
 * phone was offline, even though it still holds the refresh token
 * (`auth-restore.ts`). Such a session is kept, the field record stands in, and
 * no request is sent without a token, because the 401 that would come back is
 * indistinguishable from a revocation. A session the auth server actually
 * refused is over, and ends.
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
  /**
   * The usable session. Null while signed in but waiting to refresh an expired
   * token, which is why `authUserId` is its own field.
   */
  session: Session | null;
  /**
   * Who the device is signed in as, known from storage even when the token
   * cannot be refreshed yet. What the offline cache is bound to.
   */
  authUserId: string | null;
  /** The resolved identity. Null until `/me` has answered or the cached record stood in. */
  actor: CurrentActor | null;
  /** Null until an identity is held. */
  identitySource: IdentitySource | null;
  /** Set when the identity could not be resolved and nothing may stand in. */
  actorError: string | null;
  api: ApiClient;
  supabase: MobileSupabaseClient;
  signIn: (email: string, password: string) => Promise<SignInResult>;
  /**
   * "שכחתי סיסמה": asks Supabase to mail a reset link. The link lands where
   * the project's auth configuration points (the web's `/auth/confirm`, via
   * the Site URL / `ARGAMAN_AUTH_REDIRECT_URL` arrangement) — the person
   * chooses a new password in the browser, then signs in here with it.
   * Resolves either way: whether an address is registered is not something
   * the phone discloses, so the screen shows one sentence regardless.
   */
  requestPasswordReset: (email: string) => Promise<void>;
  /**
   * Ends the session on this device only (`scope: 'local'`). The account stays
   * signed in on every other phone and browser.
   */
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
  /**
   * Display mode (finding 20): who the owner is displaying as, in memory
   * only. The offline layer turns itself off while it is set, and nothing
   * of it is ever persisted.
   */
  displayAs: DisplayedUser | null;
  /** Enters (or directly switches) display mode; the server validates and audits. */
  startDisplayAs: (target: {
    user_type: DisplayUserType;
    user_id: string;
  }) => Promise<DisplayedUser>;
  /** Leaves it, audited, and re-asks the server who we are. */
  stopDisplayAs: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export interface SessionProviderProps {
  supabaseUrl: string;
  supabaseAnonKey: string;
  apiBaseUrl: string;
  connectivity?: Connectivity | undefined;
  /** Where the field record lives. Defaults to the platform secure store. */
  bootstrapStore?: BootstrapStore | undefined;
  /**
   * Runs before a this-device sign-out, with the client still signed in.
   *
   * For work that needs the session to still exist — revoking this phone's
   * push token, for one. Non-fatal by contract: a failure is swallowed here
   * because nothing it does may keep a person signed in.
   */
  onBeforeSignOut?: ((api: ApiClient) => Promise<void>) | undefined;
  children: ReactNode;
}

const UNRESOLVED_MESSAGES = {
  offline_without_bootstrap:
    'אין חיבור לרשת, והמכשיר הזה עדיין לא זוהה לעבודת שטח. התחברו פעם אחת כשיש רשת.',
  user_mismatch: 'המכשיר זוהה בעבר למשתמש אחר. התחברו מחדש כשיש רשת.',
} as const;

export function SessionProvider(props: SessionProviderProps) {
  const { supabaseUrl, supabaseAnonKey, apiBaseUrl, connectivity, onBeforeSignOut, children } =
    props;

  // One store instance, handed to the client and inspected here, so both are
  // talking about the same session.
  const authStorage = useMemo(() => createSecureSessionStore(), []);
  const storageKey = useMemo(() => authStorageKeyFor(supabaseUrl), [supabaseUrl]);

  const supabase = useMemo(
    () =>
      createMobileSupabaseClient({
        url: supabaseUrl,
        anonKey: supabaseAnonKey,
        storage: authStorage,
      }),
    [supabaseUrl, supabaseAnonKey, authStorage],
  );

  // Set once the state below exists: a refused session re-asks the server.
  const onSessionRefused = useRef<() => void>(() => undefined);

  // Display mode (finding 20): the ref is what the api reads per request;
  // the state is what renders the bar. In memory only, by design.
  const [displayAs, setDisplayAs] = useState<DisplayedUser | null>(null);
  const displayValueRef = useRef<string | null>(null);
  const displayedRef = useRef<DisplayedUser | null>(null);

  const api = useMemo(
    () =>
      new ApiClient({
        baseUrl: apiBaseUrl,
        // Asked for per request rather than captured: supabase-js rotates the
        // access token underneath us and a captured one goes stale mid-shift.
        // A token that cannot be refreshed for want of a network is reported
        // as the network failure it is, never as an absent token.
        getAccessToken: () => accessTokenFor(supabase.auth),
        // Display mode (finding 20): the one header that makes the server
        // answer as the displayed user - and re-verify the owner behind it.
        extraHeaders: () =>
          displayValueRef.current === null ? {} : { 'X-Display-As': displayValueRef.current },
        // React Native does not guarantee globalThis.crypto.randomUUID, and a
        // missing idempotency key is a rejected request rather than a
        // degraded one.
        newIdempotencyKey: newClientChangeId,
        // A request refused because the session ended elsewhere sends the
        // provider back to `GET /me`, whose answer signs out (session-refusal.ts).
        fetch: refusalAwareFetch(
          () => globalThis.fetch,
          () => onSessionRefused.current(),
        ),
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
  const [pendingAuthUserId, setPendingAuthUserId] = useState<string | null>(null);
  const [actor, setActor] = useState<CurrentActor | null>(null);
  const [identitySource, setIdentitySource] = useState<IdentitySource | null>(null);
  const [actorError, setActorError] = useState<string | null>(null);
  const [actorAttempt, setActorAttempt] = useState(0);
  const leaving = useRef(false);
  onSessionRefused.current = () => {
    if (!leaving.current) setActorAttempt((value) => value + 1);
  };

  const clearIdentity = useCallback(() => {
    setActor(null);
    setIdentitySource(null);
    setActorError(null);
  }, []);

  const endSession = useCallback(() => {
    setSession(null);
    setPendingAuthUserId(null);
    setStatus('signed_out');
    clearIdentity();
  }, [clearIdentity]);

  // Restore whatever is in secure storage, then follow every later change.
  useEffect(() => {
    let active = true;

    restoreSession(supabase.auth, authStorage, storageKey, {
      isReachable: connectivity?.isReachable,
    })
      .then(async (restored) => {
        if (!active) return;
        switch (restored.kind) {
          case 'active':
            setSession(restored.session);
            setPendingAuthUserId(null);
            setStatus('signed_in');
            return;
          case 'refresh_pending':
            // Signed in; the token waits for the network. The record is kept.
            setSession(null);
            setPendingAuthUserId(restored.authUserId);
            setStatus('signed_in');
            return;
          case 'signed_out':
            // Nothing stored, or refused: the record goes with the session.
            await bootstrap.clear();
            if (active) endSession();
            return;
        }
      })
      .catch(() => {
        // Storage itself failed to answer. Nothing is cleared on a failed read.
        if (active) setStatus('signed_out');
      });

    const { data: subscription } = supabase.auth.onAuthStateChange((event, next) => {
      if (!active) return;
      switch (authEventEffect(event, next)) {
        case 'adopt':
          setSession(next);
          setPendingAuthUserId(null);
          setStatus('signed_in');
          return;
        case 'end':
          // Ended — a sign-out here, or a refresh the auth server refused, as
          // after a global sign-out from another device. The record goes with
          // the session it belonged to.
          endSession();
          void bootstrap.clear();
          return;
        case 'ignore':
          // INITIAL_SESSION with null: the explicit restore above decides.
          return;
      }
    });

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, [supabase, authStorage, storageKey, bootstrap, connectivity, endSession]);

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

  // Whatever needs the session before it goes — and nothing it does may stop
  // the sign-out. A refusal answered to these requests is expected (the
  // session may be the very thing that ended) and must not start another
  // resolution.
  const beforeSignOut = useCallback(async () => {
    if (onBeforeSignOut === undefined) return;
    leaving.current = true;
    try {
      await onBeforeSignOut(api);
    } catch {
      // Logged by the caller if it cares; a failed revocation is not a
      // reason to keep somebody signed in.
    } finally {
      leaving.current = false;
    }
  }, [onBeforeSignOut, api]);

  const signOut = useCallback(async () => {
    await beforeSignOut();
    // The record first, so a crash between the two cannot leave a phone that
    // still recognises a signed-out technician. This device only: the office
    // computer and any other phone stay signed in.
    await bootstrap.clear();
    try {
      await signOutOfDevice(supabase.auth, authStorage, storageKey, SIGN_OUT_SCOPE.thisDevice);
    } finally {
      endSession();
    }
  }, [supabase, authStorage, storageKey, bootstrap, endSession, beforeSignOut]);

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
      await signOutOfDevice(supabase.auth, authStorage, storageKey, SIGN_OUT_SCOPE.everywhere);
    } finally {
      endSession();
    }
  }, [supabase, authStorage, storageKey, bootstrap, endSession]);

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
  const authUserId = session?.user.id ?? pendingAuthUserId;

  useEffect(() => {
    if (authUserId === null) return;

    let active = true;

    const resolve = async (): Promise<void> => {
      if (displayValueRef.current !== null) {
        // Display mode (finding 20): the displayed identity is asked of the
        // server and held in memory only. The device's own field record is
        // never rewritten by a mask, and no cached identity may stand in -
        // the mode does not exist without a network.
        const me = await getMe(api);
        if (!active) return;
        setActor(me);
        setIdentitySource('server');
        setActorError(null);
        return;
      }
      const result = await resolveLaunchIdentity({
        auth: supabase.auth,
        storage: authStorage,
        storageKey,
        bootstrap,
        session,
        authUserId,
        isReachable: () =>
          connectivity === undefined ? Promise.resolve(true) : connectivity.isReachable(),
        fetchMe: () => getMe(api),
        now: new Date(),
      });

      if (!active) return;

      if (result.kind === 'session_restored') {
        // The refresh went through. Adopting the session re-runs this effect
        // with a usable token, and that pass asks the server.
        setSession(result.session);
        setPendingAuthUserId(null);
        return;
      }
      if (result.kind === 'signed_out') {
        endSession();
        return;
      }

      const outcome = result.outcome;
      switch (outcome.kind) {
        case 'online':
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
  }, [
    authUserId,
    session,
    supabase,
    authStorage,
    storageKey,
    api,
    bootstrap,
    connectivity,
    endSession,
    actorAttempt,
  ]);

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
      // One message for every wrong address or password (errors.ts).
      if (error !== null) return { ok: false, message: signInFailureMessage(error) };
      return { ok: true, message: null };
    },
    [supabase],
  );

  const requestPasswordReset = useCallback(
    async (email: string): Promise<void> => {
      // No redirectTo: the project's Site URL (the web application) is where
      // every reset link already lands, and the phone has no address of its
      // own to offer. Failures are swallowed on purpose — the screen says the
      // same sentence whether or not the address exists or the mail went out.
      await supabase.auth.resetPasswordForEmail(email.trim()).catch(() => undefined);
    },
    [supabase],
  );

  const reloadActor = useCallback(() => {
    setActorAttempt((value) => value + 1);
  }, []);

  const startDisplayAs = useCallback(
    async (target: { user_type: DisplayUserType; user_id: string }): Promise<DisplayedUser> => {
      // Entering always speaks as the owner: the previous mask comes off
      // (audited off, best effort) before the next is asked for.
      const previous = displayedRef.current;
      displayValueRef.current = null;
      displayedRef.current = null;
      if (previous !== null) {
        await stopDisplayMode(api, { user_type: previous.user_type, user_id: previous.id }).catch(
          () => undefined,
        );
      }
      const grant = await startDisplayMode(api, target);
      displayValueRef.current = grant.value;
      displayedRef.current = grant.displayed_user;
      setDisplayAs(grant.displayed_user);
      reloadActor();
      return grant.displayed_user;
    },
    [api, reloadActor],
  );

  const stopDisplayAs = useCallback(async () => {
    const current = displayedRef.current;
    displayValueRef.current = null;
    displayedRef.current = null;
    setDisplayAs(null);
    if (current !== null) {
      await stopDisplayMode(api, { user_type: current.user_type, user_id: current.id }).catch(
        () => undefined,
      );
    }
    reloadActor();
  }, [api, reloadActor]);

  // A session that ends takes the mask with it.
  useEffect(() => {
    if (status !== 'signed_in') {
      displayValueRef.current = null;
      displayedRef.current = null;
      setDisplayAs(null);
    }
  }, [status]);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      session,
      authUserId,
      actor,
      identitySource,
      actorError,
      api,
      supabase,
      signIn,
      requestPasswordReset,
      signOut,
      signOutEverywhere,
      reloadActor,
      displayAs,
      startDisplayAs,
      stopDisplayAs,
    }),
    [
      status,
      session,
      authUserId,
      actor,
      identitySource,
      actorError,
      api,
      supabase,
      signIn,
      requestPasswordReset,
      signOut,
      signOutEverywhere,
      reloadActor,
      displayAs,
      startDisplayAs,
      stopDisplayAs,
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
