import { useCallback } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { getSiteCharge } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  ErrorPanel,
  Loading,
  Note,
  Row,
  SectionTitle,
  formatInstant,
  formatIsoDate,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  CHARGE_STATUS_LABELS,
  CHARGE_TYPE_LABELS,
  labelFor,
  paymentMethodLabel,
} from '@argaman/shared-types';

import { ACCOUNT_OWNER_ONLY, chargePeriod, isAccountOwner } from '@argaman/client-core';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/**
 * One charge, broken down.
 *
 * The amount, the VAT and the total are three separate decimal strings from the
 * server and are shown as they arrived. Nothing is added up here: a total
 * recomputed on a device is a total that can disagree with the invoice.
 *
 * A payment appears once and in full — there are no partial payments in this
 * system, so a charge is either settled or it is not. A credit note is the
 * other direction: a compensation or waiver decided by management, which
 * reduces what the site owes without changing the charge that was issued.
 */
export default function ChargeDetailScreen() {
  const { api, actor } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ siteId: string; chargeId: string }>();
  const { siteId, chargeId } = params;
  const mayRead = isAccountOwner(actor);

  const load = useCallback(async () => {
    if (!mayRead) return null;
    return getSiteCharge(api, siteId, chargeId);
  }, [api, siteId, chargeId, mayRead]);

  const state = useAsync(load, [api, siteId, chargeId, mayRead]);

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
          message={state.error ?? 'החיוב לא נמצא.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const charge = state.data;
  const period = chargePeriod(charge);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}</Text>
      <Badge label={labelFor(CHARGE_STATUS_LABELS, charge.status)} />

      <Card>
        {period === null ? null : <Row label="תקופה" value={period} />}
        <Row label="לפני מע״מ" value={formatMoney(charge.amount)} />
        <Row label="מע״מ" value={formatMoney(charge.vat_amount)} />
        <Row label="סך הכול" value={formatMoney(charge.total)} />
        <Row label="הונפק" value={formatInstant(charge.created_at)} />
        {/* The date alone — the customer is never tagged late here
            (owner ruling, round 2d part 3, item ד). */}
        {charge.due_date == null ? null : (
          <Row label="מועד לתשלום" value={formatIsoDate(charge.due_date)} />
        )}
      </Card>

      {charge.description === null || charge.description === '' ? null : (
        <Card>
          <Text style={styles.body}>{charge.description}</Text>
        </Card>
      )}

      <SectionTitle>תשלום</SectionTitle>
      {charge.payments.length === 0 ? (
        <Note>החיוב טרם שולם.</Note>
      ) : (
        charge.payments.map((payment) => (
          <Card key={payment.paid_at}>
            <Row label="סכום" value={formatMoney(payment.amount)} />
            <Row label="אמצעי" value={paymentMethodLabel(payment.method)} />
            <Row label="מועד" value={formatInstant(payment.paid_at)} />
            {payment.note === null || payment.note === '' ? null : (
              <Text style={styles.body}>{payment.note}</Text>
            )}
          </Card>
        ))
      )}

      {charge.credit_notes.length === 0 ? null : (
        <>
          <SectionTitle>זיכויים</SectionTitle>
          {charge.credit_notes.map((credit) => (
            <Card key={credit.issued_at}>
              <Row label="סכום" value={formatMoney(credit.amount)} />
              <Row label="מועד" value={formatInstant(credit.issued_at)} />
              <Text style={styles.body}>{credit.reason}</Text>
            </Card>
          ))}
        </>
      )}

      <Note>רישום תשלום והנפקת זיכוי מתבצעים על ידי ההנהלה. לבירור פנו למשרד.</Note>

      <Button
        label="חזרה לחיובים"
        tone="secondary"
        onPress={() => router.push(`/portal/finance/${siteId}`)}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
});
