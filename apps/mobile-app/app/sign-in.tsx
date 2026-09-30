import logo from '../assets/argaman-logo.png';
import { useState } from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { Lock } from 'lucide-react-native';

import { OFFICE_PHONE, nativeFonts, palette, radii } from '@argaman/design-tokens';
import {
  Button,
  ErrorPanel,
  Field,
  PasswordField,
  useSession,
  useUiProfile,
} from '@argaman/mobile-core';

/**
 * Sign-in (Login.html): the logo, a welcome, two fields on white with the
 * show-password eye, the forgot-password path, and the office telephone at
 * the foot. No self-registration and no third-party sign-in — accounts are
 * opened by the office alone.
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
  const { signIn, requestPasswordReset } = useSession();
  const profile = useUiProfile();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);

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

  const forgot = () => {
    if (busy) return;
    setError(null);
    setNotice(null);
    if (email.trim() === '') {
      setError('כתבו את כתובת הדוא״ל ואז לחצו על ״שכחתי סיסמה״.');
      return;
    }
    setBusy(true);
    requestPasswordReset(email.trim())
      // One sentence either way: whether an address is registered is not
      // something this form discloses.
      .then(() => {
        setNotice('אם הכתובת רשומה, נשלח אליה קישור לאיפוס הסיסמה.');
      })
      .catch(() => {
        setNotice('אם הכתובת רשומה, נשלח אליה קישור לאיפוס הסיסמה.');
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const canSubmit = email.trim().length > 0 && password.length > 0 && !busy;
  const text = profile.text;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: palette.base }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          padding: profile.space.screenPadding + 8,
          gap: 16,
        }}
      >
        <View style={{ alignItems: 'center', gap: 14 }}>
          <Image
            source={logo}
            accessibilityLabel="ארגמן"
            style={{ width: 168, height: 146, resizeMode: 'contain' }}
          />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <Text
              style={{
                fontSize: text.screenTitle,
                fontFamily: nativeFonts.heading.extrabold,
                color: palette.ink,
              }}
            >
              ברוכים הבאים
            </Text>
            <Text
              style={{
                fontSize: text.label,
                fontFamily: nativeFonts.body.regular,
                color: palette.muted,
              }}
            >
              היכנסו עם החשבון שקיבלתם מהמשרד
            </Text>
          </View>
        </View>

        {error === null ? null : <ErrorPanel message={error} />}
        {notice === null ? null : (
          <Text
            style={{
              fontSize: text.body,
              fontFamily: nativeFonts.body.semibold,
              color: palette.successText,
              textAlign: 'right',
              backgroundColor: palette.mint,
              borderRadius: radii.md,
              paddingVertical: 10,
              paddingHorizontal: 14,
            }}
          >
            {notice}
          </Text>
        )}

        <Field
          label="דוא״ל"
          value={email}
          onChangeText={setEmail}
          editable={!busy}
          keyboardType="email-address"
          testID="email"
        />

        <View style={{ gap: 6 }}>
          <PasswordField
            label="סיסמה"
            value={password}
            onChangeText={setPassword}
            editable={!busy}
            onSubmitEditing={submit}
            testID="password"
          />
          <Pressable
            accessibilityRole="button"
            onPress={forgot}
            style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}
          >
            <Text
              style={{
                fontSize: text.label,
                fontFamily: nativeFonts.heading.bold,
                color: palette.blueDeep,
              }}
            >
              שכחתי סיסמה
            </Text>
          </Pressable>
        </View>

        <Button
          label={busy ? 'מתחבר…' : 'כניסה'}
          onPress={submit}
          disabled={!canSubmit}
          size="lg"
        />

        <View
          style={{
            flexDirection: 'row-reverse',
            alignItems: 'center',
            gap: 10,
            backgroundColor: palette.white,
            borderWidth: 1,
            borderColor: palette.line,
            borderRadius: radii.md,
            padding: 12,
          }}
        >
          <Lock color={palette.blueDeep} size={20} />
          <Text
            style={{
              flex: 1,
              fontSize: text.help,
              fontFamily: nativeFonts.body.regular,
              color: palette.muted,
              textAlign: 'right',
            }}
          >
            אין הרשמה עצמית. חשבונות נפתחים על ידי המשרד בלבד.
          </Text>
        </View>

        <View style={{ alignItems: 'center', gap: 4 }}>
          <Text
            style={{
              fontSize: text.help,
              fontFamily: nativeFonts.body.regular,
              color: palette.placeholder,
            }}
          >
            צריכים עזרה?{' '}
            <Text
              accessibilityRole="link"
              onPress={() => {
                void Linking.openURL(`tel:${OFFICE_PHONE.replaceAll('-', '')}`);
              }}
              style={{ fontFamily: nativeFonts.heading.bold, color: palette.blueDeep }}
            >
              {OFFICE_PHONE}
            </Text>
          </Text>
          <Text
            style={{
              fontSize: text.help,
              fontFamily: nativeFonts.body.regular,
              color: palette.placeholder,
            }}
          >
            ארגמן · פתרונות תחזוקה ותיקונים לעסק
          </Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
