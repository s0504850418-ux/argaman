import { useCallback } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getSite, listSiteCharges } from '@argaman/api-client';
import {
  ListRow,
  formatInstant,
  formatMoney,
  useAsync,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { CHARGE_TYPE_LABELS, labelFor, paymentMethodLabel } from '@argaman/shared-types';

import { OwnerOnly, PagedList } from '@/components/staff-ui';
import { PAGE_LIMIT, siteLabel } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The site's receipts: one row per charge that was paid — when, how much,
 * by what means, in the shared Hebrew wording. A charge is settled in full
 * or not at all, so a paid charge is exactly one receipt. Pressing a row
 * opens the charge it settled.
 */
export default function StaffSiteReceiptsScreen() {
  return (
    <OwnerOnly>
      <SiteReceipts />
    </OwnerOnly>
  );
}

function SiteReceipts() {
  const { api } = useSession();
  const router = useRouter();
  const { siteId } = useLocalSearchParams<{ siteId: string }>();

  const loadSite = useCallback(() => getSite(api, siteId).catch(() => null), [api, siteId]);
  const site = useAsync(loadSite, [api, siteId]);
  const receipts = usePagedList(
    (cursor) => listSiteCharges(api, siteId, { status: 'paid', cursor, limit: PAGE_LIMIT }),
    [api, siteId],
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {site.data == null ? null : <Text style={styles.heading}>{siteLabel(site.data)}</Text>}
      <Text style={styles.hint}>כסף שהתקבל בפועל. כל שורה נפתחת לחיוב ששולם.</Text>

      <PagedList
        state={receipts}
        empty="טרם התקבלו תשלומים מהסניף הזה."
        notLoaded="התקבולים לא נטענו."
      >
        {(items) =>
          items.map((charge) => (
            <ListRow
              key={charge.id}
              title={`${formatMoney(charge.total)} · ${paymentMethodLabel(charge.payment_method)}`}
              line2={`התקבל ${formatInstant(charge.paid_at)} · ${labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}`}
              onPress={() => router.push(`/staff/finance/sites/${siteId}/${charge.id}`)}
            />
          ))
        }
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
