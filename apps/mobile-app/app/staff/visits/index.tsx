import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { listEmployees, listSos, listVisits } from '@argaman/api-client';
import type { EmployeeSummary, VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate, isValidIsoDate } from '@argaman/business-rules';
import { groupRowsBySite } from '@argaman/client-core';
import {
  ClosedSelect,
  DateField,
  Empty,
  ErrorPanel,
  FilterButton,
  FilterSheet,
  GroupedList,
  ListRow,
  Loading,
  formatInstant,
  formatLocalTime,
  formatMinutes,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  SOS_STATUS_LABELS,
  VISIT_STATUSES,
  VISIT_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { IsoDate, VisitStatus } from '@argaman/shared-types';
import type { ChipTone } from '@argaman/design-tokens';

import { CustomerSitePicker } from '@/components/customer-site-picker';
import { DayHeading } from '@/components/day-heading';
import { Heading, OwnerOnly } from '@/components/staff-ui';
import { serviceAreaOptions, siteRowRefFrom, technicianOptions } from '@/lib/filters';
import { PAGE_LIMIT, useSites } from '@/lib/staff';

import { palette } from '@argaman/design-tokens';

/**
 * The visit board, by day (round 2c): a heading per day, and inside it the
 * nested business←site←visits list, so no row repeats its date. One filter
 * button holds everything that narrows it; the default window is today plus
 * two weeks, without the cancelled visits.
 *
 * `GET /visits` returns everything inside the window in one response, so
 * there is no paging here. Creating visits moved to the site's plan screen.
 */
const DEFAULT_WINDOW_DAYS = 13;

/** The date-range choices of the filter sheet. */
type RangeKey = 'coming' | 'today' | 'this_week' | 'next_week' | 'custom';

const RANGE_OPTIONS: readonly { value: RangeKey; label: string }[] = [
  { value: 'coming', label: 'השבועיים הקרובים' },
  { value: 'today', label: 'היום' },
  { value: 'this_week', label: 'השבוע' },
  { value: 'next_week', label: 'השבוע הבא' },
  { value: 'custom', label: 'מותאם' },
];

function isRangeKey(value: string): value is RangeKey {
  return RANGE_OPTIONS.some((option) => option.value === value);
}

/** 0 = Sunday, for a `YYYY-MM-DD` business date. */
function dayOfWeek(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** The `from`/`to` window a range choice means, on the given business day. */
function rangeWindow(
  range: RangeKey,
  today: IsoDate,
  custom: { from: string; to: string },
): { from: string; to: string } {
  switch (range) {
    case 'today':
      return { from: today, to: today };
    case 'this_week':
      return { from: today, to: addDaysToIsoDate(today, 6 - dayOfWeek(today)) };
    case 'next_week': {
      const sunday = addDaysToIsoDate(today, 7 - dayOfWeek(today));
      return { from: sunday, to: addDaysToIsoDate(sunday, 6) };
    }
    case 'custom':
      if (isValidIsoDate(custom.from) && isValidIsoDate(custom.to)) return custom;
      return { from: today, to: addDaysToIsoDate(today, DEFAULT_WINDOW_DAYS) };
    case 'coming':
      return { from: today, to: addDaysToIsoDate(today, DEFAULT_WINDOW_DAYS) };
  }
}

interface VisitFilters {
  serviceArea: string;
  customerId: string;
  siteId: string;
  status: string;
  technicianId: string;
  range: RangeKey;
  from: string;
  to: string;
}

const NO_FILTERS: VisitFilters = {
  serviceArea: '',
  customerId: '',
  siteId: '',
  status: '',
  technicianId: '',
  range: 'coming',
  from: '',
  to: '',
};

function countActive(filters: VisitFilters): number {
  const fields = [
    filters.serviceArea,
    filters.customerId,
    filters.siteId,
    filters.status,
    filters.technicianId,
  ].filter((value) => value !== '').length;
  return fields + (filters.range === 'coming' ? 0 : 1);
}

function isVisitStatus(value: string): value is VisitStatus {
  return (VISIT_STATUSES as readonly string[]).includes(value);
}

const STATUS_TONE: Readonly<Record<VisitStatus, ChipTone>> = {
  scheduled: 'planned',
  in_progress: 'inProgress',
  completed: 'done',
  cancelled: 'cancelled',
};

export default function StaffVisitsScreen() {
  return (
    <OwnerOnly>
      <VisitsBoard />
    </OwnerOnly>
  );
}

function VisitsBoard() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ site_id?: string; status?: string }>();
  const today = businessDate(new Date());

  const fromRoute: VisitFilters = {
    ...NO_FILTERS,
    status: params.status !== undefined && isVisitStatus(params.status) ? params.status : '',
    siteId: params.site_id ?? '',
  };
  const [applied, setApplied] = useState<VisitFilters>(fromRoute);
  const [draft, setDraft] = useState<VisitFilters>(fromRoute);
  const [sheetOpen, setSheetOpen] = useState(false);

  const sites = useSites(api);
  const employeesLoad = useCallback(
    () => listEmployees(api).catch(() => [] as EmployeeSummary[]),
    [api],
  );
  const employees = useAsync(employeesLoad, [api]);
  // Open emergencies ride the board too (finding 7, 2026-10-01): display
  // and navigation only — a call is not a visit, is counted nowhere as one,
  // and its buttons live on its own screen. A refusal hides the strip.
  const openSosLoad = useCallback(
    () =>
      listSos(api, { open_only: true })
        .then((page) => page.items)
        .catch(() => []),
    [api],
  );
  const openSos = useAsync(openSosLoad, [api]);

  const window = rangeWindow(applied.range, today, { from: applied.from, to: applied.to });
  const status =
    applied.status !== '' && isVisitStatus(applied.status) ? applied.status : undefined;
  const siteId = applied.siteId === '' ? undefined : applied.siteId;

  // The technician filter is the server's own (round 2d item 1.2): only
  // visits the chosen employee actually holds a live assignment on.
  const technicianId = applied.technicianId === '' ? undefined : applied.technicianId;

  const load = useCallback(
    () =>
      listVisits(api, {
        from: window.from,
        to: window.to,
        status,
        site_id: siteId,
        technician_id: technicianId,
        limit: PAGE_LIMIT,
      }),
    [api, window.from, window.to, status, siteId, technicianId],
  );
  const state = useAsync(load, [api, window.from, window.to, status, siteId, technicianId]);

  const edit = (change: Partial<VisitFilters>) =>
    setDraft((current) => ({ ...current, ...change }));
  const apply = () => {
    setApplied(draft);
    setSheetOpen(false);
  };
  const clear = () => {
    setDraft(NO_FILTERS);
    setApplied(NO_FILTERS);
    setSheetOpen(false);
  };

  // The board's default hides what was cancelled; asking for a status —
  // "בוטל" included — shows exactly that status. The technician filter no
  // longer runs here: the server answers it over the actual assignments.
  const shown = (state.data?.items ?? [])
    .filter((visit) => {
      if (applied.status === '' && visit.status === 'cancelled') return false;
      const site = (sites.data ?? []).find((candidate) => candidate.id === visit.site_id);
      if (applied.customerId !== '' && site?.customer_id !== applied.customerId) return false;
      if (applied.serviceArea !== '' && site?.service_area !== applied.serviceArea) return false;
      return true;
    })
    .sort((left, right) => {
      const byDate = left.scheduled_date.localeCompare(right.scheduled_date);
      return byDate !== 0
        ? byDate
        : left.scheduled_start_time.localeCompare(right.scheduled_start_time);
    });

  // One section per day, in date order, each nested business←site←visits.
  const days: { date: string; visits: VisitSummary[] }[] = [];
  for (const visit of shown) {
    const last = days[days.length - 1];
    if (last?.date === visit.scheduled_date) last.visits.push(visit);
    else days.push({ date: visit.scheduled_date, visits: [visit] });
  }

  const siteList = sites.data ?? [];

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.topRow}>
        <FilterButton activeCount={countActive(applied)} onPress={() => setSheetOpen(true)} />
      </View>

      <FilterSheet
        visible={sheetOpen}
        activeCount={countActive(applied)}
        onApply={apply}
        onClear={clear}
        onClose={() => setSheetOpen(false)}
      >
        <ClosedSelect
          label="אזור שירות"
          options={[{ value: '', label: 'כל האזורים' }, ...serviceAreaOptions(siteList)]}
          value={draft.serviceArea}
          onChange={(next) => edit({ serviceArea: next })}
          placeholder="כל האזורים"
        />
        <CustomerSitePicker
          sites={siteList}
          customerId={draft.customerId === '' ? null : draft.customerId}
          siteId={draft.siteId === '' ? null : draft.siteId}
          onPick={(next) => edit({ customerId: next.customerId ?? '', siteId: next.siteId ?? '' })}
          allLabel="כל הלקוחות"
          branchAllLabel="כל הסניפים"
        />
        <ClosedSelect
          label="סטטוס"
          options={[
            { value: '', label: 'הכול חוץ ממבוטלים' },
            ...VISIT_STATUSES.map((value) => ({ value, label: VISIT_STATUS_LABELS[value] })),
          ]}
          value={draft.status}
          onChange={(next) => edit({ status: next })}
          placeholder="הכול חוץ ממבוטלים"
        />
        <ClosedSelect
          label="טכנאי"
          options={[{ value: '', label: 'כל הטכנאים' }, ...technicianOptions(employees.data ?? [])]}
          value={draft.technicianId}
          onChange={(next) => edit({ technicianId: next })}
          placeholder="כל הטכנאים"
        />
        <ClosedSelect
          label="טווח תאריכים"
          options={[...RANGE_OPTIONS]}
          value={draft.range}
          onChange={(next) => {
            if (isRangeKey(next)) edit({ range: next });
          }}
        />
        {draft.range === 'custom' ? (
          <>
            <DateField
              label="מתאריך"
              value={draft.from}
              onChange={(next) => edit({ from: next })}
            />
            <DateField label="עד תאריך" value={draft.to} onChange={(next) => edit({ to: next })} />
          </>
        ) : null}
      </FilterSheet>

      {(openSos.data ?? []).length === 0 ? null : (
        <>
          <Heading
            title="קריאות חירום פתוחות"
            description="לחיצה פותחת את מסך הקריאה, עם המצב והכפתורים שלה"
          />
          {(openSos.data ?? []).map((call) => (
            <ListRow
              key={call.id}
              title={`קריאת חירום · ${call.site_name}`}
              badge={labelFor(SOS_STATUS_LABELS, call.status)}
              badgeTone="sos"
              line2={`${call.site_address ?? ''} · יעד הגעה ${formatInstant(call.arrival_target_at)}`}
              onPress={() => router.push(`/staff/sos/${call.id}`)}
            />
          ))}
        </>
      )}

      {state.loading ? (
        <Loading />
      ) : state.error !== null ? (
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      ) : days.length === 0 ? (
        <Empty label="אין ביקורים בטווח התאריכים הזה." />
      ) : (
        days.map((day) => (
          <View key={day.date} style={styles.day}>
            {/* A distinct band per day (finding 16): today says so, and the
                count says how much of it there is. */}
            <DayHeading date={day.date} count={day.visits.length} today={today} />
            <GroupedList
              groups={groupRowsBySite(day.visits, (visit) =>
                siteRowRefFrom(sites.data, visit.site_id, visit.site_name),
              )}
              empty="אין ביקורים ביום הזה."
              renderItem={(visit) => (
                <ListRow
                  key={visit.id}
                  title={`${formatLocalTime(visit.scheduled_start_time)} · ${formatMinutes(visit.planned_duration_minutes)}`}
                  badge={labelFor(VISIT_STATUS_LABELS, visit.status)}
                  badgeTone={STATUS_TONE[visit.status]}
                  line2={visit.site_address}
                  onPress={() => router.push(`/staff/visits/${visit.id}`)}
                />
              )}
            />
          </View>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  topRow: { flexDirection: 'row-reverse', alignItems: 'center' },
  day: { gap: 6 },
});
