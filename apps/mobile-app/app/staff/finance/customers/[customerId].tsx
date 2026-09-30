import { useCallback } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getFinancialDashboard, listSites } from '@argaman/api-client';
import type { FinancialDashboard, SiteSummary } from '@argaman/api-client';
import { balanceDisplay } from '@argaman/client-core';
import { Empty, ListRow, formatMoney, useAsync, useSession } from '@argaman/mobile-core';

import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One customer's money (round 2c, principle 9): the customer's sites, each
 * with the same balance line the site's own screen leads with, each opening
 * that screen. A site with nothing open still appears, saying "אין יתרה" —
 * the customer's whole picture, not only the debts.
 */
export default function StaffCustomerMoneyScreen() {
  return (
    <OwnerOnly>
      <CustomerMoney />
    </OwnerOnly>
  );
}

interface CustomerMoneyPage {
  sites: SiteSummary[];
  dashboard: FinancialDashboard | null;
}

function CustomerMoney() {
  const { api } = useSession();
  const router = useRouter();
  const { customerId } = useLocalSearchParams<{ customerId: string }>();

  const load = useCallback(async (): Promise<CustomerMoneyPage> => {
    const [sitesPage, dashboard] = await Promise.all([
      listSites(api, { customer_id: customerId, limit: PAGE_LIMIT }),
      // The balances ride on the dashboard; a refused read costs them alone.
      getFinancialDashboard(api).catch(() => null),
    ]);
    return { sites: sitesPage.items, dashboard };
  }, [api, customerId]);
  const state = useAsync(load, [api, customerId]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Loaded state={state} notFound="כספי הלקוח לא נטענו.">
        {(page) => {
          const balances = new Map(
            (page.dashboard?.receivables.by_site ?? []).map((row) => [
              row.site_id,
              row.outstanding_balance,
            ]),
          );
          const first = page.sites[0];
          return (
            <>
              {first === undefined ? null : (
                <Text style={styles.heading}>{first.customer_name}</Text>
              )}
              <Text style={styles.hint}>
                הסניפים של הלקוח, כל אחד עם היתרה שלו. לחיצה פותחת את כספי הסניף.
              </Text>
              {page.sites.length === 0 ? (
                <Empty label="ללקוח הזה אין סניפים." />
              ) : (
                page.sites.map((site) => (
                  <ListRow
                    key={site.id}
                    title={site.name}
                    line2={siteBalanceLine(balances.get(site.id))}
                    onPress={() => router.push(`/staff/finance/sites/${site.id}`)}
                  />
                ))
              )}
            </>
          );
        }}
      </Loaded>
    </ScrollView>
  );
}

/** "חוב ‎₪X", "יתרת זכות ‎₪X" or "אין יתרה" — the shared reading of a balance. */
function siteBalanceLine(balance: string | undefined): string {
  if (balance === undefined) return 'אין יתרה';
  const shown = balanceDisplay(balance, { owed: 'חוב' });
  return `${shown.label} ${formatMoney(shown.amount)}`;
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
