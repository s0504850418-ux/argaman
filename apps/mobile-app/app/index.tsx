import { Redirect } from 'expo-router';
import { Text, View } from 'react-native';

import { nativeFonts, palette } from '@argaman/design-tokens';
import {
  Button,
  ErrorPanel,
  mfaStepOf,
  mustChoosePassword,
  surfaceFor,
  surfacePath,
  useSession,
  useUiProfile,
} from '@argaman/mobile-core';

import { BrandedLoading } from '@/components/branded-loading';

/**
 * The landing: one route, three destinations.
 *
 * The role is not on the device — it comes back from `GET /me` — so the app
 * waits for it here rather than guessing a surface and correcting itself
 * afterwards. Until the identity resolves the brand stands where the day
 * will be (Splash.html); if it cannot resolve there is the error, a retry,
 * and a way out.
 */
export default function LandingScreen() {
  const { actor, actorError, reloadActor, signOut } = useSession();
  const profile = useUiProfile();

  if (actorError !== null) {
    return (
      <View
        style={{
          flex: 1,
          padding: profile.space.screenPadding,
          gap: 10,
          justifyContent: 'center',
          backgroundColor: palette.base,
        }}
      >
        <ErrorPanel message={actorError} onRetry={reloadActor} />
        <Button
          label="יציאה"
          tone="secondary"
          onPress={() => {
            void signOut();
          }}
        />
      </View>
    );
  }

  if (actor === null) return <BrandedLoading label="מזהה את החשבון…" />;

  // The second factor (Doc 2 §19.2), before any surface: the server refuses
  // a management session every screen until it is answered.
  const step = mfaStepOf(actor);
  if (step === 'challenge') return <Redirect href="/mfa" />;
  if (step === 'enrol') {
    // Set up on the web, not here: the authenticator app is on this phone,
    // and a QR code on this screen cannot be scanned by it
    // (packages/mobile-core/src/mfa.ts).
    return (
      <View
        style={{
          flex: 1,
          padding: profile.space.screenPadding,
          gap: 10,
          justifyContent: 'center',
          backgroundColor: palette.base,
        }}
      >
        <Text
          style={{
            fontSize: profile.text.screenTitle,
            fontFamily: nativeFonts.heading.extrabold,
            color: palette.ink,
            textAlign: 'center',
          }}
        >
          נדרש אימות דו-שלבי
        </Text>
        <Text
          style={{
            fontSize: profile.text.body,
            fontFamily: nativeFonts.body.regular,
            color: palette.body,
            textAlign: 'right',
            lineHeight: Math.round(profile.text.body * 1.5),
          }}
        >
          חשבון הנהלה חייב אימות דו-שלבי. היכנסו למערכת ארגמן מהמחשב והגדירו אותו לפי ההוראות שעל
          המסך — זה לוקח כדקה. אחר כך חזרו לכאן ולחצו על ״בדיקה חוזרת״.
        </Text>
        <Button label="בדיקה חוזרת" onPress={reloadActor} />
        <Button
          label="יציאה"
          tone="secondary"
          onPress={() => {
            void signOut();
          }}
        />
      </View>
    );
  }

  // An initial password still to replace (DECISIONS.md §8): the mandatory
  // choose-a-new-password screen opens before any surface, after the second
  // factor — authentication finishes first, then the credential is replaced.
  if (mustChoosePassword(actor)) return <Redirect href="/choose-password" />;

  return <Redirect href={surfacePath(surfaceFor(actor))} />;
}
