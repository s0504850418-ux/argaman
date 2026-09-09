import { Link } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

export default function DayViewScreen() {
  return (
    <View style={styles.container}>
      <Text style={styles.heading}>יום העבודה</Text>
      <Text style={styles.body}>מסך זה מאוכלס בשלב אפליקציית הטכנאי.</Text>
      <Link href="/sync" style={styles.link}>
        מצב סנכרון
      </Link>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 24, gap: 12 },
  heading: { fontSize: 22, fontWeight: '600', textAlign: 'right' },
  body: { fontSize: 15, textAlign: 'right', opacity: 0.7 },
  link: { fontSize: 15, textAlign: 'right', color: '#7c3aed' },
});
