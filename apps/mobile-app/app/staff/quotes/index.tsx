import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listQuotes } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  Empty,
  ErrorPanel,
  Loading,
  Note,
  Row,
  formatInstant,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { QUOTE_OUTCOMES, labelFor } from '@argaman/shared-types';
import type { QuoteOutcome } from '@argaman/shared-types';

import { FilterRow, OwnerOnly } from '@/components/staff-ui';
import { QUOTE_OUTCOME_LABELS, QUOTE_SOURCE_LABELS, pricingLabel } from '@/lib/quote-labels';

/**
 * Quotes for work outside the plan.
 *
 * Nothing is sent from here and nothing is accepted here. The deal is closed
 * by telephone or WhatsApp and written down afterwards, so a quote is a record
 * of what somebody agreed rather than an offer waiting for a click.
 */
type Filter = { kind: 'all' } | { kind: 'pending' } | { kind: 'outcome'; outcome: QuoteOutcome };

export default function StaffQuotesScreen() {
  return (
    <OwnerOnly>
      <QuotesList />
    </OwnerOnly>
  );
}

function QuotesList() {
  const { api } = useSession();
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>({ kind: 'pending' });

  const load = useCallback(
    () =>
      listQuotes(api, {
        limit: 100,
        ...(filter.kind === 'pending' ? { pending_only: true as const } : {}),
        ...(filter.kind === 'outcome' ? { outcome: filter.outcome } : {}),
      }),
    [api, filter],
  );
  const state = useAsync(load, [api, filter]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        העסקה נסגרת בטלפון או בוואטסאפ ונרשמת כאן. המערכת אינה שולחת הצעות ואינה מקבלת אישור דיגיטלי
        עליהן.
      </Text>

      <Button label="פתיחת הצעת מחיר" onPress={() => router.push('/staff/quotes/new')} />

      <FilterRow>
        <Chip
          label="הכול"
          active={filter.kind === 'all'}
          onPress={() => setFilter({ kind: 'all' })}
        />
        <Chip
          label="ממתינות"
          active={filter.kind === 'pending'}
          onPress={() => setFilter({ kind: 'pending' })}
        />
        {QUOTE_OUTCOMES.map((value) => (
          <Chip
            key={value}
            label={QUOTE_OUTCOME_LABELS[value]}
            active={filter.kind === 'outcome' && filter.outcome === value}
            onPress={() => setFilter({ kind: 'outcome', outcome: value })}
          />
        ))}
      </FilterRow>

      {state.loading ? (
        <Loading />
      ) : state.error !== null || state.data === null ? (
        <ErrorPanel
          message={state.error ?? 'הצעות המחיר לא נטענו.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      ) : state.data.items.length === 0 ? (
        <Empty label="אין הצעות מחיר שעונות על הסינון הזה." />
      ) : (
        <>
          {state.data.items.map((quote) => (
            <Card key={quote.id} onPress={() => router.push(`/staff/quotes/${quote.id}`)}>
              <Text style={styles.title}>
                {quote.site_name ?? quote.lead_business_name ?? 'ללא שיוך'}
              </Text>
              <Text style={styles.body}>{quote.description}</Text>
              <Row label="מקור" value={labelFor(QUOTE_SOURCE_LABELS, quote.source)} />
              <Row label="תמחור" value={pricingLabel(quote)} />
              <Row label="סכום" value={formatMoney(quote.agreed_price)} />
              <Row label="נפתחה" value={formatInstant(quote.created_at)} />
              <Badge label={labelFor(QUOTE_OUTCOME_LABELS, quote.outcome)} />
            </Card>
          ))}
          {state.data.meta.next_cursor == null ? null : <Note>מוצגות 100 ההצעות האחרונות.</Note>}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  body: { fontSize: 14, textAlign: 'right', lineHeight: 20 },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
