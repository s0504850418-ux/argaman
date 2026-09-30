import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createCreditNote, getSiteCharge, recordChargePayment } from '@argaman/api-client';
import type { ChargeDetail } from '@argaman/api-client';
import { businessDate } from '@argaman/business-rules';
import { isChargeOverdue } from '@argaman/client-core';
import {
  ActionRow,
  Badge,
  BottomSheet,
  ClosedSelect,
  ErrorPanel,
  FactsCard,
  Field,
  Note,
  NumberField,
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
import {
  CHARGE_STATUS_LABELS,
  CHARGE_TYPE_LABELS,
  PAYMENT_METHOD_OPTIONS,
  labelFor,
  paymentMethodLabel,
} from '@argaman/shared-types';

import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One charge, its payment, and any credit issued against it.
 *
 * A charge is settled in full or not at all, so there is one payment row at
 * most and the amount is prefilled with the exact total the API insists on. A
 * charge is never edited: a mistake or a goodwill gesture becomes a credit
 * note. The amount is a decimal string from the field to the API; nothing
 * here adds, subtracts or rounds money. Round 2c changed only the wrapping:
 * the two forms open from rows into sheets, and the payment method is chosen
 * from the closed Hebrew list — "אחר" opens a text box — while the column
 * itself stays free text.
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

type Sheet = 'payment' | 'credit' | null;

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
  const [sheet, setSheet] = useState<Sheet>(null);
  const [amount, setAmount] = useState(formatAmount(charge.total));
  // The method: one of the closed list; "אחר" reveals a text box. What is
  // submitted stays a plain string, so nothing changed at the API.
  const [methodChoice, setMethodChoice] = useState<string | null>(null);
  const [methodOther, setMethodOther] = useState('');
  const [payNote, setPayNote] = useState('');
  const [creditAmount, setCreditAmount] = useState('');
  const [reason, setReason] = useState('');

  const chosenMethod = methodChoice === 'אחר' ? methodOther.trim() : (methodChoice ?? '');

  const openSheet = (which: Exclude<Sheet, null>) => {
    pay.clear();
    credit.clear();
    setSheet(which);
  };

  const submitPayment = () => {
    pay.run(async () => {
      await recordChargePayment(api, charge.id, {
        amount: normaliseAmount(amount),
        method: chosenMethod,
        note: optional(payNote),
      });
      setSheet(null);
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
      });
      setCreditAmount('');
      setReason('');
      setSheet(null);
      reload();
    }, 'הזיכוי הונפק.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}</Text>
      <Badge label={labelFor(CHARGE_STATUS_LABELS, charge.status)} />

      <FactsCard>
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
        {/* Round 2d part 3, item ד: the due date, said to be late when it is. */}
        <Row
          label="מועד לתשלום"
          value={
            charge.due_date == null
              ? '—'
              : `${formatIsoDate(charge.due_date)}${
                  isChargeOverdue(charge, businessDate(new Date())) ? ' · באיחור' : ''
                }`
          }
        />
        <Row label="שולם" value={formatInstant(charge.paid_at)} />
        <Row label="אמצעי תשלום" value={paymentMethodLabel(charge.payment_method)} />
      </FactsCard>
      <Text style={styles.hint}>
        תנאי החיוב הוקפאו ברגע ההנפקה. שינוי מסלול מאוחר יותר אינו משנה חיוב שכבר יצא.
      </Text>

      {pay.done === null ? null : <Text style={styles.done}>{pay.done}</Text>}
      {credit.done === null ? null : <Text style={styles.done}>{credit.done}</Text>}

      <ActionRow
        title="כרטיס הסניף"
        explanation="פרטי הסניף, המסלול והאנשים"
        onPress={() => router.push(`/staff/customers/${siteId}`)}
      />

      <SectionTitle>תשלום</SectionTitle>
      <Text style={styles.hint}>חיוב משולם במלואו או לא משולם. לכן יש לכל היותר תשלום אחד.</Text>
      {charge.payments.length === 0 ? (
        <Text style={styles.hint}>טרם נרשם תשלום לחיוב הזה.</Text>
      ) : (
        charge.payments.map((payment) => (
          <FactsCard key={payment.paid_at}>
            <Row label="סכום" value={formatMoney(payment.amount)} />
            <Row label="אמצעי" value={paymentMethodLabel(payment.method)} />
            <Row label="מתי" value={formatInstant(payment.paid_at)} />
            <Row label="הערה" value={orDash(payment.note)} />
          </FactsCard>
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
          הזיכויים כנגד החיוב הזה גדולים מהחיוב עצמו. מאז 24.09.2026 זיכוי כזה נדחה תמיד. הזיכוי הזה
          נשמר כמקרה בדיקה ואינו נמחק.
        </Note>
      ) : null}
      {charge.credit_notes.length === 0 ? (
        <Text style={styles.hint}>לא הונפקו זיכויים כנגד החיוב הזה.</Text>
      ) : (
        charge.credit_notes.map((note) => (
          <FactsCard key={note.issued_at}>
            <Row label="סכום" value={formatMoney(note.amount)} />
            <Row label="הסיבה" value={note.reason} />
            <Row label="מתי" value={formatInstant(note.issued_at)} />
          </FactsCard>
        ))
      )}

      <SectionTitle>עוד פעולות</SectionTitle>
      {charge.status === 'unpaid' ? (
        <ActionRow
          title="רישום תשלום"
          explanation="בסכום הכולל של החיוב בדיוק — תשלום חלקי אינו נתמך"
          onPress={() => openSheet('payment')}
        />
      ) : (
        <Note>החיוב שולם. תיקון נרשם כזיכוי.</Note>
      )}
      <ActionRow
        title="הנפקת זיכוי"
        explanation="חיוב אינו נערך ואינו נמחק; טעות או מחווה נרשמות כזיכוי שמקטין את היתרה"
        onPress={() => openSheet('credit')}
      />

      <BottomSheet
        visible={sheet === 'payment'}
        title="רישום תשלום"
        explanation={`הסכום חייב להיות זהה לסכום הכולל של החיוב: ${formatMoney(charge.total)}. תשלום חלקי אינו נתמך במערכת.`}
        submitLabel="רישום התשלום"
        cancelLabel="חזרה לחיוב"
        busy={pay.busy}
        submitDisabled={amount.trim() === '' || chosenMethod === ''}
        onSubmit={submitPayment}
        onClose={() => setSheet(null)}
      >
        <NumberField
          label="סכום"
          kind="decimal"
          value={amount}
          onChangeText={setAmount}
          editable={!pay.busy}
        />
        <ClosedSelect
          label="אמצעי תשלום"
          value={methodChoice}
          onChange={setMethodChoice}
          options={PAYMENT_METHOD_OPTIONS.map((option) => ({ value: option, label: option }))}
          disabled={pay.busy}
        />
        {methodChoice === 'אחר' ? (
          <Field
            label="איזה אמצעי"
            value={methodOther}
            onChangeText={setMethodOther}
            editable={!pay.busy}
          />
        ) : null}
        <Field
          label="הערה"
          value={payNote}
          onChangeText={setPayNote}
          multiline
          editable={!pay.busy}
        />
        {pay.error === null ? null : <ErrorPanel message={pay.error} reference={pay.reference} />}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'credit'}
        title="הנפקת זיכוי"
        explanation="מספר חיובי בשקלים — לא יותר ממה שנשאר מהחיוב (כולל מע״מ), ולא יותר מהיתרה הפתוחה של הלקוח."
        submitLabel="הנפקת זיכוי"
        cancelLabel="חזרה לחיוב"
        busy={credit.busy}
        submitDisabled={creditAmount.trim() === '' || reason.trim() === ''}
        onSubmit={submitCredit}
        onClose={() => setSheet(null)}
      >
        <NumberField
          label="סכום הזיכוי"
          kind="decimal"
          value={creditAmount}
          onChangeText={setCreditAmount}
          editable={!credit.busy}
        />
        <Field
          label="סיבת הזיכוי"
          value={reason}
          onChangeText={setReason}
          multiline
          editable={!credit.busy}
        />
        {credit.error === null ? null : (
          <ErrorPanel message={credit.error} reference={credit.reference} />
        )}
      </BottomSheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
