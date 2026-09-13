import { useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, TextInput, View } from 'react-native';

import { Button, ErrorPanel, useSession } from '@argaman/mobile-core';

/**
 * Sign-in.
 *
 * One form for every role. Which surface opens afterwards is decided from the
 * identity the server resolves, not from anything typed here, so the form has
 * nothing to ask beyond the credentials.
 *
 * The failure message is the same whatever went wrong. Distinguishing an
 * unknown address from a wrong password turns this form into a way of
 * discovering who has an account.
 */
export default function SignInScreen() {
  const { signIn } = useSession();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = () => {
    if (busy) return;
    setBusy(true);
    setError(null);

    signIn(email, password)
      .then((result) => {
        // On success the auth state change redirects; there is nothing to do
        // here, and navigating as well would race with it.
        if (!result.ok) setError(result.message);
      })
      .catch(() => {
        setError('לא ניתן להתחבר כרגע. בדקו את החיבור לרשת.');
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const canSubmit = email.trim().length > 0 && password.length > 0 && !busy;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.form}>
        <Text style={styles.heading}>ארגמן</Text>
        <Text style={styles.subheading}>כניסה למערכת</Text>

        {error === null ? null : <ErrorPanel message={error} />}

        <Text style={styles.label}>דואר אלקטרוני</Text>
        <TextInput
          testID="email"
          style={styles.input}
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="emailAddress"
          editable={!busy}
        />

        <Text style={styles.label}>סיסמה</Text>
        <TextInput
          testID="password"
          style={styles.input}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          textContentType="password"
          editable={!busy}
          onSubmitEditing={submit}
        />

        <Button label={busy ? 'מתחבר…' : 'כניסה'} onPress={submit} disabled={!canSubmit} />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', backgroundColor: '#faf9fb' },
  form: { padding: 24, gap: 10 },
  heading: { fontSize: 26, fontWeight: '700', textAlign: 'center' },
  subheading: { fontSize: 15, textAlign: 'center', opacity: 0.6, marginBottom: 12 },
  label: { fontSize: 14, textAlign: 'right', opacity: 0.7 },
  input: {
    borderWidth: 1,
    borderColor: '#d8d3e0',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    textAlign: 'right',
    backgroundColor: '#ffffff',
  },
});
