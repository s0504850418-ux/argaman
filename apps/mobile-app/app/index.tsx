import { Redirect } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import {
  Button,
  ErrorPanel,
  Loading,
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

  return <Redirect href={surfacePath(surfaceFor(actor))} />;
}

const styles = StyleSheet.create({
  padded: { flex: 1, padding: 16, gap: 10, justifyContent: 'center' },
});
