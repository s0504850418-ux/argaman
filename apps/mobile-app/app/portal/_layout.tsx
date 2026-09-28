import { Stack } from 'expo-router';

import { AppHeader, UnreadProvider } from '@/components/app-header';
import { SideMenuProvider } from '@/components/side-menu';
import { SurfaceGate } from '@/components/surface-gate';

/**
 * The customer portal.
 *
 * Every read here is scoped server-side to the sites this customer user may
 * reach, so no screen filters by site: asking for "my tickets" and receiving
 * only mine is a property of the API, not of a screen. Which of the two
 * customer roles is holding the phone decides what is offered, and the API
 * refuses the rest a second time.
 *
 * Every screen carries the one header — light, on the warm ground
 * (Portal.html) — and the side menu behind it; never a bottom bar.
 */
export default function PortalLayout() {
  return (
    <SurfaceGate surface="portal">
      <UnreadProvider>
        <SideMenuProvider surface="portal">
          <Stack
            screenOptions={{
              header: (props) => <AppHeader surface="portal" props={props} />,
            }}
          >
            <Stack.Screen name="index" options={{ title: 'ארגמן' }} />
            <Stack.Screen name="profile" options={{ title: 'פרופיל' }} />
            <Stack.Screen name="tickets/index" options={{ title: 'הקריאות שלי' }} />
            <Stack.Screen name="tickets/new" options={{ title: 'פתיחת קריאה' }} />
            <Stack.Screen name="tickets/[id]" options={{ title: 'פרטי קריאה' }} />
            <Stack.Screen name="visits/index" options={{ title: 'ביקורים' }} />
            <Stack.Screen name="visits/[id]" options={{ title: 'ביקור' }} />
            <Stack.Screen name="documents" options={{ title: 'מסמכים' }} />
            <Stack.Screen name="notifications" options={{ title: 'הודעות' }} />
            <Stack.Screen name="sos/index" options={{ title: 'קריאות חירום' }} />
            <Stack.Screen name="sos/new" options={{ title: 'פתיחת קריאת חירום' }} />
            <Stack.Screen name="sos/[id]" options={{ title: 'קריאת חירום' }} />
            <Stack.Screen name="approvals/index" options={{ title: 'אישורי תוספת זמן' }} />
            <Stack.Screen name="approvals/[id]" options={{ title: 'בקשה לתוספת זמן' }} />
            <Stack.Screen name="finance/index" options={{ title: 'חיובים ויתרה' }} />
            <Stack.Screen name="finance/[siteId]/index" options={{ title: 'חיובי הסניף' }} />
            <Stack.Screen name="finance/[siteId]/[chargeId]" options={{ title: 'פרטי חיוב' }} />
            <Stack.Screen name="plan/index" options={{ title: 'המסלול שלי' }} />
            <Stack.Screen name="plan/[siteId]" options={{ title: 'מסלול הסניף' }} />
            <Stack.Screen name="team/index" options={{ title: 'משתמשים והרשאות' }} />
            <Stack.Screen name="team/[id]" options={{ title: 'הרשאות משתמש' }} />
            {/* A category's hub (2026-09-27, evening); the screen sets the category's name as its title. */}
            <Stack.Screen name="areas/[category]" options={{ title: 'ארגמן' }} />
          </Stack>
        </SideMenuProvider>
      </UnreadProvider>
    </SurfaceGate>
  );
}
