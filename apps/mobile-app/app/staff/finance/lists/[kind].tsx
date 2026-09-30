import { useCallback } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getFinancialDashboard } from '@argaman/api-client';
import type { FinancialDashboard } from '@argaman/api-client';
import { compare, isValidIsoDate } from '@argaman/business-rules';
import { balanceDisplay } from '@argaman/client-core';
import {
  Empty,
  ListRow,
  formatInstant,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { hebrewCount, paymentMethodLabel } from '@argaman/shared-types';

import { Loaded, OwnerOnly } from '@/components/staff-ui';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The list behind one of the money screen's counters (round 2c): the sites
 * composing the open debts, the sites in credit, or the receipts of the
 * period. The figures are the dashboard's own — this screen only lays one of
 * its lists out and opens each row's record.
 */
export default function StaffFinanceListScreen() {
  return (
    <OwnerOnly>
      <FinanceList />
    </OwnerOnly>
  );
}

function FinanceList() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ kind: string; from?: string; to?: string }>();
  const kind = params.kind;
  const from = isValidIsoDate(params.from ?? '') ? params.from : undefined;
  const to = isValidIsoDate(params.to ?? '') ? params.to : undefined;

  const load = useCallback(() => getFinancialDashboard(api, { from, to }), [api, from, to]);
  const state = useAsync(load, [api, from, to]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Loaded state={state} notFound="נתוני הכספים לא נטענו.">
        {(dashboard) => {
          if (kind === 'debts') return <DebtSites dashboard={dashboard} push={router.push} />;
          if (kind === 'credits') return <CreditSites dashboard={dashboard} push={router.push} />;
          if (kind === 'receipts') return <Receipts dashboard={dashboard} push={router.push} />;
          return <Empty label="הרשימה הזו אינה מוכרת." />;
        }}
      </Loaded>
    </ScrollView>
  );
}

/** Sites in debt, the largest first, each opening the site's money. */
function DebtSites({
  dashboard,
  push,
}: {
  dashboard: FinancialDashboard;
  push: (href: string) => void;
}) {
  const rows = dashboard.receivables.by_site
    .filter((row) => !row.in_credit)
    .sort((left, right) => compare(right.outstanding_balance, left.outstanding_balance));
  return (
    <>
      <Text style={styles.heading}>
        {`חובות פתוחים · ${formatMoney(dashboard.receivables.owed_total)}`}
      </Text>
      <Text style={styles.hint}>
        {`${hebrewCount(dashboard.receivables.owed_site_count, 'סניף אחד חייב', 'סניפים חייבים')} · חיובים שלא שולמו כולל מע״מ, בניכוי זיכויי אותו סניף — נכון לעכשיו, בלי קשר לחלון התקופה`}
      </Text>
      {rows.length === 0 ? (
        <Empty label="אין חובות פתוחים." />
      ) : (
        rows.map((row) => (
          <ListRow
            key={row.site_id}
            title={row.site_name}
            line2={`חוב ${formatMoney(balanceDisplay(row.outstanding_balance, { owed: 'חוב' }).amount)}`}
            onPress={() => push(`/staff/finance/sites/${row.site_id}`)}
          />
        ))
      )}
    </>
  );
}

/** Sites whose credits exceed what is unpaid — money the customer holds. */
function CreditSites({
  dashboard,
  push,
}: {
  dashboard: FinancialDashboard;
  push: (href: string) => void;
}) {
  const rows = dashboard.receivables.by_site.filter((row) => row.in_credit);
  return (
    <>
      <Text style={styles.heading}>
        {`יתרות זכות · ${formatMoney(dashboard.receivables.credit_total)}`}
      </Text>
      <Text style={styles.hint}>
        סניפים שזיכוייהם עולים על מה שלא שולם. יתרה לזכות הלקוח — לא מקוזזת מהחובות.
      </Text>
      {rows.length === 0 ? (
        <Empty label="אין יתרות זכות." />
      ) : (
        rows.map((row) => {
          const shown = balanceDisplay(row.outstanding_balance);
          return (
            <ListRow
              key={row.site_id}
              title={row.site_name}
              line2={`${shown.label} ${formatMoney(shown.amount)}`}
              onPress={() => push(`/staff/finance/sites/${row.site_id}`)}
            />
          );
        })
      )}
    </>
  );
}

/** The receipts of the period, each opening the charge it settled. */
function Receipts({
  dashboard,
  push,
}: {
  dashboard: FinancialDashboard;
  push: (href: string) => void;
}) {
  return (
    <>
      <Text style={styles.heading}>{`תקבולים · ${formatMoney(dashboard.receipts.total)}`}</Text>
      <Text style={styles.hint}>
        {`${hebrewCount(dashboard.receipts.payment_count, 'תשלום אחד שהתקבל בפועל', 'תשלומים שהתקבלו בפועל')} בתקופה, מתוך יומן התשלומים. כל שורה נפתחת לחיוב ששולם.`}
      </Text>
      {dashboard.receipts.items.length === 0 ? (
        <Empty label="לא התקבלו תשלומים בתקופה הזו." />
      ) : (
        dashboard.receipts.items.map((row) => (
          <ListRow
            key={row.id}
            title={row.site_name}
            line2={`${formatInstant(row.paid_at)} · ${formatMoney(row.amount)} · ${paymentMethodLabel(row.method)}`}
            onPress={() => push(`/staff/finance/sites/${row.site_id}/${row.charge_id}`)}
          />
        ))
      )}
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
