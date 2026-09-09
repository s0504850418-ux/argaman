import { StyleSheet, Text, View } from 'react-native';

export default function HomeScreen() {
  return (
    <View style={styles.container}>
      <Text style={styles.heading}>ארגמן</Text>
      <Text style={styles.body}>מסך זה מאוכלס בשלב אפליקציית הלקוח.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 24, gap: 12 },
  heading: { fontSize: 22, fontWeight: '600', textAlign: 'right' },
  body: { fontSize: 15, textAlign: 'right', opacity: 0.7 },
});
