import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listQuotes } from '@argaman/api-client';
import {
  Button,
  ClosedSelect,
  FilterButton,
  FilterSheet,
  ListRow,
  PagedList,
  SearchField,
  formatMoney,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { QUOTE_OUTCOMES, labelFor } from '@argaman/shared-types';
import type { QuoteOutcome } from '@argaman/shared-types';
import type { ChipTone } from '@argaman/design-tokens';

import { OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT } from '@/lib/staff';
import { QUOTE_OUTCOME_LABELS, pricingLabel } from '@/lib/quote-labels';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Quotes for work outside the plan, in compact rows (round 2c principle 8):
 * whose work, what came of it, and the price line. One search box, one
 * filter button holding the outcome.
 *
 * Nothing is sent from here and nothing is accepted here. The deal is closed
 * by telephone or WhatsApp and written down afterwards, so a quote is a
 * record of what somebody agreed rather than an offer waiting for a click.
 */
function isOutcome(value: string): value is QuoteOutcome {
  return (QUOTE_OUTCOMES as readonly string[]).includes(value);
}

const OUTCOME_TONE: Readonly<Record<QuoteOutcome, ChipTone>> = {
  pending: 'inProgress',
  accepted: 'done',
  declined: 'cancelled',
};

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
  const [q, setQ] = useState('');
  const [draftOutcome, setDraftOutcome] = useState('');
  const [appliedOutcome, setAppliedOutcome] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);

  const load = useCallback(
    (cursor: string | null) =>
      listQuotes(api, {
        cursor,
        limit: PAGE_LIMIT,
        ...(isOutcome(appliedOutcome) ? { outcome: appliedOutcome } : {}),
      }),
    [api, appliedOutcome],
  );
  const state = usePagedList(load, [api, appliedOutcome]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        העסקה נסגרת בטלפון או בוואטסאפ ונרשמת כאן; המערכת אינה שולחת הצעות ללקוח.
      </Text>

      <Button label="הצעת מחיר חדשה" onPress={() => router.push('/staff/quotes/new')} />

      <View style={styles.topRow}>
        <View style={styles.search}>
          <SearchField value={q} onChangeText={setQ} placeholder="חיפוש לפי לקוח או תיאור" />
        </View>
        <FilterButton
          activeCount={appliedOutcome === '' ? 0 : 1}
          onPress={() => setSheetOpen(true)}
        />
      </View>

      <FilterSheet
        visible={sheetOpen}
        activeCount={appliedOutcome === '' ? 0 : 1}
        onApply={() => {
          setAppliedOutcome(draftOutcome);
          setSheetOpen(false);
        }}
        onClear={() => {
          setDraftOutcome('');
          setAppliedOutcome('');
          setSheetOpen(false);
        }}
        onClose={() => setSheetOpen(false)}
      >
        <ClosedSelect
          label="תוצאה"
          options={[
            { value: '', label: 'הכול' },
            ...QUOTE_OUTCOMES.map((value) => ({
              value,
              label: QUOTE_OUTCOME_LABELS[value],
            })),
          ]}
          value={draftOutcome}
          onChange={setDraftOutcome}
          placeholder="הכול"
        />
      </FilterSheet>

      <PagedList
        state={state}
        empty="אין הצעות מחיר שעונות על הסינון הזה."
        notLoaded="הצעות המחיר לא נטענו."
      >
        {(quotes) =>
          quotes
            .filter((quote) => {
              const needle = q.trim();
              if (needle === '') return true;
              return (
                (quote.site_name ?? '').includes(needle) ||
                (quote.lead_business_name ?? '').includes(needle) ||
                quote.description.includes(needle)
              );
            })
            .map((quote) => (
              <ListRow
                key={quote.id}
                title={quote.site_name ?? quote.lead_business_name ?? 'ללא שיוך'}
                badge={labelFor(QUOTE_OUTCOME_LABELS, quote.outcome)}
                badgeTone={OUTCOME_TONE[quote.outcome]}
                line2={quote.description}
                line3={`${pricingLabel(quote)} · ${formatMoney(quote.agreed_price)}`}
                onPress={() => router.push(`/staff/quotes/${quote.id}`)}
              />
            ))
        }
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  topRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10 },
  search: { flexGrow: 1, flexShrink: 1 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
