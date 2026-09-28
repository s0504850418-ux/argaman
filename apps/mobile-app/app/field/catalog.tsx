import { useCallback } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { getMaintenanceCatalog } from '@argaman/api-client';
import { ErrorPanel, Loading, isOffline, useAsync, useSession } from '@argaman/mobile-core';

import { MaintenanceCatalogView } from '@/components/maintenance-catalog';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * "מה נכלל": the maintenance catalog as a technician needs it on site
 * (DECISIONS.md §36) — what each tier includes and how much of it one hour
 * covers.
 *
 * Read live. The catalog is not part of the day's offline copy, so without a
 * connection the screen says so rather than showing nothing.
 */
export default function FieldCatalogScreen() {
  const { api } = useSession();
  const load = useCallback(() => getMaintenanceCatalog(api), [api]);
  const state = useAsync(load, [api]);

  if (state.loading) return <Loading />;
  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={
            isOffline(state.cause)
              ? 'מחירון האחזקה נפתח רק עם חיבור לרשת.'
              : (state.error ?? 'מחירון האחזקה לא נטען.')
          }
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        כל תעריף שווה שעת עבודה אחת מהמכסה החודשית. ההבדל הוא כמה עושים באותה שעה.
      </Text>
      <MaintenanceCatalogView catalog={state.data} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  padded: { padding: 16 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
