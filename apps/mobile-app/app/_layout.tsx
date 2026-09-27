import { useEffect } from 'react';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { Loading, SessionProvider, useSession } from '@argaman/mobile-core';

import { connectivity } from '@/lib/connectivity';
import { publicEnv } from '@/lib/env';
import { OfflineProvider } from '@/lib/offline';
import { revokePush, usePushRegistration } from '@/lib/push';

/**
 * The one application's root.
 *
 * The session provider wraps the navigator so no screen can mount without an
 * identity: every surface below is scoped to who is signed in, and a screen
 * rendered before that is known has no way to ask its first question.
 *
 * The offline provider sits inside the session and above every surface, but
 * it is inert for anyone who is not a field role. It opens the encrypted store
 * and starts the sync engine only once the identity is a field role — the
 * server's answer to `GET /me`, or, with no network, the record the phone kept
 * from the last time the server answered (DECISIONS.md sections 18 and 22).
 * For a customer, the office or the owner it holds nothing and does nothing.
 * It lives here rather than inside the field surface so that a session
 * ending — sign-out, or a remote disable — still reaches the wipe after the
 * field screens are gone.
 */
export default function RootLayout() {
  const env = publicEnv();

  return (
    <SafeAreaProvider>
      <StatusBar style="auto" />
      <SessionProvider
        supabaseUrl={env.EXPO_PUBLIC_SUPABASE_URL}
        supabaseAnonKey={env.EXPO_PUBLIC_SUPABASE_ANON_KEY}
        apiBaseUrl={env.EXPO_PUBLIC_API_BASE_URL}
        connectivity={connectivity}
        onBeforeSignOut={revokePush}
      >
        <OfflineProvider>
          <AuthenticatedNavigator />
        </OfflineProvider>
      </SessionProvider>
    </SafeAreaProvider>
  );
}

/**
 * Sends a signed-out visitor to sign-in and a signed-in one away from it.
 *
 * The redirect runs in an effect rather than during render, because the
 * navigator has to be mounted before it can be navigated. Where a signed-in
 * person lands is the root index's decision, made from the resolved role.
 */
function AuthenticatedNavigator() {
  const { status } = useSession();
  const segments = useSegments();
  const router = useRouter();

  // Registers the phone for push once the server has said who this is;
  // non-fatal, and it never delays the navigator.
  usePushRegistration();

  useEffect(() => {
    if (status === 'loading') return;

    const onSignIn = segments[0] === 'sign-in';
    if (status === 'signed_out' && !onSignIn) {
      router.replace('/sign-in');
    } else if (status === 'signed_in' && onSignIn) {
      router.replace('/');
    }
  }, [status, segments, router]);

  // Restoring a session from the keychain is fast but not instant, and showing
  // the sign-in form for that moment would ask a signed-in person to sign in
  // again every time they open the app.
  if (status === 'loading') return <Loading label="טוען…" />;

  return (
    <Stack screenOptions={{ headerTitleAlign: 'center' }}>
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="sign-in" options={{ title: 'כניסה', headerShown: false }} />
      <Stack.Screen name="mfa" options={{ title: 'אימות דו-שלבי', headerShown: false }} />
      {/* Each surface is its own navigator with its own headers. */}
      <Stack.Screen name="field" options={{ headerShown: false }} />
      <Stack.Screen name="portal" options={{ headerShown: false }} />
      <Stack.Screen name="staff" options={{ headerShown: false }} />
    </Stack>
  );
}
