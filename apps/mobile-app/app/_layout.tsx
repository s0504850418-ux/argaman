import { useEffect } from 'react';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import {
  Assistant_400Regular,
  Assistant_600SemiBold,
  Assistant_700Bold,
} from '@expo-google-fonts/assistant';
import { Heebo_500Medium, Heebo_700Bold, Heebo_800ExtraBold } from '@expo-google-fonts/heebo';

import type { ApiClient } from '@argaman/api-client';
import {
  ConfirmDialog,
  PUSH_PERMISSION_EXPLANATION,
  SessionProvider,
  UiProfileProvider,
  createChunkedStore,
  createSecureSessionStore,
  profileFor,
  useSession,
} from '@argaman/mobile-core';

import { BrandedLoading } from '@/components/branded-loading';
import { connectivity } from '@/lib/connectivity';
import { publicEnv } from '@/lib/env';
import { OfflineProvider } from '@/lib/offline';
import { revokePush, usePushRegistration } from '@/lib/push';
import { clearOpsSummaryCache } from '@/lib/ops-summary';
import { clearTeamDirectoryCache } from '@/lib/team-directory';

/** Everything a session leaves on the phone that is not the offline store. */
async function beforeSignOut(api: ApiClient): Promise<void> {
  await revokePush(api);
  // The cached team directory holds colleagues' numbers; it leaves with the
  // person it was fetched for (owner instruction, 2026-09-28, item 13).
  await clearTeamDirectoryCache(createChunkedStore(createSecureSessionStore()));
  // The operations dashboard's last numbers (round 2d item 1.6) leave too.
  await clearOpsSummaryCache(createSecureSessionStore());
}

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
 *
 * The two families of the design language (Heebo for headings, Assistant for
 * text) load here through expo-font; the native splash — the logo on the
 * warm ground (app.json) — stays up until they have, so no screen ever
 * renders in a stand-in face.
 */

void SplashScreen.preventAutoHideAsync().catch(() => {
  // Already hidden, or never shown (e.g. a reload): nothing to hold.
});

export default function RootLayout() {
  const env = publicEnv();

  const [fontsLoaded] = useFonts({
    Heebo_500Medium,
    Heebo_700Bold,
    Heebo_800ExtraBold,
    Assistant_400Regular,
    Assistant_600SemiBold,
    Assistant_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded) {
      void SplashScreen.hideAsync().catch(() => undefined);
    }
  }, [fontsLoaded]);

  if (!fontsLoaded) return null;

  return (
    <SafeAreaProvider>
      <StatusBar style="auto" />
      <SessionProvider
        supabaseUrl={env.EXPO_PUBLIC_SUPABASE_URL}
        supabaseAnonKey={env.EXPO_PUBLIC_SUPABASE_ANON_KEY}
        apiBaseUrl={env.EXPO_PUBLIC_API_BASE_URL}
        connectivity={connectivity}
        onBeforeSignOut={beforeSignOut}
      >
        <OfflineProvider>
          <ProfiledNavigator />
        </OfflineProvider>
      </SessionProvider>
    </SafeAreaProvider>
  );
}

/** Screens render at the density the resolved role calls for (roles.ts). */
function ProfiledNavigator() {
  const { actor } = useSession();
  return (
    <UiProfileProvider profile={profileFor(actor)}>
      <AuthenticatedNavigator />
    </UiProfileProvider>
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
  // non-fatal, and it never delays the navigator. A phone never asked about
  // notifications is told why first, in the app's own window (owner
  // instruction, round 2a item 1, 2026-09-29).
  const pushExplanation = usePushRegistration();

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
  // again every time they open the app. The wait wears the brand, not a
  // spinner (owner instruction, 2026-09-28, item 8).
  if (status === 'loading') return <BrandedLoading label="טוען את היום שלך…" />;

  return (
    <>
      <Stack screenOptions={{ headerTitleAlign: 'center' }}>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="sign-in" options={{ title: 'כניסה', headerShown: false }} />
        <Stack.Screen name="mfa" options={{ title: 'אימות דו-שלבי', headerShown: false }} />
        <Stack.Screen
          name="choose-password"
          options={{ title: 'בחירת סיסמה חדשה', headerShown: false }}
        />
        {/* Each surface is its own navigator with its own headers. */}
        <Stack.Screen name="field" options={{ headerShown: false }} />
        <Stack.Screen name="portal" options={{ headerShown: false }} />
        <Stack.Screen name="staff" options={{ headerShown: false }} />
      </Stack>
      <ConfirmDialog
        visible={pushExplanation.visible}
        title={PUSH_PERMISSION_EXPLANATION.title}
        message={PUSH_PERMISSION_EXPLANATION.message}
        confirmLabel={PUSH_PERMISSION_EXPLANATION.confirmLabel}
        cancelLabel={PUSH_PERMISSION_EXPLANATION.cancelLabel}
        onConfirm={pushExplanation.allow}
        onCancel={pushExplanation.notNow}
      />
    </>
  );
}
