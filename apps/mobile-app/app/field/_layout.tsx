import { Stack } from 'expo-router';

import { AppHeader, UnreadProvider } from '@/components/app-header';
import { SideMenuProvider } from '@/components/side-menu';
import { SurfaceGate } from '@/components/surface-gate';

/**
 * The field surface: a technician's day.
 *
 * The day's screens are scoped to "the visits assigned to me" and read through
 * the offline layer, which the root has already opened for this role by the
 * time the gate lets anyone through. The emergency screens are the exception:
 * they are live-only, and say so without a connection.
 *
 * Every screen carries the one header — dark, as the day screen's crown
 * (TechDay.html) — and the side menu behind it; never a bottom bar.
 */
export default function FieldLayout() {
  return (
    <SurfaceGate surface="field">
      <UnreadProvider>
        <SideMenuProvider surface="field">
          <Stack
            screenOptions={{
              header: (props) => <AppHeader surface="field" props={props} />,
            }}
          >
            <Stack.Screen name="index" options={{ title: 'העבודה שלי' }} />
            <Stack.Screen name="notifications" options={{ title: 'הודעות' }} />
            <Stack.Screen name="sync" options={{ title: 'עבודה שממתינה לשליחה' }} />
            <Stack.Screen name="catalog" options={{ title: 'מה נכלל — מחירון אחזקה' }} />
            <Stack.Screen name="profile" options={{ title: 'פרופיל' }} />
            <Stack.Screen name="team" options={{ title: 'הצוות' }} />
            <Stack.Screen name="visits/[id]" options={{ title: 'ביקור' }} />
            <Stack.Screen name="tickets/[id]" options={{ title: 'קריאה' }} />
            <Stack.Screen name="sos/index" options={{ title: 'קריאות חירום' }} />
            <Stack.Screen name="sos/[id]" options={{ title: 'קריאת חירום' }} />
            {/* A category's hub (2026-09-27, evening); the screen sets the category's name as its title. */}
            <Stack.Screen name="areas/[category]" options={{ title: 'ארגמן' }} />
          </Stack>
        </SideMenuProvider>
      </UnreadProvider>
    </SurfaceGate>
  );
}
