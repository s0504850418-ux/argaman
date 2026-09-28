import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listSites } from '@argaman/api-client';
import { Card, Empty, ErrorPanel, Loading, Note, useAsync, useSession } from '@argaman/mobile-core';

import { ACCOUNT_OWNER_ONLY, isAccountOwner } from '@argaman/client-core';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/**
 * Which branch's plan to look at.
 *
 * The plan is per site, not per customer: a company can hold a weekly plan on
 * one branch and a fortnightly one on another, and the visits generated for
 * each follow its own terms. So the way in is the site.
 *
 * Account owner only, because the plan carries its price.
 */
export default function PlanSitesScreen() {
  const { api, actor } = useSession();
  const router = useRouter();
  const mayRead = isAccountOwner(actor);

  const load = useCallback(async () => {
    if (!mayRead) return null;
    return listSites(api, { limit: 100 });
  }, [api, mayRead]);

  const state = useAsync(load, [api, mayRead]);

  if (!mayRead) {
    return (
      <View style={styles.padded}>
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </View>
    );
  }

  if (state.loading) return <Loading />;

  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'לא ניתן לטעון את הסניפים.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const sites = state.data.items;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {sites.length === 0 ? (
        <Empty label="אין סניפים להצגה." />
      ) : (
        sites.map((site) => (
          <Card key={site.id} onPress={() => router.push(`/portal/plan/${site.id}`)}>
            <Text style={styles.title}>{site.name}</Text>
            <Text style={styles.meta}>{site.address}</Text>
          </Card>
        ))
      )}
      <Note>
        שינוי מסלול או הקפאה מתבצעים מול המשרד ובכפוף לתנאי ההתקשרות. המסלול מוצג כאן לקריאה בלבד.
      </Note>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  meta: { fontSize: T.help, textAlign: 'right', opacity: 0.6 },
});
