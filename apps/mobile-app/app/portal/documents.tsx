import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { FlatList, StyleSheet, View } from 'react-native';

import { listPortalDocuments } from '@argaman/api-client';
import type { PortalDocument } from '@argaman/api-client';
import { isAccountOwner } from '@argaman/client-core';
import {
  Empty,
  ErrorPanel,
  LoadMore,
  Loading,
  Note,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';

import { PortalDocumentCard } from '@/components/portal-documents';

import { palette } from '@argaman/design-tokens';

/**
 * "מסמכים" — every document of the customer's sites, newest first, page by
 * page (owner instruction, round 2a item 8b, 2026-09-29).
 *
 * A document is a record the portal already shows, listed together: a
 * completed visit (its report), and for the account owner a charge and a
 * payment. No file stands behind any of them, so each opens the record's own
 * screen — the visit, or the charge under its site.
 */
export default function DocumentsScreen() {
  const { api, actor } = useSession();
  const router = useRouter();
  const mayReadMoney = isAccountOwner(actor);

  const load = useCallback(
    (cursor: string | null) => listPortalDocuments(api, { cursor, limit: 50 }),
    [api],
  );
  const state = usePagedList(load, [api]);

  if (state.loading) return <Loading />;

  if (state.error !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      </View>
    );
  }

  return (
    <FlatList<PortalDocument>
      data={state.items}
      keyExtractor={(document) => `${document.kind}-${document.id}`}
      contentContainerStyle={styles.list}
      ListEmptyComponent={<Empty label="אין עדיין מסמכים להצגה." />}
      ListFooterComponent={
        <>
          <LoadMore state={state} />
          {mayReadMoney ? null : <Note>חיובים ותשלומים פתוחים לבעל החשבון הראשי בארגון שלכם.</Note>}
        </>
      }
      renderItem={({ item }) => (
        <PortalDocumentCard document={item} onOpen={(href) => router.push(href)} />
      )}
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
});
