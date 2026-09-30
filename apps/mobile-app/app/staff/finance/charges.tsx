import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getFinancialDashboard, listSiteCharges, listSites } from '@argaman/api-client';
import type { ChargeSummary } from '@argaman/api-client';
import { compare, isValidIsoDate } from '@argaman/business-rules';
import { chargePeriod, groupRowsBySite } from '@argaman/client-core';
import {
  ClosedSelect,
  DateField,
  FilterButton,
  FilterSheet,
  GroupedList,
  ListRow,
  Note,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  CHARGE_STATUS_LABELS,
  CHARGE_TYPES,
  CHARGE_TYPE_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { ChargeType } from '@argaman/shared-types';

import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT, orDash, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Every charge that was not paid, across the customers (round 2c): the
 * nested list of principle 9 — customer, site, charge — with the one filter
 * button. There is no cross-site charge endpoint, so the screen reads each
 * debtor site's charges through the existing per-site list, capped to the
 * largest debts; a look at what WAS paid asks for a customer or a site
 * first, so the fan-out stays bounded.
 */
export default function StaffAllChargesScreen() {
  return (
    <OwnerOnly>
      <AllCharges />
    </OwnerOnly>
  );
}

/** The most debtor sites read in one sweep when no customer is chosen. */
const MAX_SITES = 25;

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

interface ChargeRow {
  charge: ChargeSummary;
  siteId: string;
}

interface ChargesAnswer {
  rows: ChargeRow[];
  /** More debtor sites exist than the sweep read. */
  capped: boolean;
  /** The paid view waits for a customer or a site to be chosen. */
  needsNarrowing: boolean;
}

function AllCharges() {
  const { api } = useSession();
  const router = useRouter();
  const sites = useSites(api);

  const [applied, setApplied] = useState<Filters>(DEFAULT_FILTERS);
  const [draft, setDraft] = useState<Filters>(DEFAULT_FILTERS);
  const [sheetOpen, setSheetOpen] = useState(false);

  const load = useCallback(async (): Promise<ChargesAnswer> => {
    const status = applied.paidState === 'all' ? undefined : applied.paidState;
    const period = {
      from: isValidIsoDate(applied.from) ? applied.from : undefined,
      to: isValidIsoDate(applied.to) ? applied.to : undefined,
    };

    let siteIds: string[];
    let capped = false;
    if (applied.siteId !== null) {
      siteIds = [applied.siteId];
    } else if (applied.customerId !== null) {
      const page = await listSites(api, { customer_id: applied.customerId, limit: PAGE_LIMIT });
      siteIds = page.items.map((site) => site.id);
    } else if (applied.paidState !== 'unpaid') {
      // Every site's paid history in one sweep would be unbounded work.
      return { rows: [], capped: false, needsNarrowing: true };
    } else {
      const dashboard = await getFinancialDashboard(api);
      const debtors = dashboard.receivables.by_site
        .filter((row) => !row.in_credit)
        .sort((left, right) => compare(right.outstanding_balance, left.outstanding_balance))
        .map((row) => row.site_id);
      capped = debtors.length > MAX_SITES;
      siteIds = debtors.slice(0, MAX_SITES);
    }

    const pages = await Promise.all(
      siteIds.map(async (siteId) => {
        const page = await listSiteCharges(api, siteId, {
          status,
          ...period,
          limit: PAGE_LIMIT,
        });
        return page.items.map((charge): ChargeRow => ({ charge, siteId }));
      }),
    );
    return { rows: pages.flat(), capped, needsNarrowing: false };
  }, [api, applied]);
  const state = useAsync(load, [api, applied]);

  const siteInfo = useMemo(
    () => new Map((sites.data ?? []).map((site) => [site.id, site])),
    [sites.data],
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

      <Loaded state={state} notFound="החיובים לא נטענו.">
        {(answer) => {
          if (answer.needsNarrowing) {
            return (
              <Note>
                כדי לראות גם חיובים ששולמו, בחרו קודם לקוח או סניף בסינון — כך הרשימה נשארת קריאה.
              </Note>
            );
          }
          const shown = answer.rows
            .filter((row) => applied.type === null || row.charge.charge_type === applied.type)
            .sort((left, right) => right.charge.created_at.localeCompare(left.charge.created_at));
          const groups = groupRowsBySite(shown, (row) => {
            const info = siteInfo.get(row.siteId);
            return {
              customerId: info?.customer_id ?? row.siteId,
              customerName: info?.customer_name ?? '',
              siteId: row.siteId,
              siteName: info?.name ?? '',
            };
          });
          return (
            <>
              {answer.capped ? (
                <Note>
                  {`מוצגים החיובים של ${String(MAX_SITES)} הסניפים עם החוב הגדול ביותר. לסניף אחר — בחרו אותו בסינון.`}
                </Note>
              ) : null}
              <GroupedList
                groups={groups}
                empty="אין חיובים שעונים על הסינון הזה."
                renderItem={(row: ChargeRow) => (
                  <ListRow
                    key={row.charge.id}
                    title={labelFor(CHARGE_TYPE_LABELS, row.charge.charge_type)}
                    badge={labelFor(CHARGE_STATUS_LABELS, row.charge.status)}
                    badgeTone={row.charge.status === 'paid' ? 'done' : 'awaitingPayment'}
                    line2={`${chargePeriod(row.charge) ?? orDash(row.charge.description)} · ${formatMoney(row.charge.total)} כולל מע״מ`}
                    onPress={() =>
                      router.push(`/staff/finance/sites/${row.siteId}/${row.charge.id}`)
                    }
                  />
                )}
              />
            </>
          );
        }}
      </Loaded>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
});
