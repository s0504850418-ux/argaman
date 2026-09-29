import { useState } from 'react';
import { Redirect } from 'expo-router';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text } from 'react-native';

import { confirmPasswordChanged } from '@argaman/api-client';
import {
  Button,
  ErrorPanel,
  Loading,
  PasswordField,
  mustChoosePassword,
  useSession,
} from '@argaman/mobile-core';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;

/**
 * "בחירת סיסמה חדשה" — the mandatory first screen of an account signed in
 * with a management-issued initial password (DECISIONS.md §8, round 2b
 * item 6).
 *
 * The landing and every surface gate redirect here while `GET /me` says
 * `must_change_password`, so no field, staff or portal screen can open
 * first. The new password goes from this phone's own Supabase session
 * straight to Supabase Auth (`auth.updateUser`), exactly the way the web's
 * set-password page works; then `PATCH /me/preferences` tells the API the
 * change happened, the actor is re-read, and the landing opens the person's
 * surface. No password ever travels to the Argaman API.
 */

const MIN_LENGTH = 8;

/** Supabase's own refusals, in the person's language. */
function updateProblem(error: { code?: string | undefined; name?: string | undefined }): string {
  if (error.code === 'same_password') {
    return 'הסיסמה החדשה זהה לסיסמה הראשונית. בחרו סיסמה אחרת.';
  }
  if (error.code === 'weak_password') {
    return 'הסיסמה חלשה מדי. בחרו סיסמה ארוכה ומגוונת יותר.';
  }
  if (error.name === 'AuthRetryableFetchError') {
    return 'אין חיבור לרשת. התחברו לרשת ונסו שוב.';
  }
  return 'שמירת הסיסמה נכשלה. נסו שוב בעוד מספר דקות.';
}

export default function ChoosePasswordScreen() {
  const { actor, supabase, api, reloadActor, signOut } = useSession();

  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The provider half succeeded once: a retry then only clears the flag,
  // so a failed PATCH cannot wedge the screen behind `same_password`.
  const [passwordSaved, setPasswordSaved] = useState(false);

  if (actor === null) return <Loading label="מזהה את החשבון…" />;
  // Chosen, or nothing to choose: the landing decides where to go.
  if (!mustChoosePassword(actor) && !busy) return <Redirect href="/" />;

  const submit = () => {
    if (busy) return;
    if ([...password].length < MIN_LENGTH) {
      setError(`הסיסמה צריכה להכיל לפחות ${String(MIN_LENGTH)} תווים.`);
      return;
    }
    if (password !== confirmation) {
      setError('שתי הסיסמאות שהוזנו אינן זהות.');
      return;
    }

    setBusy(true);
    setError(null);

    const save = async () => {
      if (!passwordSaved) {
        const { error: updateError } = await supabase.auth.updateUser({ password });
        if (updateError !== null) {
          setError(updateProblem(updateError));
          return;
        }
        setPasswordSaved(true);
      }
      // The flag comes down (PATCH /me/preferences, no password on the wire),
      // the actor is re-read, and the redirect above opens the surface.
      await confirmPasswordChanged(api);
      reloadActor();
    };

    save()
      .catch(() => {
        setError('שמירת הסיסמה נכשלה. נסו שוב בעוד מספר דקות.');
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const canSubmit = password.length > 0 && confirmation.length > 0 && !busy;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.form}>
        <Text style={styles.heading}>בחירת סיסמה חדשה</Text>
        <Text style={styles.subheading}>
          נכנסתם עם סיסמה ראשונית שקיבלתם מההנהלה. כדי להמשיך יש לבחור עכשיו סיסמה חדשה משלכם —
          הסיסמה הראשונית תפסיק לעבוד, ואף מסך לא ייפתח לפני כן.
        </Text>

        {error === null ? null : <ErrorPanel message={error} />}

        <PasswordField
          label="סיסמה חדשה"
          value={password}
          onChangeText={setPassword}
          editable={!busy}
        />
        <PasswordField
          label="אימות הסיסמה"
          value={confirmation}
          onChangeText={setConfirmation}
          editable={!busy}
          onSubmitEditing={submit}
        />
        <Text style={styles.hint}>{`לפחות ${String(MIN_LENGTH)} תווים.`}</Text>

        <Button
          label={busy ? 'שומר…' : 'שמירת הסיסמה'}
          onPress={submit}
          disabled={!canSubmit}
          size="lg"
        />
        <Button
          label="יציאה"
          tone="secondary"
          onPress={() => {
            void signOut();
          }}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: palette.base },
  form: { flexGrow: 1, justifyContent: 'center', padding: 24, gap: 10 },
  heading: {
    fontSize: T.screenTitle,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'center',
  },
  subheading: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.regular,
    color: palette.body,
    textAlign: 'right',
    marginBottom: 8,
  },
  hint: {
    fontSize: T.help,
    fontFamily: nativeFonts.body.regular,
    color: palette.muted,
    textAlign: 'right',
  },
});
