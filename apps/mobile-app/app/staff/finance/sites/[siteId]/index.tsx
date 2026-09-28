import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getSite, listSiteCharges } from '@argaman/api-client';
import { balanceDisplay } from '@argaman/client-core';
import {
  Badge,
  Button,
  Card,
  Chip,
  PagedList,
  Row,
  formatInstant,
  formatIsoDate,
  formatMoney,
  useAsync,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import {
  CHARGE_STATUSES,
  CHARGE_STATUS_LABELS,
  CHARGE_TYPE_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { ChargeStatus } from '@argaman/shared-types';

import { FilterRow, OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT, orDash, siteLabel } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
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

  const loadSite = useCallback(() => getSite(api, siteId).catch(() => null), [api, siteId]);
  const site = useAsync(loadSite, [api, siteId]);
  const loadCharges = useCallback(
    (cursor: string | null) =>
      listSiteCharges(api, siteId, { status: status ?? undefined, cursor, limit: PAGE_LIMIT }),
    [api, siteId, status],
  );
  const charges = usePagedList(loadCharges, [api, siteId, status]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {site.data == null ? null : <Text style={styles.heading}>{siteLabel(site.data)}</Text>}
      {/* The balance is the first page's, not the rows': the whole site's
          position, whatever is on screen. */}
      {charges.first === null ? null : <SiteBalance balance={charges.first.outstanding_balance} />}

      <Button
        label="כרטיס הסניף"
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

      <PagedList
        state={charges}
        empty="אין חיובים שעונים על הסינון הזה."
        notLoaded="החיובים לא נטענו."
      >
        {(items) =>
          items.map((charge) => (
            <Card
              key={charge.id}
              onPress={() => router.push(`/staff/finance/sites/${siteId}/${charge.id}`)}
            >
              <Text style={styles.title}>{labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}</Text>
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
        }
      </PagedList>
    </ScrollView>
  );
}

/**
 * The site's balance: a debt as its amount, a credit named "יתרת זכות של
 * הסניף" and shown without its sign — the helper the customer portal uses too.
 */
function SiteBalance({ balance }: { balance: string }) {
  const shown = balanceDisplay(balance, {
    owed: 'יתרה פתוחה של הסניף',
    credit: 'יתרת זכות של הסניף',
  });
  return (
    <Card>
      <Row label={shown.label} value={formatMoney(shown.amount)} />
      <Text style={styles.hint}>
        {shown.inCredit
          ? 'הזיכויים של הסניף עולים על החיובים שלא שולמו, כולל מע״מ — זו יתרה לזכות הלקוח, לא חוב'
          : 'כל החיובים שלא שולמו כולל מע״מ, בניכוי הזיכויים — ולא רק מה שמוצג במסך הזה'}
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
