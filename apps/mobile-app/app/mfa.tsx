import { useState } from 'react';
import { Redirect } from 'expo-router';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, TextInput, View } from 'react-native';

import { redeemRecoveryCode } from '@argaman/api-client';
import {
  Button,
  ErrorPanel,
  Loading,
  PHONE_MFA_MESSAGES,
  answerPhoneTotp,
  displayMessage,
  mfaStepOf,
  useSession,
} from '@argaman/mobile-core';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The second step of signing in, on the phone (Doc 2 §19.2).
 *
 * The landing sends a management session here when the server says the
 * account has a factor this session has not answered. The six digits go from
 * this phone's own Supabase session to Supabase Auth; on success the session
 * is `aal2`, the provider adopts it and asks the server again, and the
 * landing opens the staff surface.
 *
 * A recovery code works here too, for a person whose authenticator was on a
 * phone they no longer have. Setting the factor up again happens on the web
 * (`packages/mobile-core/src/mfa.ts` says why).
 */
export default function MfaScreen() {
  const { actor, supabase, api, reloadActor, signOut } = useSession();

  const [mode, setMode] = useState<'code' | 'recovery'>('code');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (actor === null) return <Loading label="מזהה את החשבון…" />;
  // Answered, or nothing to answer: the landing decides where to go.
  if (mfaStepOf(actor) !== 'challenge' && !busy) return <Redirect href="/" />;

  // The server is asked again; its answer moves this screen on (above).
  const done = () => {
    setValue('');
    reloadActor();
  };

  const submit = () => {
    if (busy) return;
    setBusy(true);
    setError(null);

    const work =
      mode === 'code'
        ? answerPhoneTotp(supabase.auth, value).then((outcome) => {
            if (outcome.ok) done();
            else setError(PHONE_MFA_MESSAGES[outcome.problem]);
          })
        : redeemRecoveryCode(api, value).then(done, (thrown: unknown) => {
            setError(displayMessage(thrown));
          });

    work
      .catch(() => {
        setError(PHONE_MFA_MESSAGES.unexpected);
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const canSubmit = value.trim().length > 0 && !busy;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.form}>
        <Text style={styles.heading}>אימות דו-שלבי</Text>
        <Text style={styles.subheading}>
          {mode === 'code'
            ? 'פתחו את אפליקציית האימות והקלידו את הקוד בן שש הספרות שמופיע בה עבור ארגמן.'
            : 'הקלידו אחד מקודי השחזור שקיבלתם כשהגדרתם את האימות. כל קוד עובד פעם אחת, והאימות הקודם יוסר — הגדירו אותו מחדש במחשב.'}
        </Text>

        {error === null ? null : <ErrorPanel message={error} />}

        <TextInput
          testID="mfa-code"
          style={styles.input}
          value={value}
          onChangeText={setValue}
          autoCapitalize="characters"
          autoCorrect={false}
          keyboardType={mode === 'code' ? 'number-pad' : 'default'}
          textContentType="oneTimeCode"
          maxLength={mode === 'code' ? 7 : 64}
          editable={!busy}
          onSubmitEditing={submit}
        />

        <Button label={busy ? 'בודק…' : 'אימות הקוד'} onPress={submit} disabled={!canSubmit} />
        <Button
          label={mode === 'code' ? 'אין לי גישה לאפליקציה — קוד שחזור' : 'חזרה לקוד מהאפליקציה'}
          tone="secondary"
          onPress={() => {
            setMode(mode === 'code' ? 'recovery' : 'code');
            setValue('');
            setError(null);
          }}
        />
        <Button
          label="יציאה"
          tone="secondary"
          onPress={() => {
            void signOut();
          }}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', backgroundColor: palette.base },
  form: { padding: 24, gap: 10 },
  heading: { fontSize: T.screenTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'center' },
  subheading: { fontSize: T.body, textAlign: 'center', opacity: 0.7, marginBottom: 8 },
  input: {
    borderWidth: 1,
    borderColor: palette.sand,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: T.cardTitle,
    letterSpacing: 4,
    textAlign: 'center',
    backgroundColor: palette.white,
  },
});
