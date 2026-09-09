import { StyleSheet, Text, View } from 'react-native';

/**
 * OFFLINE_SYNC_SPEC.md section 8 requires a dedicated sync-status screen that
 * lists pending and failed items with retry controls. The route exists from
 * the shell onward so sync state is never an afterthought bolted on later.
 */
export default function SyncStatusScreen() {
  return (
    <View style={styles.container}>
      <Text style={styles.heading}>מצב סנכרון</Text>
      <Text style={styles.body}>רשימת הפריטים הממתינים לסנכרון תוצג כאן.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 24, gap: 12 },
  heading: { fontSize: 22, fontWeight: '600', textAlign: 'right' },
  body: { fontSize: 15, textAlign: 'right', opacity: 0.7 },
});
