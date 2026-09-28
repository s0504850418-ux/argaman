import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listSiteCharges, listSites } from '@argaman/api-client';
import {
  Card,
  Empty,
  ErrorPanel,
  Loading,
  Note,
  Row,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { ACCOUNT_OWNER_ONLY, balanceDisplay, isAccountOwner } from '@argaman/client-core';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/**
 * What each branch owes, and the way in to why.
 *
 * The balance is the server's figure, not a sum of the rows on the page: it is
 * every unpaid charge including VAT, less every credit note for the site. Two
 * numbers that disagree — one totalled here and one computed there — would be
 * worse than one, and a paginated list can only ever total part of the truth.
 *
 * Account owner only, and refused rather than empty for anyone else. Money is
 * the one thing the customer half of the matrix withholds from a site employee.
 */

/**
 * Enough sites for the balances to be worth fetching in one go.
 *
 * One small request per site, run together. Beyond this the screen says so
 * rather than issuing sixty requests from a phone, and the sites past the cut
 * are still reachable through their own screens.
 */
const BALANCE_SITES = 25;

export default function FinanceScreen() {
  const { api, actor } = useSession();
  const router = useRouter();
  const mayRead = isAccountOwner(actor);

  const load = useCallback(async () => {
    if (!mayRead) return null;

    const sites = await listSites(api, { limit: BALANCE_SITES });
    const balances = await Promise.all(
      sites.items.map(async (site) => {
        const charges = await listSiteCharges(api, site.id, { limit: 1 });
        return { site, balance: charges.outstanding_balance };
      }),
    );
    return { balances, truncated: sites.meta.next_cursor != null };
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
          message={state.error ?? 'לא ניתן לטעון את היתרות.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const { balances, truncated } = state.data;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {balances.length === 0 ? (
        <Empty label="אין סניפים להצגה." />
      ) : (
        balances.map(({ site, balance }) => (
          <Card key={site.id} onPress={() => router.push(`/portal/finance/${site.id}`)}>
            <Text style={styles.title}>{site.name}</Text>
            <Text style={styles.meta}>{site.address}</Text>
            <Row
              label={balanceDisplay(balance).label}
              value={formatMoney(balanceDisplay(balance).amount)}
            />
          </Card>
        ))
      )}

      {truncated ? <Note>מוצגות היתרות של {String(BALANCE_SITES)} הסניפים הראשונים.</Note> : null}

      <Note>
        היתרה כוללת מע״מ ומקזזת זיכויים שניתנו. תשלום נרשם על ידי ההנהלה, ולכן אינו מתבצע
        מהאפליקציה.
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
