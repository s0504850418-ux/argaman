import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useOffline } from '@/lib/offline';

/**
 * The unsynced-work indicator OFFLINE_SYNC_SPEC.md §8 requires.
 *
 * Explicitly not a passive icon: it says how many items are waiting, and it
 * opens the screen that lists them. The requirement exists because a
 * technician who believes a job is filed and finds out three days later that
 * it never left the phone has been let down by the interface, not by the
 * network.
 *
 * Nothing waiting means nothing shown. A permanent badge would train people to
 * stop reading it.
 */
export function SyncBanner() {
  const { summary, online, degraded } = useOffline();
  const router = useRouter();

  const waiting = summary.pendingChanges + summary.pendingPhotos;
  const needsAttention = summary.failed + summary.unacknowledgedConflicts;

  if (waiting === 0 && needsAttention === 0 && online && !degraded) return null;

  const tone = needsAttention > 0 ? styles.attention : online ? styles.waiting : styles.offline;

  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push('/field/sync')}
      style={[styles.banner, tone]}
    >
      <View style={styles.lines}>
        {needsAttention > 0 ? (
          <Text style={styles.text}>{needsAttention} פריטים דורשים טיפול — הקישו לפרטים</Text>
        ) : null}
        {waiting > 0 ? <Text style={styles.text}>{waiting} פריטים ממתינים לסנכרון</Text> : null}
        {online ? null : <Text style={styles.text}>אין חיבור לרשת. העבודה נשמרת במכשיר.</Text>}
        {degraded ? (
          <Text style={styles.text}>
            האחסון המוצפן אינו זמין. נתונים יישמרו עד לסגירת האפליקציה בלבד.
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: { borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12 },
  lines: { gap: 2 },
  waiting: { backgroundColor: '#ede9fe' },
  offline: { backgroundColor: '#e5e7eb' },
  attention: { backgroundColor: '#fee2e2' },
  text: { fontSize: 13, textAlign: 'right', color: '#3f3a4a' },
});
