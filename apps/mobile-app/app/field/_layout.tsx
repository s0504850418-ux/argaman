import { Stack } from 'expo-router';

import { SurfaceGate } from '@/components/surface-gate';

/**
 * The field surface: a technician's day.
 *
 * Every screen under here is scoped to "the visits assigned to me" and reads
 * through the offline layer, which the root has already opened for this role
 * by the time the gate lets anyone through.
 */
export default function FieldLayout() {
  return (
    <SurfaceGate surface="field">
      <Stack screenOptions={{ headerTitleAlign: 'center' }}>
        <Stack.Screen name="index" options={{ title: 'יום העבודה' }} />
        <Stack.Screen name="sync" options={{ title: 'מצב סנכרון' }} />
        <Stack.Screen name="visits/[id]" options={{ title: 'ביקור' }} />
        <Stack.Screen name="tickets/[id]" options={{ title: 'קריאה' }} />
      </Stack>
    </SurfaceGate>
  );
}
