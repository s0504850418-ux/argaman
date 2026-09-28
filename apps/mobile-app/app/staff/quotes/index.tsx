import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listQuotes } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  PagedList,
  Row,
  formatInstant,
  formatMoney,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { QUOTE_OUTCOMES, labelFor } from '@argaman/shared-types';
import type { QuoteOutcome } from '@argaman/shared-types';

import { FilterRow, OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT } from '@/lib/staff';
import { QUOTE_OUTCOME_LABELS, QUOTE_SOURCE_LABELS, pricingLabel } from '@/lib/quote-labels';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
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
    (cursor: string | null) =>
      listQuotes(api, {
        cursor,
        limit: PAGE_LIMIT,
        ...(filter.kind === 'pending' ? { pending_only: true as const } : {}),
        ...(filter.kind === 'outcome' ? { outcome: filter.outcome } : {}),
      }),
    [api, filter],
  );
  const state = usePagedList(load, [api, filter]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        העסקה נסגרת בטלפון או בוואטסאפ ונרשמת כאן. המערכת אינה שולחת הצעות ואינה מקבלת אישור דיגיטלי
        עליהן.
      </Text>

      <Button label="הצעת מחיר חדשה" onPress={() => router.push('/staff/quotes/new')} />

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

      <PagedList
        state={state}
        empty="אין הצעות מחיר שעונות על הסינון הזה."
        notLoaded="הצעות המחיר לא נטענו."
      >
        {(quotes) =>
          quotes.map((quote) => (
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
          ))
        }
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  body: { fontSize: T.help, textAlign: 'right', lineHeight: 20 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
