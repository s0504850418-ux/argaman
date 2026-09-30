import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { getSite, listSiteCharges } from '@argaman/api-client';
import type { ChargeSummary } from '@argaman/api-client';
import { businessDate, isValidIsoDate } from '@argaman/business-rules';
import { chargePeriod, isChargeOverdue } from '@argaman/client-core';
import {
  ClosedSelect,
  DateField,
  FilterButton,
  FilterSheet,
  ListRow,
  SectionTitle,
  formatMoney,
  formatMonth,
  useAsync,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import {
  CHARGE_STATUS_LABELS,
  CHARGE_TYPES,
  CHARGE_TYPE_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { ChargeStatus, ChargeType } from '@argaman/shared-types';

import { OwnerOnly, PagedList } from '@/components/staff-ui';
import { PAGE_LIMIT, orDash, siteLabel } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Everything one site has been charged, one compact row per charge, grouped
 * by month. The one filter button holds the period, the type and paid or
 * not; the balance lives on the site's money screen, not here, so a filtered
 * list is never mistaken for the whole position.
 */
export default function StaffSiteChargesScreen() {
  return (
    <OwnerOnly>
      <SiteCharges />
    </OwnerOnly>
  );
}

interface Filters {
  status: ChargeStatus | null;
  type: ChargeType | null;
  from: string;
  to: string;
}

const NO_FILTERS: Filters = { status: null, type: null, from: '', to: '' };

function activeCount(filters: Filters): number {
  return (
    (filters.status === null ? 0 : 1) +
    (filters.type === null ? 0 : 1) +
    (filters.from === '' ? 0 : 1) +
    (filters.to === '' ? 0 : 1)
  );
}

/** The month a charge belongs to on this screen: its period, or its issue month. */
function chargeMonth(charge: ChargeSummary): string {
  return (charge.billing_period_start ?? charge.created_at).slice(0, 7);
}

function SiteCharges() {
  const { api } = useSession();
  const router = useRouter();
  const { siteId } = useLocalSearchParams<{ siteId: string }>();

  const [applied, setApplied] = useState<Filters>(NO_FILTERS);
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [sheetOpen, setSheetOpen] = useState(false);

  const loadSite = useCallback(() => getSite(api, siteId).catch(() => null), [api, siteId]);
  const site = useAsync(loadSite, [api, siteId]);
  const loadCharges = useCallback(
    (cursor: string | null) =>
      listSiteCharges(api, siteId, {
        status: applied.status ?? undefined,
        from: isValidIsoDate(applied.from) ? applied.from : undefined,
        to: isValidIsoDate(applied.to) ? applied.to : undefined,
        cursor,
        limit: PAGE_LIMIT,
      }),
    [api, siteId, applied],
  );
  const charges = usePagedList(loadCharges, [api, siteId, applied]);

  const apply = () => {
    setApplied(draft);
    setSheetOpen(false);
  };
  const clear = () => {
    setDraft(NO_FILTERS);
    setApplied(NO_FILTERS);
    setSheetOpen(false);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {site.data == null ? null : <Text style={styles.heading}>{siteLabel(site.data)}</Text>}

      <FilterButton activeCount={activeCount(applied)} onPress={() => setSheetOpen(true)} />
      <FilterSheet
        visible={sheetOpen}
        activeCount={activeCount(applied)}
        onApply={apply}
        onClear={clear}
        onClose={() => setSheetOpen(false)}
      >
        <ClosedSelect
          label="שולם / לא שולם"
          value={draft.status ?? 'all'}
          onChange={(next) =>
            setDraft({ ...draft, status: next === 'all' ? null : (next as ChargeStatus) })
          }
          options={[
            { value: 'all', label: 'הכול' },
            { value: 'unpaid', label: CHARGE_STATUS_LABELS.unpaid },
            { value: 'paid', label: CHARGE_STATUS_LABELS.paid },
          ]}
        />
        <ClosedSelect
          label="סוג חיוב"
          value={draft.type ?? 'all'}
          onChange={(next) =>
            setDraft({ ...draft, type: next === 'all' ? null : (next as ChargeType) })
          }
          options={[
            { value: 'all', label: 'כל הסוגים' },
            ...CHARGE_TYPES.map((value) => ({ value, label: CHARGE_TYPE_LABELS[value] })),
          ]}
        />
        <DateField
          label="מתאריך"
          value={draft.from}
          onChange={(next) => setDraft({ ...draft, from: next })}
          placeholder="הכול"
          clearable
        />
        <DateField
          label="עד תאריך"
          value={draft.to}
          onChange={(next) => setDraft({ ...draft, to: next })}
          placeholder="הכול"
          clearable
        />
      </FilterSheet>

      <PagedList
        state={charges}
        empty="אין חיובים שעונים על הסינון הזה."
        notLoaded="החיובים לא נטענו."
      >
        {(items) => {
          const shown =
            applied.type === null
              ? items
              : items.filter((charge) => charge.charge_type === applied.type);
          if (shown.length === 0) {
            return <Text style={styles.hint}>אין חיובים שעונים על הסינון הזה.</Text>;
          }
          let lastMonth = '';
          return shown.map((charge) => {
            const month = chargeMonth(charge);
            const header =
              month === lastMonth ? null : (
                <SectionTitle key={`month-${month}`}>{formatMonth(`${month}-01`)}</SectionTitle>
              );
            lastMonth = month;
            // Round 2d part 3, item ד: lateness outranks "לא שולם" on the chip.
            const overdue = isChargeOverdue(charge, businessDate(new Date()));
            return (
              <View key={charge.id}>
                {header}
                <ListRow
                  title={labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}
                  badge={overdue ? 'באיחור' : labelFor(CHARGE_STATUS_LABELS, charge.status)}
                  badgeTone={
                    overdue ? 'sos' : charge.status === 'paid' ? 'done' : 'awaitingPayment'
                  }
                  line2={`${chargePeriod(charge) ?? orDash(charge.description)} · ${formatMoney(charge.total)} כולל מע״מ`}
                  onPress={() => router.push(`/staff/finance/sites/${siteId}/${charge.id}`)}
                />
              </View>
            );
          });
        }}
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
