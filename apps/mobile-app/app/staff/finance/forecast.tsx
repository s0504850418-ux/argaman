import { useCallback } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getFinancialDashboard } from '@argaman/api-client';
import {
  Empty,
  ListRow,
  formatIsoDate,
  formatMoney,
  formatMonth,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { PLAN_TYPE_LABELS, hebrewCount, labelFor } from '@argaman/shared-types';

import { Loaded, OwnerOnly } from '@/components/staff-ui';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The monthly billing forecast, per site (round 2c): what the billing run on
 * the first of next month will issue — the plans in force that day, billing
 * in advance. A plan that changes on the 1st is counted at its new price;
 * leads and quotes are not counted. Opened from the money screen's counter,
 * or from one site's money screen with that site alone.
 */
export default function StaffBillingForecastScreen() {
  return (
    <OwnerOnly>
      <Forecast />
    </OwnerOnly>
  );
}

function Forecast() {
  const { api } = useSession();
  const router = useRouter();
  const { site_id: siteId } = useLocalSearchParams<{ site_id?: string }>();

  const load = useCallback(() => getFinancialDashboard(api), [api]);
  const state = useAsync(load, [api]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Loaded state={state} notFound="צפי החיובים לא נטען.">
        {(dashboard) => {
          const next = dashboard.expected_billing.next_period;
          const rows =
            siteId === undefined || siteId === ''
              ? next.by_site
              : next.by_site.filter((row) => row.site_id === siteId);
          return (
            <>
              <Text style={styles.heading}>
                {`צפי חיובים חודשי · ${formatMoney(next.monthly_total)}`}
              </Text>
              {/* The one short line (round 2c): what the run on the 1st issues. */}
              <Text style={styles.hint}>
                {`מה שהרצת החיובים תנפיק ב־${formatIsoDate(next.period_start)} (חיוב מראש), לפי ${hebrewCount(next.plan_count, 'מסלול אחד שיהיה בתוקף', 'מסלולים שיהיו בתוקף')} ב${formatMonth(next.period_start)} — בלי לידים והצעות.`}
              </Text>
              {rows.length === 0 ? (
                <Empty
                  label={
                    siteId === undefined || siteId === ''
                      ? 'אין מסלולים בתוקף.'
                      : 'לסניף הזה אין מסלול שייכנס לחיוב הבא.'
                  }
                />
              ) : (
                rows.map((row) => (
                  <ListRow
                    key={row.plan_id}
                    title={row.site_name}
                    {...(row.billable ? {} : { badge: 'לא נספר — מחיר אפס' })}
                    line2={`${labelFor(PLAN_TYPE_LABELS, row.plan_type)} · ${formatMoney(row.monthly_price)} לחודש`}
                    line3={`בתוקף מ־${formatIsoDate(row.valid_from)}`}
                    onPress={() => router.push(`/staff/customers/${row.site_id}`)}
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

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
