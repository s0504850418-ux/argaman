import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { getMaintenanceCatalog } from '@argaman/api-client';
import { recordKey } from '@argaman/offline-core';
import { ErrorPanel, Loading, useSession } from '@argaman/mobile-core';

import { MaintenanceCatalogView } from '@/components/maintenance-catalog';
import { useFieldRead } from '@/lib/field-read';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * "מה נכלל": the maintenance catalog as a technician needs it on site
 * (DECISIONS.md §36) — what each tier includes and how much of it one hour
 * covers.
 *
 * Kept on the phone (owner instruction, round 2a item 0, 2026-09-29): every
 * read and the sync's prefetch keep it, so with no signal it opens as it was
 * last read. Only a phone that never read it says so.
 */
export default function FieldCatalogScreen() {
  const { api } = useSession();
  const state = useFieldRead(recordKey.maintenanceCatalog(), () => getMaintenanceCatalog(api));

  if (state.loading) return <Loading />;
  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'מחירון האחזקה לא נטען.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        כל תעריף שווה שעת עבודה אחת משעות המסלול החודשי. ההבדל הוא כמה עושים באותה שעה.
      </Text>
      <MaintenanceCatalogView catalog={state.data.data} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  padded: { padding: 16 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
