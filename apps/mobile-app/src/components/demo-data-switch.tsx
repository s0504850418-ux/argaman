import { StyleSheet, Text, View } from 'react-native';

import { setShowDemoData } from '@argaman/api-client';
import { Button, ErrorPanel, useSession } from '@argaman/mobile-core';

import { useAction } from '@/lib/staff';

import { fieldProfile } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * "הצג נתוני הדגמה" on the phone (DECISIONS.md §42): the same preference the
 * web turns, kept by the server, so it follows the employee between them.
 *
 * Off, every list and summary leaves the demonstration month out. Nothing is
 * deleted. After the change the identity is read again, which is where the
 * switch lives, and the screen that holds it reloads its numbers.
 */
export function DemoDataSwitch({ onChanged }: { onChanged?: () => void }) {
  const { api, actor, reloadActor } = useSession();
  const action = useAction();
  const employee = actor?.actor_type === 'employee' ? actor : null;
  if (employee?.show_demo_data === undefined) return null;
  const showing = employee.show_demo_data;

  return (
    <View style={styles.row}>
      <Text style={styles.muted}>נתוני הדגמה: {showing ? 'מוצגים' : 'מוסתרים'}</Text>
      <Button
        label={action.busy ? 'מעדכן…' : showing ? 'הסתר נתוני הדגמה' : 'הצג נתוני הדגמה'}
        tone="secondary"
        disabled={action.busy}
        onPress={() => {
          action.run(async () => {
            await setShowDemoData(api, !showing);
            reloadActor();
            onChanged?.();
          });
        }}
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { gap: 8 },
  muted: { fontSize: T.help, textAlign: 'right', opacity: 0.6 },
});
