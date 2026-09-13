import { Stack } from 'expo-router';

import { SurfaceGate } from '@/components/surface-gate';

/**
 * The staff surface: management and the office, on a phone.
 *
 * Deliberately small. Their work — customers, scheduling, approvals, money —
 * is on the web, and what they need of it on a phone is a question for the
 * hands-on review (MASTER_PLAN.md phase 3), not something to invent here.
 * Until then this surface offers the one thing the matrix gives every staff
 * role and that a phone is good for: the inbox.
 */
export default function StaffLayout() {
  return (
    <SurfaceGate surface="staff">
      <Stack screenOptions={{ headerTitleAlign: 'center' }}>
        <Stack.Screen name="index" options={{ title: 'ארגמן' }} />
        <Stack.Screen name="notifications" options={{ title: 'הודעות' }} />
      </Stack>
    </SurfaceGate>
  );
}
