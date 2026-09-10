import { useEffect } from 'react';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { Loading, SessionProvider, useSession } from '@argaman/mobile-core';

import { publicEnv } from '@/lib/env';

/**
 * The customer app's root.
 *
 * The session provider wraps the whole navigator so that no screen can be
 * mounted without one: a screen that renders before the identity is known
 * would have to invent a fallback for "not signed in", and the fallbacks would
 * disagree with each other.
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
        <AuthenticatedNavigator />
      </SessionProvider>
    </SafeAreaProvider>
  );
}

/**
 * Sends a signed-out visitor to sign-in and a signed-in one away from it.
 *
 * The redirect runs in an effect rather than during render, because the
 * navigator has to be mounted before it can be navigated; redirecting during
 * the first render targets a router that does not exist yet.
 */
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

  // Restoring a session from the keychain is fast but not instant, and showing
  // the sign-in form for that moment would ask a signed-in customer to sign in
  // again every time they open the app.
  if (status === 'loading') return <Loading label="טוען…" />;

  return (
    <Stack screenOptions={{ headerTitleAlign: 'center' }}>
      <Stack.Screen name="index" options={{ title: 'ארגמן' }} />
      <Stack.Screen name="sign-in" options={{ title: 'כניסה', headerShown: false }} />
      <Stack.Screen name="tickets/index" options={{ title: 'הקריאות שלי' }} />
      <Stack.Screen name="tickets/new" options={{ title: 'פתיחת קריאה' }} />
      <Stack.Screen name="tickets/[id]" options={{ title: 'פרטי קריאה' }} />
      <Stack.Screen name="visits" options={{ title: 'ביקורים' }} />
      <Stack.Screen name="notifications" options={{ title: 'הודעות' }} />
      <Stack.Screen name="sos/index" options={{ title: 'קריאות חירום' }} />
      <Stack.Screen name="sos/new" options={{ title: 'פתיחת קריאת חירום' }} />
      <Stack.Screen name="sos/[id]" options={{ title: 'קריאת חירום' }} />
      <Stack.Screen name="approvals/index" options={{ title: 'אישורי תוספת זמן' }} />
      <Stack.Screen name="approvals/[id]" options={{ title: 'בקשה לתוספת זמן' }} />
      <Stack.Screen name="finance/index" options={{ title: 'חיובים ויתרה' }} />
      <Stack.Screen name="finance/[siteId]/index" options={{ title: 'חיובי האתר' }} />
      <Stack.Screen name="finance/[siteId]/[chargeId]" options={{ title: 'פרטי חיוב' }} />
      <Stack.Screen name="plan/index" options={{ title: 'המסלול שלי' }} />
      <Stack.Screen name="plan/[siteId]" options={{ title: 'מסלול האתר' }} />
      <Stack.Screen name="team/index" options={{ title: 'משתמשים והרשאות' }} />
      <Stack.Screen name="team/[id]" options={{ title: 'הרשאות משתמש' }} />
    </Stack>
  );
}
