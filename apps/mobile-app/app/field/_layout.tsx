import { Stack } from 'expo-router';

import { SurfaceGate } from '@/components/surface-gate';

/**
 * The field surface: a technician's day.
 *
 * The day's screens are scoped to "the visits assigned to me" and read through
 * the offline layer, which the root has already opened for this role by the
 * time the gate lets anyone through. The emergency screens are the exception:
 * they are live-only, and say so without a connection.
 */
export default function FieldLayout() {
  return (
    <SurfaceGate surface="field">
      <Stack screenOptions={{ headerTitleAlign: 'center' }}>
        <Stack.Screen name="index" options={{ title: 'העבודה שלי' }} />
        <Stack.Screen name="sync" options={{ title: 'מצב סנכרון' }} />
        <Stack.Screen name="catalog" options={{ title: 'מה נכלל — מחירון אחזקה' }} />
        <Stack.Screen name="visits/[id]" options={{ title: 'ביקור' }} />
        <Stack.Screen name="tickets/[id]" options={{ title: 'קריאה' }} />
        <Stack.Screen name="sos/index" options={{ title: 'קריאות חירום' }} />
        <Stack.Screen name="sos/[id]" options={{ title: 'קריאת חירום' }} />
      </Stack>
    </SurfaceGate>
  );
}
