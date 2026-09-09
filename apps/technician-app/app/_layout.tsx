import { useEffect } from 'react';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { Loading, SessionProvider, useSession } from '@argaman/mobile-core';

import { publicEnv } from '@/lib/env';
import { OfflineProvider } from '@/lib/offline';

/**
 * The technician app's root.
 *
 * The session provider wraps the navigator so no screen can mount without an
 * identity. That matters more here than in the customer app: every screen is
 * scoped to "the visits assigned to me", and a screen rendered before the
 * identity is known has no way to ask that question.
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
      >
        {/* Inside the session, because the queue and the cache belong to one
            technician and are wiped when they sign out. */}
        <OfflineProvider>
          <AuthenticatedNavigator />
        </OfflineProvider>
      </SessionProvider>
    </SafeAreaProvider>
  );
}

function AuthenticatedNavigator() {
  const { status } = useSession();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (status === 'loading') return;

    const onSignIn = segments[0] === 'sign-in';
    if (status === 'signed_out' && !onSignIn) {
      router.replace('/sign-in');
    } else if (status === 'signed_in' && onSignIn) {
      router.replace('/');
    }
  }, [status, segments, router]);

  if (status === 'loading') return <Loading label="טוען…" />;

  return (
    <Stack screenOptions={{ headerTitleAlign: 'center' }}>
      <Stack.Screen name="index" options={{ title: 'יום העבודה' }} />
      <Stack.Screen name="sync" options={{ title: 'מצב סנכרון' }} />
      <Stack.Screen name="sign-in" options={{ title: 'כניסה', headerShown: false }} />
      <Stack.Screen name="visits/[id]" options={{ title: 'ביקור' }} />
      <Stack.Screen name="tickets/[id]" options={{ title: 'קריאה' }} />
    </Stack>
  );
}
