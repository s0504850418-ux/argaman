import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getSite, listSiteCharges } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  Empty,
  Note,
  Row,
  formatInstant,
  formatIsoDate,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  CHARGE_STATUSES,
  CHARGE_STATUS_LABELS,
  CHARGE_TYPE_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { ChargeStatus } from '@argaman/shared-types';

import { FilterRow, Loaded, OwnerOnly } from '@/components/staff-ui';
import { orDash, siteLabel } from '@/lib/staff';

/**
 * Everything one site has been charged, and what it still owes.
 *
 * The balance is the site's whole balance and not the total of this page:
 * every unpaid charge including VAT, less every credit note, whatever the
 * filter. Saying so matters, because a filtered list beside a full balance is
 * exactly what somebody adds up by hand and then disbelieves.
 */
export default function StaffSiteChargesScreen() {
  return (
    <OwnerOnly>
      <SiteCharges />
    </OwnerOnly>
  );
}

function SiteCharges() {
  const { api } = useSession();
  const router = useRouter();
  const { siteId } = useLocalSearchParams<{ siteId: string }>();
  const [status, setStatus] = useState<ChargeStatus | null>(null);

  const load = useCallback(async () => {
    const [charges, site] = await Promise.all([
      listSiteCharges(api, siteId, { status: status ?? undefined, limit: 50 }),
      getSite(api, siteId).catch(() => null),
    ]);
    return { charges, site };
  }, [api, siteId, status]);
  const state = useAsync(load, [api, siteId, status]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Loaded state={state} notFound="החיובים לא נטענו.">
        {({ charges, site }) => (
          <>
            {site === null ? null : <Text style={styles.heading}>{siteLabel(site)}</Text>}
            <Card>
              <Row label="יתרה פתוחה של האתר" value={formatMoney(charges.outstanding_balance)} />
              <Text style={styles.hint}>
                כל החיובים שלא שולמו כולל מע״מ, בניכוי הזיכויים — ולא רק מה שמוצג במסך הזה
              </Text>
            </Card>

            <Button
              label="כרטיס האתר"
              tone="secondary"
              onPress={() => router.push(`/staff/customers/${siteId}`)}
            />

            <FilterRow>
              <Chip label="הכול" active={status === null} onPress={() => setStatus(null)} />
              {CHARGE_STATUSES.map((value) => (
                <Chip
                  key={value}
                  label={CHARGE_STATUS_LABELS[value]}
                  active={status === value}
                  onPress={() => setStatus(value)}
                />
              ))}
            </FilterRow>

            {charges.items.length === 0 ? (
              <Empty label="אין חיובים שעונים על הסינון הזה." />
            ) : (
              charges.items.map((charge) => (
                <Card
                  key={charge.id}
                  onPress={() => router.push(`/staff/finance/sites/${siteId}/${charge.id}`)}
                >
                  <Text style={styles.title}>
                    {labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}
                  </Text>
                  <Row label="תיאור" value={orDash(charge.description)} />
                  <Row
                    label="תקופה"
                    value={
                      charge.billing_period_start === null
                        ? '—'
                        : `${formatIsoDate(charge.billing_period_start)} – ${formatIsoDate(charge.billing_period_end ?? '')}`
                    }
                  />
                  <Row label="לפני מע״מ" value={formatMoney(charge.amount)} />
                  <Row label="מע״מ" value={formatMoney(charge.vat_amount)} />
                  <Row label="סה״כ" value={formatMoney(charge.total)} />
                  <Row label="שולם" value={formatInstant(charge.paid_at)} />
                  <Badge label={labelFor(CHARGE_STATUS_LABELS, charge.status)} />
                </Card>
              ))
            )}

            {charges.next_cursor === null ? null : (
              <Note>מוצגים 50 החיובים האחרונים. הרשימה המלאה בממשק הניהול במחשב.</Note>
            )}
          </>
        )}
      </Loaded>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  heading: { fontSize: 18, fontWeight: '700', textAlign: 'right' },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
