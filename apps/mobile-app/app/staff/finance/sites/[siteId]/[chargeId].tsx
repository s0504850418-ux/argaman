import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createCreditNote, getSiteCharge, recordChargePayment } from '@argaman/api-client';
import type { ChargeDetail } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  Field,
  Note,
  Row,
  SectionTitle,
  formatAmount,
  formatInstant,
  formatIsoDate,
  formatMoney,
  normaliseAmount,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { CHARGE_STATUS_LABELS, CHARGE_TYPE_LABELS, labelFor } from '@argaman/shared-types';

import { FilterRow, FormCard, Loaded, OwnerOnly } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

/**
 * One charge, its payment, and any credit issued against it.
 *
 * A charge is settled in full or not at all, so there is one payment row at
 * most and the amount is prefilled with the exact total the API insists on. A
 * charge is never edited: a mistake or a goodwill gesture becomes a credit
 * note. The amount is a decimal string from the field to the API; nothing
 * here adds, subtracts or rounds money.
 */
export default function StaffChargeScreen() {
  return (
    <OwnerOnly>
      <ChargeDetailScreen />
    </OwnerOnly>
  );
}

function ChargeDetailScreen() {
  const { api } = useSession();
  const { siteId, chargeId } = useLocalSearchParams<{ siteId: string; chargeId: string }>();

  const load = useCallback(() => getSiteCharge(api, siteId, chargeId), [api, siteId, chargeId]);
  const state = useAsync(load, [api, siteId, chargeId]);

  return (
    <Loaded state={state} notFound="החיוב לא נמצא.">
      {(charge) => <ChargeBody charge={charge} siteId={siteId} reload={state.reload} />}
    </Loaded>
  );
}

function ChargeBody({
  charge,
  siteId,
  reload,
}: {
  charge: ChargeDetail;
  siteId: string;
  reload: () => void;
}) {
  const { api } = useSession();
  const router = useRouter();

  const pay = useAction();
  const credit = useAction();
  const [amount, setAmount] = useState(formatAmount(charge.total));
  const [method, setMethod] = useState('');
  const [payNote, setPayNote] = useState('');
  const [creditAmount, setCreditAmount] = useState('');
  const [reason, setReason] = useState('');
  const [approveExcess, setApproveExcess] = useState(false);

  const submitPayment = () => {
    pay.run(async () => {
      await recordChargePayment(api, charge.id, {
        amount: normaliseAmount(amount),
        method: method.trim(),
        note: optional(payNote),
      });
      reload();
    }, 'התשלום נרשם.');
  };

  const submitCredit = () => {
    credit.run(async () => {
      await createCreditNote(api, {
        site_id: siteId,
        related_charge_id: charge.id,
        amount: normaliseAmount(creditAmount),
        reason: reason.trim(),
        exceeds_charge_approved: approveExcess,
      });
      setCreditAmount('');
      setReason('');
      setApproveExcess(false);
      reload();
    }, 'הזיכוי הונפק.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}</Text>
      <Badge label={labelFor(CHARGE_STATUS_LABELS, charge.status)} />

      <Card>
        <Row label="לפני מע״מ" value={formatMoney(charge.amount)} />
        <Row label="מע״מ" value={formatMoney(charge.vat_amount)} />
        <Row label="סה״כ לתשלום" value={formatMoney(charge.total)} />
        <Row label="תיאור" value={orDash(charge.description)} />
        <Row
          label="תקופת חיוב"
          value={
            charge.billing_period_start === null
              ? '—'
              : `${formatIsoDate(charge.billing_period_start)} – ${formatIsoDate(charge.billing_period_end ?? '')}`
          }
        />
        <Row label="הונפק" value={formatInstant(charge.created_at)} />
        <Row label="שולם" value={formatInstant(charge.paid_at)} />
        <Row label="אמצעי תשלום" value={orDash(charge.payment_method)} />
        <Text style={styles.hint}>
          תנאי החיוב הוקפאו ברגע ההנפקה. שינוי מסלול מאוחר יותר אינו משנה חיוב שכבר יצא.
        </Text>
      </Card>

      <Button
        label="כרטיס האתר"
        tone="secondary"
        onPress={() => router.push(`/staff/customers/${siteId}`)}
      />

      <SectionTitle>תשלום</SectionTitle>
      <Text style={styles.hint}>חיוב משולם במלואו או לא משולם. לכן יש לכל היותר תשלום אחד.</Text>
      {charge.payments.length === 0 ? (
        <Text style={styles.hint}>טרם נרשם תשלום לחיוב הזה.</Text>
      ) : (
        charge.payments.map((payment) => (
          <Card key={payment.paid_at}>
            <Row label="סכום" value={formatMoney(payment.amount)} />
            <Row label="אמצעי" value={payment.method} />
            <Row label="מתי" value={formatInstant(payment.paid_at)} />
            <Row label="הערה" value={orDash(payment.note)} />
          </Card>
        ))
      )}

      <SectionTitle>זיכויים כנגד החיוב</SectionTitle>
      {charge.credited_total === undefined ? null : (
        <Text style={styles.hint}>
          סה״כ זוכה: {formatMoney(charge.credited_total)} מתוך {formatMoney(charge.total)}
        </Text>
      )}
      {charge.credits_exceed_charge === true ? (
        <Note>
          הזיכויים כנגד החיוב הזה גדולים מהחיוב עצמו. מאז 24.09.2026 זיכוי כזה נדחה, אלא אם בעל העסק
          אישר את החריגה במפורש.
        </Note>
      ) : null}
      {charge.credit_notes.length === 0 ? (
        <Text style={styles.hint}>לא הונפקו זיכויים כנגד החיוב הזה.</Text>
      ) : (
        charge.credit_notes.map((note) => (
          <Card key={note.issued_at}>
            <Row label="סכום" value={formatMoney(note.amount)} />
            <Row label="הסיבה" value={note.reason} />
            <Row label="מתי" value={formatInstant(note.issued_at)} />
          </Card>
        ))
      )}

      <SectionTitle>פעולות</SectionTitle>
      {charge.status === 'unpaid' ? (
        <FormCard
          title="רישום תשלום"
          description={`הסכום חייב להיות זהה לסכום הכולל של החיוב: ${formatMoney(charge.total)}. תשלום חלקי אינו נתמך במערכת.`}
          action={pay}
          submitLabel="רישום התשלום"
          onSubmit={submitPayment}
          disabled={amount.trim() === '' || method.trim() === ''}
        >
          <Field
            label="סכום"
            value={amount}
            onChangeText={setAmount}
            keyboardType="decimal-pad"
            editable={!pay.busy}
          />
          <Field
            label="אמצעי תשלום"
            value={method}
            onChangeText={setMethod}
            placeholder="העברה בנקאית"
            editable={!pay.busy}
          />
          <Field
            label="הערה"
            value={payNote}
            onChangeText={setPayNote}
            multiline
            editable={!pay.busy}
          />
        </FormCard>
      ) : (
        <Note>החיוב שולם. תיקון נרשם כזיכוי.</Note>
      )}

      <FormCard
        title="הנפקת זיכוי"
        description="חיוב אינו נערך ואינו נמחק. טעות או מחווה ללקוח נרשמות כזיכוי, והן מקטינות את היתרה. מספר חיובי בשקלים, למשל 250 — ולא יותר מהחיוב."
        action={credit}
        submitLabel="הנפקת זיכוי"
        onSubmit={submitCredit}
        disabled={creditAmount.trim() === '' || reason.trim() === ''}
      >
        <Field
          label="סכום הזיכוי"
          value={creditAmount}
          onChangeText={setCreditAmount}
          keyboardType="decimal-pad"
          editable={!credit.busy}
        />
        <Field
          label="סיבת הזיכוי"
          value={reason}
          onChangeText={setReason}
          multiline
          editable={!credit.busy}
        />
        <FilterRow>
          <Chip
            label="אני, בעל העסק, מאשר זיכוי גדול מהחיוב"
            active={approveExcess}
            disabled={credit.busy}
            onPress={() => setApproveExcess((value) => !value)}
          />
        </FilterRow>
      </FormCard>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  heading: { fontSize: 20, fontWeight: '700', textAlign: 'right' },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
