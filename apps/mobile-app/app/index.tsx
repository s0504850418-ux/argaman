import { Redirect } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import {
  Button,
  ErrorPanel,
  Loading,
  mfaStepOf,
  surfaceFor,
  surfacePath,
  useSession,
} from '@argaman/mobile-core';

/**
 * The landing: one route, three destinations.
 *
 * The role is not on the device — it comes back from `GET /me` — so the app
 * waits for it here rather than guessing a surface and correcting itself
 * afterwards. Until the identity resolves there is a spinner; if it cannot
 * resolve there is the error, a retry, and a way out.
 */
export default function LandingScreen() {
  const { actor, actorError, reloadActor, signOut } = useSession();

  if (actorError !== null) {
    return (
      <View style={styles.padded}>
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

  if (actor === null) return <Loading label="מזהה את החשבון…" />;

  // The second factor (Doc 2 §19.2), before any surface: the server refuses
  // a management session every screen until it is answered.
  const step = mfaStepOf(actor);
  if (step === 'challenge') return <Redirect href="/mfa" />;
  if (step === 'enrol') {
    // Set up on the web, not here: the authenticator app is on this phone,
    // and a QR code on this screen cannot be scanned by it
    // (packages/mobile-core/src/mfa.ts).
    return (
      <View style={styles.padded}>
        <Text style={styles.heading}>נדרש אימות דו-שלבי</Text>
        <Text style={styles.body}>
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

  return <Redirect href={surfacePath(surfaceFor(actor))} />;
}

const styles = StyleSheet.create({
  padded: { flex: 1, padding: 16, gap: 10, justifyContent: 'center' },
  heading: { fontSize: 20, fontWeight: '700', textAlign: 'center' },
  body: { fontSize: 15, textAlign: 'right', lineHeight: 22 },
});
