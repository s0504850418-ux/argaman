import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listQuotes } from '@argaman/api-client';
import {
  Button,
  Chip,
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
 * whose work, what came of it, and the price line. The quick pair
 * "ממתינות / הכול" opens on the waiting ones (owner decision, round 2d),
 * like approvals and SOS; one search box and one filter button holding the
 * outcome stay as round 2c left them.
 *
 * Nothing is sent from here and nothing is accepted here. The deal is closed
 * by telephone or WhatsApp and written down afterwards, so a quote is a
 * record of what somebody agreed rather than an offer waiting for a click.
 */
type Tab = 'pending' | 'all';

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
  const [tab, setTab] = useState<Tab>('pending');
  const [draftOutcome, setDraftOutcome] = useState('');
  const [appliedOutcome, setAppliedOutcome] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);

  const load = useCallback(
    (cursor: string | null) =>
      listQuotes(api, {
        cursor,
        limit: PAGE_LIMIT,
        // A chosen outcome narrows exactly to it; otherwise the tab decides.
        ...(isOutcome(appliedOutcome)
          ? { outcome: appliedOutcome }
          : tab === 'pending'
            ? { pending_only: true as const }
            : {}),
      }),
    [api, appliedOutcome, tab],
  );
  const state = usePagedList(load, [api, appliedOutcome, tab]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        העסקה נסגרת בטלפון או בוואטסאפ ונרשמת כאן; המערכת אינה שולחת הצעות ללקוח.
      </Text>

      <Button label="הצעת מחיר חדשה" onPress={() => router.push('/staff/quotes/new')} />

      <View style={styles.topRow}>
        <View style={styles.tabs}>
          <Chip label="ממתינות" active={tab === 'pending'} onPress={() => setTab('pending')} />
          <Chip label="הכול" active={tab === 'all'} onPress={() => setTab('all')} />
        </View>
        <FilterButton
          activeCount={appliedOutcome === '' ? 0 : 1}
          onPress={() => setSheetOpen(true)}
        />
      </View>

      <SearchField value={q} onChangeText={setQ} placeholder="חיפוש לפי לקוח או תיאור" />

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
            { value: '', label: 'לפי הלשונית' },
            ...QUOTE_OUTCOMES.map((value) => ({
              value,
              label: QUOTE_OUTCOME_LABELS[value],
            })),
          ]}
          value={draftOutcome}
          onChange={setDraftOutcome}
          placeholder="לפי הלשונית"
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
  topRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  tabs: { flexDirection: 'row-reverse', gap: 8 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
