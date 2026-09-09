import { StyleSheet, Text, View } from 'react-native';

export default function SignInScreen() {
  return (
    <View style={styles.container}>
      <Text style={styles.heading}>כניסה</Text>
      <Text style={styles.body}>ההתחברות מחוברת ל-Supabase Auth בשלב ה-Auth.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
  heading: { fontSize: 22, fontWeight: '600', textAlign: 'right' },
  body: { fontSize: 15, textAlign: 'right', opacity: 0.7 },
});
