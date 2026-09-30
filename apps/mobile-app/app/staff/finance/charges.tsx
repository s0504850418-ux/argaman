import { useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listAllCharges } from '@argaman/api-client';
import { businessDate, isValidIsoDate } from '@argaman/business-rules';
import { chargePeriod, groupRowsBySite, isChargeOverdue } from '@argaman/client-core';
import {
  ClosedSelect,
  DateField,
  FilterButton,
  FilterSheet,
  GroupedList,
  ListRow,
  PagedList,
  formatMoney,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import {
  CHARGE_STATUS_LABELS,
  CHARGE_TYPES,
  CHARGE_TYPE_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { ChargeType } from '@argaman/shared-types';

import { OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT, orDash, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Every charge across the customers: the nested list of principle 9 —
 * customer, site, charge — with the one filter button. Since round 2d
 * part 3 (item ב) this is one keyset-paged read of `GET /charges`, each row
 * carrying its own names: no per-site sweep, no 25-site cap, and the paid
 * history needs no narrowing to stay bounded — the pages do that.
 */
export default function StaffAllChargesScreen() {
  return (
    <OwnerOnly>
      <AllCharges />
    </OwnerOnly>
  );
}

type PaidState = 'unpaid' | 'paid' | 'all';

interface Filters {
  from: string;
  to: string;
  type: ChargeType | null;
  paidState: PaidState;
  customerId: string | null;
  siteId: string | null;
}

const DEFAULT_FILTERS: Filters = {
  from: '',
  to: '',
  type: null,
  paidState: 'unpaid',
  customerId: null,
  siteId: null,
};

function activeCount(filters: Filters): number {
  return (
    (filters.from === '' ? 0 : 1) +
    (filters.to === '' ? 0 : 1) +
    (filters.type === null ? 0 : 1) +
    (filters.paidState === 'unpaid' ? 0 : 1) +
    (filters.customerId === null ? 0 : 1) +
    (filters.siteId === null ? 0 : 1)
  );
}

function AllCharges() {
  const { api } = useSession();
  const router = useRouter();
  const sites = useSites(api);

  const [applied, setApplied] = useState<Filters>(DEFAULT_FILTERS);
  const [draft, setDraft] = useState<Filters>(DEFAULT_FILTERS);
  const [sheetOpen, setSheetOpen] = useState(false);

  // One paged read; a filter change starts again from the first page.
  const state = usePagedList(
    (cursor) =>
      listAllCharges(api, {
        status: applied.paidState === 'all' ? undefined : applied.paidState,
        charge_type: applied.type ?? undefined,
        customer_id: applied.customerId ?? undefined,
        site_id: applied.siteId ?? undefined,
        from: isValidIsoDate(applied.from) ? applied.from : undefined,
        to: isValidIsoDate(applied.to) ? applied.to : undefined,
        cursor,
        limit: PAGE_LIMIT,
      }),
    [api, applied],
  );

  const customerOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const site of sites.data ?? []) {
      if (!seen.has(site.customer_id)) seen.set(site.customer_id, site.customer_name);
    }
    return [...seen.entries()].map(([value, label]) => ({ value, label }));
  }, [sites.data]);

  const apply = () => {
    setApplied(draft);
    setSheetOpen(false);
  };
  const clear = () => {
    setDraft(DEFAULT_FILTERS);
    setApplied(DEFAULT_FILTERS);
    setSheetOpen(false);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>
        {applied.paidState === 'unpaid' ? 'כל החיובים שלא שולמו' : 'כל החיובים'}
      </Text>
      <FilterButton activeCount={activeCount(applied)} onPress={() => setSheetOpen(true)} />
      <FilterSheet
        visible={sheetOpen}
        activeCount={activeCount(applied)}
        onApply={apply}
        onClear={clear}
        onClose={() => setSheetOpen(false)}
      >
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
        <ClosedSelect
          label="שולם / לא שולם"
          value={draft.paidState}
          onChange={(next) => setDraft({ ...draft, paidState: next as PaidState })}
          options={[
            { value: 'unpaid', label: CHARGE_STATUS_LABELS.unpaid },
            { value: 'paid', label: CHARGE_STATUS_LABELS.paid },
            { value: 'all', label: 'הכול' },
          ]}
        />
        <ClosedSelect
          label="לקוח"
          value={draft.customerId ?? 'all'}
          onChange={(next) =>
            setDraft({ ...draft, customerId: next === 'all' ? null : next, siteId: null })
          }
          options={[{ value: 'all', label: 'כל הלקוחות' }, ...customerOptions]}
        />
        <ClosedSelect
          label="סניף"
          value={draft.siteId ?? 'all'}
          onChange={(next) => setDraft({ ...draft, siteId: next === 'all' ? null : next })}
          options={[
            { value: 'all', label: 'כל הסניפים' },
            ...(sites.data ?? []).map((site) => ({
              value: site.id,
              label: site.name,
              detail: site.customer_name,
              search: site.customer_name,
            })),
          ]}
        />
      </FilterSheet>

      <PagedList
        state={state}
        empty="אין חיובים שעונים על הסינון הזה."
        notLoaded="החיובים לא נטענו."
      >
        {(rows) => (
          <GroupedList
            groups={groupRowsBySite(rows, (charge) => ({
              customerId: charge.customer_id,
              customerName: charge.customer_name,
              siteId: charge.site_id,
              siteName: charge.site_name,
            }))}
            empty="אין חיובים שעונים על הסינון הזה."
            renderItem={(charge) => {
              // Round 2d part 3, item ד: lateness outranks "לא שולם" on the chip.
              const overdue = isChargeOverdue(charge, businessDate(new Date()));
              return (
                <ListRow
                  key={charge.id}
                  title={labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}
                  badge={overdue ? 'באיחור' : labelFor(CHARGE_STATUS_LABELS, charge.status)}
                  badgeTone={
                    overdue ? 'sos' : charge.status === 'paid' ? 'done' : 'awaitingPayment'
                  }
                  line2={`${chargePeriod(charge) ?? orDash(charge.description)} · ${formatMoney(charge.total)} כולל מע״מ`}
                  onPress={() => router.push(`/staff/finance/sites/${charge.site_id}/${charge.id}`)}
                />
              );
            }}
          />
        )}
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
});
