import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listAuditLog, listEmployees } from '@argaman/api-client';
import type { AuditEntry, ListAuditParams } from '@argaman/api-client';
import { businessDate, isValidIsoDate } from '@argaman/business-rules';
import {
  BottomSheet,
  ClosedSelect,
  DateField,
  FilterButton,
  FilterSheet,
  ListRow,
  Note,
  Row,
  SearchField,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import type { ClosedSelectGroup } from '@argaman/mobile-core';
import { AUDIT_ACTOR_TYPE_LABELS, labelFor } from '@argaman/shared-types';

import { Heading, OwnerOnly, PagedList } from '@/components/staff-ui';
import { AUDIT_ACTION_LABELS, AUDIT_ENTITY_LABELS } from '@/lib/audit-labels';
import { PAGE_LIMIT, usePagedList, useSites } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The audit trail, as the web's `/audit` (compacted round 2c item 8).
 *
 * Read when something has gone wrong, so the screen is built for scanning:
 * one compact row per entry — when · who · what was done — and the rest of
 * an entry (the record, the changed fields, the request id) behind a press.
 * The request id is kept because it is what ties an entry to the server log
 * of the request that caused it.
 *
 * There is nothing to edit here and there never will be. The table refuses
 * UPDATE and DELETE at the database, so this screen has no write of any kind.
 *
 * A day means a day in Jerusalem: the API converts the window explicitly
 * rather than inheriting whatever timezone the connection happens to have,
 * so an entry at ten at night belongs to the day the office thinks it does.
 *
 * One search box — answered by the server over the whole journal since round
 * 2d (item 1.3), a breath after typing — and one filter button: the member of
 * staff, the kind of record — grouped by subject — the site under its
 * customer, the date window, and the action itself, all closed selects that
 * search within themselves. The records page through "טעינת עוד"; the old
 * pickers' "מוצגות 30 מתוך 85" ceiling is gone with them.
 */
type AuditFilters = Omit<ListAuditParams, 'cursor' | 'limit'>;

const ACTION_OPTIONS = Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => ({
  value,
  label,
}));

/**
 * The record kinds, grouped by subject (round 2c item 8). Every key of
 * AUDIT_ENTITY_LABELS is placed; a kind a future feature writes falls to
 * "מערכת" rather than out of the filter.
 */
const ENTITY_GROUP_NAMES = [
  'לקוחות וסניפים',
  'תקלות, ביקורים וחירום',
  'כספים',
  'מחירונים',
  'צוות ומשתמשים',
  'מערכת',
] as const;

const ENTITY_GROUP_OF: Readonly<Record<string, (typeof ENTITY_GROUP_NAMES)[number]>> = {
  customers: 'לקוחות וסניפים',
  sites: 'לקוחות וסניפים',
  site_plans: 'לקוחות וסניפים',
  site_contract_terms: 'לקוחות וסניפים',
  leads: 'לקוחות וסניפים',
  lead_import_runs: 'לקוחות וסניפים',
  tickets: 'תקלות, ביקורים וחירום',
  visits: 'תקלות, ביקורים וחירום',
  sos_requests: 'תקלות, ביקורים וחירום',
  time_overages: 'תקלות, ביקורים וחירום',
  surcharge_applications: 'תקלות, ביקורים וחירום',
  charges: 'כספים',
  credit_notes: 'כספים',
  expenses: 'כספים',
  expense_categories: 'כספים',
  excel_import_batches: 'כספים',
  technician_hour_cost_overrides: 'כספים',
  customer_payment_terms: 'כספים',
  quotes: 'כספים',
  plan_templates: 'מחירונים',
  maintenance_rate_tiers: 'מחירונים',
  maintenance_catalog_items: 'מחירונים',
  maintenance_surcharges: 'מחירונים',
  employees: 'צוות ומשתמשים',
  customer_users: 'צוות ומשתמשים',
  sos_trigger_reasons: 'מערכת',
  device_tokens: 'מערכת',
  offline_reconciliation_items: 'מערכת',
};

const ENTITY_GROUPS: readonly ClosedSelectGroup[] = ENTITY_GROUP_NAMES.map((group) => ({
  label: group,
  options: Object.entries(AUDIT_ENTITY_LABELS)
    .filter(([value]) => (ENTITY_GROUP_OF[value] ?? 'מערכת') === group)
    .map(([value, label]) => ({ value, label })),
})).filter((group) => group.options.length > 0);

/** The date window: a preset, or the custom pair of pickers. */
type RangeKind = 'today' | 'week' | 'month' | 'custom';

const RANGE_OPTIONS: readonly { value: RangeKind; label: string }[] = [
  { value: 'today', label: 'היום' },
  { value: 'week', label: 'השבוע' },
  { value: 'month', label: 'החודש' },
  { value: 'custom', label: 'מותאם' },
];

function rangeBounds(
  kind: RangeKind | null,
  customFrom: string,
  customTo: string,
): { from?: string; to?: string } {
  const today = businessDate(new Date());
  if (kind === 'today') return { from: today, to: today };
  if (kind === 'week') {
    return { from: businessDate(new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)), to: today };
  }
  if (kind === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  if (kind === 'custom') {
    return {
      ...(isValidIsoDate(customFrom) ? { from: customFrom } : {}),
      ...(isValidIsoDate(customTo) ? { to: customTo } : {}),
    };
  }
  return {};
}

export default function StaffAuditScreen() {
  return (
    <OwnerOnly>
      <AuditLog />
    </OwnerOnly>
  );
}

interface DraftFilters {
  actorEmployeeId: string | null;
  entityType: string | null;
  siteId: string | null;
  range: RangeKind | null;
  from: string;
  to: string;
  action: string | null;
}

const NO_FILTERS: DraftFilters = {
  actorEmployeeId: null,
  entityType: null,
  siteId: null,
  range: null,
  from: '',
  to: '',
  action: null,
};

function activeCount(draft: DraftFilters): number {
  return [draft.actorEmployeeId, draft.entityType, draft.siteId, draft.range, draft.action].filter(
    (it) => it !== null,
  ).length;
}

function AuditLog() {
  const { api } = useSession();
  const sites = useSites(api);
  const loadEmployees = useCallback(() => listEmployees(api), [api]);
  const employees = useAsync(loadEmployees, [api]);

  const [chosen, setChosen] = useState<DraftFilters>(NO_FILTERS);
  const [draft, setDraft] = useState<DraftFilters>(NO_FILTERS);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [opened, setOpened] = useState<AuditEntry | null>(null);

  // The box filters as typed (principle 6); the request follows a breath later.
  useEffect(() => {
    const timer = setTimeout(() => setAppliedQ(query.trim()), 350);
    return () => clearTimeout(timer);
  }, [query]);

  const applied: AuditFilters = useMemo(
    () => ({
      action: chosen.action ?? undefined,
      entity_type: chosen.entityType ?? undefined,
      site_id: chosen.siteId ?? undefined,
      actor_employee_id: chosen.actorEmployeeId ?? undefined,
      q: appliedQ === '' ? undefined : appliedQ,
      ...rangeBounds(chosen.range, chosen.from, chosen.to),
    }),
    [chosen, appliedQ],
  );

  const state = usePagedList(
    (cursor) => listAuditLog(api, { ...applied, cursor, limit: PAGE_LIMIT }),
    [api, applied],
  );

  // The sites, under their customers, for the one closed select.
  const siteGroups: ClosedSelectGroup[] = useMemo(() => {
    const order: string[] = [];
    const byCustomer = new Map<string, ClosedSelectGroup['options'][number][]>();
    for (const site of sites.data ?? []) {
      let bucket = byCustomer.get(site.customer_name);
      if (bucket === undefined) {
        bucket = [];
        byCustomer.set(site.customer_name, bucket);
        order.push(site.customer_name);
      }
      bucket.push({
        value: site.id,
        label: site.name,
        detail: site.address,
        search: site.customer_name,
      });
    }
    return order.map((customer) => ({ label: customer, options: byCustomer.get(customer)! }));
  }, [sites.data]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        רישום של פעולות חשובות: מי עשה מה ומתי. אי אפשר לערוך או למחוק רישום.
      </Text>

      <SearchField value={query} onChangeText={setQuery} />
      <FilterButton
        activeCount={activeCount(chosen)}
        onPress={() => {
          setDraft(chosen);
          setSheetOpen(true);
        }}
      />
      <FilterSheet
        visible={sheetOpen}
        activeCount={activeCount(chosen)}
        onApply={() => {
          setChosen(draft);
          setSheetOpen(false);
        }}
        onClear={() => {
          setDraft(NO_FILTERS);
          setChosen(NO_FILTERS);
          setSheetOpen(false);
        }}
        onClose={() => setSheetOpen(false)}
      >
        <ClosedSelect
          label="עובד"
          value={draft.actorEmployeeId}
          onChange={(next) => setDraft((current) => ({ ...current, actorEmployeeId: next }))}
          placeholder="כל העובדים"
          searchable
          options={(employees.data ?? []).map((employee) => ({
            value: employee.id,
            label: employee.full_name,
          }))}
        />
        <ClosedSelect
          label="סוג הרשומה"
          value={draft.entityType}
          onChange={(next) => setDraft((current) => ({ ...current, entityType: next }))}
          placeholder="כל הסוגים"
          groups={ENTITY_GROUPS}
        />
        <ClosedSelect
          label="סניף"
          value={draft.siteId}
          onChange={(next) => setDraft((current) => ({ ...current, siteId: next }))}
          placeholder="כל הסניפים"
          groups={siteGroups}
        />
        <ClosedSelect
          label="טווח תאריכים"
          value={draft.range}
          onChange={(next) => {
            const found = RANGE_OPTIONS.find((it) => it.value === next);
            if (found !== undefined) {
              setDraft((current) => ({ ...current, range: found.value }));
            }
          }}
          placeholder="כל התאריכים"
          options={RANGE_OPTIONS.map(({ value, label }) => ({ value, label }))}
        />
        {draft.range === 'custom' ? (
          <>
            {/* Picked from the calendar, never typed; an empty date still
                means every date, so each can be cleared. */}
            <DateField
              label="מתאריך"
              value={draft.from}
              onChange={(next) => setDraft((current) => ({ ...current, from: next }))}
              placeholder="הכול"
              clearable
            />
            <DateField
              label="עד תאריך"
              value={draft.to}
              onChange={(next) => setDraft((current) => ({ ...current, to: next }))}
              placeholder="הכול"
              clearable
            />
          </>
        ) : null}
        <ClosedSelect
          label="הפעולה"
          value={draft.action}
          onChange={(next) => setDraft((current) => ({ ...current, action: next }))}
          placeholder="כל הפעולות"
          searchable
          options={ACTION_OPTIONS}
        />
      </FilterSheet>

      <PagedList
        state={state}
        empty="אין רישומים שעונים על הסינון הזה."
        notLoaded="יומן הפעולות לא נטען."
      >
        {(entries) =>
          entries.map((entry) => (
            <ListRow
              key={entry.id}
              title={labelFor(AUDIT_ACTION_LABELS, entry.action)}
              line2={`${formatInstant(entry.occurred_at)} · ${entryActor(entry)}`}
              onPress={() => setOpened(entry)}
            />
          ))
        }
      </PagedList>

      <EntrySheet entry={opened} onClose={() => setOpened(null)} />

      <Heading title="על התאריכים" />
      <Note>
        חלון התאריכים נספר לפי שעון ירושלים. רישום שנוצר בעשר בלילה שייך ליום שבו המשרד חושב שהוא
        נוצר, ולא ליום שאחריו.
      </Note>
    </ScrollView>
  );
}

/**
 * Who acted, in words: the person's name when there is one; otherwise the
 * actor's type through the shared table. A null actor is the system itself —
 * a job, or a database default — rather than a person whose name is missing.
 */
function entryActor(entry: AuditEntry): string {
  if (entry.actor_name !== null && entry.actor_name !== '') return entry.actor_name;
  if (entry.actor_type === null) return 'המערכת';
  return labelFor(AUDIT_ACTOR_TYPE_LABELS, entry.actor_type);
}

/** The rest of one entry, on press: the record, the change, the request id. */
function EntrySheet({ entry, onClose }: { entry: AuditEntry | null; onClose: () => void }) {
  if (entry === null) return null;
  return (
    <BottomSheet
      visible
      title={labelFor(AUDIT_ACTION_LABELS, entry.action)}
      explanation="רישום ביומן אי אפשר לערוך או למחוק; מזהה הבקשה מקשר אותו ליומן השרת."
      submitLabel="חזרה ליומן"
      cancelLabel="סגירה"
      onSubmit={onClose}
      onClose={onClose}
    >
      <Row label="מתי" value={formatInstant(entry.occurred_at)} />
      <Row label="מי" value={entryActor(entry)} />
      <Row
        label="על מה"
        value={`${labelFor(AUDIT_ENTITY_LABELS, entry.entity_type)}${entry.entity_id === null ? '' : ` · ${entry.entity_id.slice(0, 8)}`}`}
      />
      <Row label="שינוי" value={changedKeys(entry.previous_value, entry.new_value)} />
      <Row
        label="מזהה בקשה"
        value={entry.request_id === null ? '—' : entry.request_id.slice(0, 8)}
      />
    </BottomSheet>
  );
}

/**
 * A one-line summary of a JSON change, as the web's `ValueSummary`.
 *
 * The stored values are arbitrary objects, and a row is the wrong place for
 * a formatted document — so this names the fields that changed and leaves
 * the detail to whoever opens the record itself.
 */
function changedKeys(previous: unknown, next: unknown): string {
  const keys = new Set<string>();
  for (const value of [previous, next]) {
    if (typeof value === 'object' && value !== null) {
      for (const key of Object.keys(value)) keys.add(key);
    }
  }
  return keys.size === 0 ? '—' : [...keys].join(', ');
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
