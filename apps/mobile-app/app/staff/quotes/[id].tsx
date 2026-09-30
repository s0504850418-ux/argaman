import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { approveQuote, getQuote, recordQuoteOutcome } from '@argaman/api-client';
import type { QuoteSummary } from '@argaman/api-client';
import {
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  ClosedSelect,
  ErrorPanel,
  FactsCard,
  Field,
  Note,
  NumberField,
  Row,
  SectionTitle,
  formatInstant,
  formatMoney,
  normaliseAmount,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { labelFor } from '@argaman/shared-types';

import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { QUOTE_OUTCOME_LABELS, QUOTE_SOURCE_LABELS } from '@/lib/quote-labels';
import { optional, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One quote, in the entity template (round 2c): the price, who sanctioned
 * it, and what the customer said — each act a row opening one sheet.
 *
 * The two acts are kept apart because the people are different: the office
 * writes a price that is not on the price list and may not sanction it;
 * management sanctions it. A non-standard quote cannot be closed until an
 * approval exists, and the API refuses the attempt in so many words.
 */
export default function StaffQuoteScreen() {
  return (
    <OwnerOnly>
      <QuoteDetail />
    </OwnerOnly>
  );
}

function QuoteDetail() {
  const { api } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();
  const load = useCallback(() => getQuote(api, id), [api, id]);
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="הצעת המחיר לא נמצאה.">
      {(quote) => <QuoteBody quote={quote} reload={state.reload} />}
    </Loaded>
  );
}

type Sheet = 'approve' | 'outcome' | null;

function QuoteBody({ quote, reload }: { quote: QuoteSummary; reload: () => void }) {
  const { api } = useSession();
  const router = useRouter();

  const approve = useAction();
  const record = useAction();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [approveNote, setApproveNote] = useState('');
  const [outcome, setOutcome] = useState<'accepted' | 'declined'>('accepted');
  const [agreedPrice, setAgreedPrice] = useState(quote.agreed_price ?? '');
  const [outcomeNote, setOutcomeNote] = useState('');

  const openSheet = (which: Exclude<Sheet, null>) => {
    approve.clear();
    record.clear();
    setSheet(which);
  };

  const needsApproval = !quote.is_standard && quote.management_approved_at === null;
  const stillOpen = quote.outcome === 'pending';

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>
        הצעת מחיר · {quote.site_name ?? quote.lead_business_name ?? 'ללא שיוך'}
      </Text>
      <Badge label={labelFor(QUOTE_OUTCOME_LABELS, quote.outcome)} />

      <FactsCard>
        <Row label="מקור" value={labelFor(QUOTE_SOURCE_LABELS, quote.source)} />
        <Row label="תמחור" value={quote.is_standard ? 'לפי מחירון' : 'מחיר מיוחד'} />
        <Row label="הסכום שסוכם" value={formatMoney(quote.agreed_price)} />
        <Row label="אישור הנהלה" value={formatInstant(quote.management_approved_at)} />
        <Row label="נסגרה" value={formatInstant(quote.closed_at)} />
        <Row label="נפתחה" value={formatInstant(quote.created_at)} />
        <Text style={styles.body}>{quote.description}</Text>
      </FactsCard>
      <Text style={styles.hint}>
        העסקה נסגרת מחוץ למערכת: אין שליחה ללקוח ואין קישור אישור — רק רישום של מה שסוכם.
      </Text>

      {quote.site_id === null ? null : (
        <ActionRow
          title="כרטיס הסניף"
          explanation="הסניף שההצעה שייכת לו"
          onPress={() => router.push(`/staff/customers/${quote.site_id ?? ''}`)}
        />
      )}
      {quote.site_id === null && quote.lead_id !== null ? (
        <ActionRow
          title="כרטיס הליד"
          explanation="הליד שההצעה נפתחה עליו · ניתן לחיוב אחרי המרה ללקוח"
          onPress={() => router.push(`/staff/crm/leads/${quote.lead_id ?? ''}`)}
        />
      ) : null}

      <SectionTitle>עוד פעולות</SectionTitle>
      {approve.done === null ? null : <Text style={styles.done}>{approve.done}</Text>}
      {record.done === null ? null : <Text style={styles.done}>{record.done}</Text>}

      {needsApproval && stillOpen ? (
        <ActionRow
          title="אישור הנהלה למחיר מיוחד"
          explanation="בלי האישור לא ניתן לרשום את תוצאת ההצעה"
          onPress={() => openSheet('approve')}
        />
      ) : null}
      {stillOpen ? (
        <ActionRow
          title="רישום תוצאת ההצעה"
          explanation="מה השיב הלקוח בטלפון או בוואטסאפ"
          onPress={() => openSheet('outcome')}
        />
      ) : (
        <Note>
          תוצאת ההצעה כבר נרשמה ואינה ניתנת לשינוי. הצעה שהתקבלה תיהפך לחיוב בהרצת החיובים הבאה.
        </Note>
      )}

      <Button label="חזרה לרשימה" tone="secondary" onPress={() => router.push('/staff/quotes')} />

      <BottomSheet
        visible={sheet === 'approve'}
        title="אישור הנהלה למחיר מיוחד"
        explanation="המשרד רושם את המחיר; ההנהלה מאשרת אותו."
        submitLabel="אישור המחיר"
        cancelLabel="חזרה להצעה"
        busy={approve.busy}
        onSubmit={() => {
          approve.run(async () => {
            await approveQuote(api, quote.id, { note: optional(approveNote) });
            setSheet(null);
            reload();
          }, 'המחיר אושר.');
        }}
        onClose={() => setSheet(null)}
      >
        <Field
          label="הערה"
          value={approveNote}
          onChangeText={setApproveNote}
          multiline
          editable={!approve.busy}
        />
        {approve.error === null ? null : (
          <ErrorPanel message={approve.error} reference={approve.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'outcome'}
        title="רישום תוצאת ההצעה"
        explanation="הצעה שהתקבלה חייבת סכום, אחרת לא ניתן יהיה להנפיק ממנה חיוב."
        submitLabel="רישום התוצאה"
        cancelLabel="חזרה להצעה"
        busy={record.busy}
        onSubmit={() => {
          record.run(async () => {
            await recordQuoteOutcome(api, quote.id, {
              outcome,
              // Left empty, the price already on the quote stands.
              agreed_price: agreedPrice.trim() === '' ? null : normaliseAmount(agreedPrice),
              note: optional(outcomeNote),
            });
            setSheet(null);
            reload();
          }, 'התוצאה נרשמה.');
        }}
        onClose={() => setSheet(null)}
      >
        <ClosedSelect
          label="מה השיב הלקוח"
          options={[
            { value: 'accepted', label: 'הלקוח אישר' },
            { value: 'declined', label: 'הלקוח דחה' },
          ]}
          value={outcome}
          onChange={(next) => setOutcome(next === 'declined' ? 'declined' : 'accepted')}
          disabled={record.busy}
        />
        <NumberField
          label="הסכום שסוכם (ריק = הסכום שכבר רשום על ההצעה)"
          kind="decimal"
          value={agreedPrice}
          onChangeText={setAgreedPrice}
          editable={!record.busy}
        />
        <Field
          label="הערה"
          value={outcomeNote}
          onChangeText={setOutcomeNote}
          multiline
          editable={!record.busy}
        />
        {record.error === null ? null : (
          <ErrorPanel message={record.error} reference={record.reference} />
        )}
      </BottomSheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
