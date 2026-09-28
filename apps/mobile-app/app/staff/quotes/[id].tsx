import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { approveQuote, getQuote, recordQuoteOutcome } from '@argaman/api-client';
import type { QuoteSummary } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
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

import { FilterRow, FormCard, Loaded, OwnerOnly } from '@/components/staff-ui';
import { QUOTE_OUTCOME_LABELS, QUOTE_SOURCE_LABELS } from '@/lib/quote-labels';
import { optional, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One quote: the price, who sanctioned it, and what the customer said.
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

function QuoteBody({ quote, reload }: { quote: QuoteSummary; reload: () => void }) {
  const { api } = useSession();
  const router = useRouter();

  const approve = useAction();
  const record = useAction();
  const [approveNote, setApproveNote] = useState('');
  const [outcome, setOutcome] = useState<'accepted' | 'declined'>('accepted');
  const [agreedPrice, setAgreedPrice] = useState(quote.agreed_price ?? '');
  const [outcomeNote, setOutcomeNote] = useState('');

  const needsApproval = !quote.is_standard && quote.management_approved_at === null;
  const stillOpen = quote.outcome === 'pending';

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>
        הצעת מחיר · {quote.site_name ?? quote.lead_business_name ?? 'ללא שיוך'}
      </Text>
      <Badge label={labelFor(QUOTE_OUTCOME_LABELS, quote.outcome)} />

      <Card>
        <Row label="מקור" value={labelFor(QUOTE_SOURCE_LABELS, quote.source)} />
        <Row label="תמחור" value={quote.is_standard ? 'לפי מחירון' : 'מחיר מיוחד'} />
        <Row label="הסכום שסוכם" value={formatMoney(quote.agreed_price)} />
        <Row label="אישור הנהלה" value={formatInstant(quote.management_approved_at)} />
        <Row label="נסגרה" value={formatInstant(quote.closed_at)} />
        <Row label="נפתחה" value={formatInstant(quote.created_at)} />
        <Text style={styles.body}>{quote.description}</Text>
        <Text style={styles.hint}>
          העסקה נסגרת מחוץ למערכת. אין כאן שליחה ללקוח ואין קישור אישור — רק רישום של מה שסוכם, ומי
          רשם אותו.
        </Text>
      </Card>

      {quote.site_id === null ? (
        quote.lead_id === null ? null : (
          <Note>
            ההצעה שייכת לליד ({quote.lead_business_name ?? ''}). כרטיס הליד נמצא ב-CRM במחשב.
          </Note>
        )
      ) : (
        <Button
          label="כרטיס הסניף"
          tone="secondary"
          onPress={() => router.push(`/staff/customers/${quote.site_id ?? ''}`)}
        />
      )}

      <SectionTitle>פעולות</SectionTitle>

      {needsApproval && stillOpen ? (
        <FormCard
          title="אישור הנהלה למחיר מיוחד"
          description="המשרד רושם את המחיר; ההנהלה מאשרת אותו. בלי האישור לא ניתן לרשום את תוצאת ההצעה."
          action={approve}
          submitLabel="אישור המחיר"
          onSubmit={() => {
            approve.run(async () => {
              await approveQuote(api, quote.id, { note: optional(approveNote) });
              reload();
            }, 'המחיר אושר.');
          }}
        >
          <Field
            label="הערה"
            value={approveNote}
            onChangeText={setApproveNote}
            multiline
            editable={!approve.busy}
          />
        </FormCard>
      ) : null}

      {stillOpen ? (
        <FormCard
          title="רישום תוצאת ההצעה"
          description="מה השיב הלקוח בטלפון או בוואטסאפ. הצעה שהתקבלה חייבת סכום, אחרת לא ניתן יהיה להנפיק ממנה חיוב."
          action={record}
          submitLabel="רישום התוצאה"
          onSubmit={() => {
            record.run(async () => {
              await recordQuoteOutcome(api, quote.id, {
                outcome,
                // Left empty, the price already on the quote stands.
                agreed_price: agreedPrice.trim() === '' ? null : normaliseAmount(agreedPrice),
                note: optional(outcomeNote),
              });
              reload();
            }, 'התוצאה נרשמה.');
          }}
        >
          <FilterRow>
            <Chip
              label="הלקוח אישר"
              active={outcome === 'accepted'}
              disabled={record.busy}
              onPress={() => setOutcome('accepted')}
            />
            <Chip
              label="הלקוח דחה"
              active={outcome === 'declined'}
              disabled={record.busy}
              onPress={() => setOutcome('declined')}
            />
          </FilterRow>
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
        </FormCard>
      ) : (
        <Note>
          תוצאת ההצעה כבר נרשמה ואינה ניתנת לשינוי. הצעה שהתקבלה תיהפך לחיוב בהרצת החיובים הבאה.
        </Note>
      )}

      <Button label="חזרה לרשימה" tone="secondary" onPress={() => router.push('/staff/quotes')} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
