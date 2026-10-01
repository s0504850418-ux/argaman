import { listAuditLog, listEmployees, listSites } from '@argaman/api-client';
import type { AuditEntry } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import { AUDIT_ACTOR_TYPE_LABELS } from '@argaman/shared-types';

import { CollapsedSection, FilterPanel, SearchForm } from '@/components/entity-ui';
import {
  Card,
  DateField,
  EmptyState,
  ErrorPanel,
  Field,
  FieldGrid,
  HiddenField,
  PageHeader,
  RowLink,
  Section,
  SelectField,
} from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import { AUDIT_ACTION_LABELS, AUDIT_ENTITY_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The audit trail.
 *
 * Read when something has gone wrong, so the screen is built for scanning:
 * one compact line per entry — when, who, what was done — and the technical
 * detail (the record, the changed fields, the request id) folded under the
 * line rather than spread over six columns. The request id stays, because it
 * is what ties an entry to the server log of the request that caused it.
 *
 * There is nothing to edit here and there never will be. The table refuses
 * UPDATE and DELETE at the database, so this screen has no write of any kind.
 *
 * A day means a day in Jerusalem: the API converts the window explicitly
 * rather than inheriting whatever timezone the connection happens to have, so
 * an entry at ten at night belongs to the day the office thinks it does.
 *
 * The filters are chosen by name — a site, a member of staff, a kind of record
 * — never typed as an identifier (owner instruction 7ז, 2026-09-24: nobody
 * knows the UUIDs). An identifier still arriving in the address, from a link
 * elsewhere, is honoured and kept.
 */

/** Adds the value in the address when a list does not have it, so it is not silently dropped. */
function withCurrent(
  options: { value: string; label: string }[],
  current: string | undefined,
  label: string,
): { value: string; label: string }[] {
  if (
    current === undefined ||
    current === '' ||
    options.some((option) => option.value === current)
  ) {
    return options;
  }
  return [...options, { value: current, label }];
}

const PAGE_SIZE = 100;

/**
 * The kinds of record, grouped by subject (round 2c principle 2) so the one
 * long alphabet of entity types reads as six short lists. A type the server
 * writes tomorrow and nobody has grouped yet falls into "מערכת" rather than
 * out of the select.
 */
const ENTITY_GROUP_KEYS: readonly { label: string; keys: readonly string[] }[] = [
  {
    label: 'לקוחות וסניפים',
    keys: [
      'customers',
      'sites',
      'site_plans',
      'site_contract_terms',
      'customer_payment_terms',
      'leads',
      'lead_import_runs',
    ],
  },
  {
    label: 'תקלות, ביקורים וחירום',
    keys: [
      'tickets',
      'visits',
      'sos_requests',
      'sos_trigger_reasons',
      'time_overages',
      'surcharge_applications',
    ],
  },
  {
    label: 'כספים',
    keys: [
      'charges',
      'credit_notes',
      'quotes',
      'expenses',
      'expense_categories',
      'excel_import_batches',
      'technician_hour_cost_overrides',
    ],
  },
  {
    label: 'מחירונים',
    keys: [
      'plan_templates',
      'maintenance_rate_tiers',
      'maintenance_catalog_items',
      'maintenance_surcharges',
    ],
  },
  { label: 'צוות ומשתמשים', keys: ['employees', 'customer_users'] },
  { label: 'מערכת', keys: ['device_tokens', 'offline_reconciliation_items'] },
];

function entityGroups(): { label: string; options: { value: string; label: string }[] }[] {
  const grouped = new Set(ENTITY_GROUP_KEYS.flatMap((group) => group.keys));
  const leftover = Object.keys(AUDIT_ENTITY_LABELS).filter((key) => !grouped.has(key));
  return ENTITY_GROUP_KEYS.map((group) => ({
    label: group.label,
    options: [...group.keys, ...(group.label === 'מערכת' ? leftover : [])]
      .filter((key) => key in AUDIT_ENTITY_LABELS)
      .map((key) => ({ value: key, label: AUDIT_ENTITY_LABELS[key] ?? key })),
  }));
}

/** The quick windows of "טווח תאריכים", resolved to business dates. */
function rangeWindow(
  range: string | undefined,
  from: string | undefined,
  to: string | undefined,
): { from: string | undefined; to: string | undefined } {
  const today = businessDate(new Date());
  if (range === 'today') return { from: today, to: today };
  if (range === 'week') {
    // The business week opens on Sunday. A business date has no time of day,
    // so it is read back in UTC on purpose.
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    return { from: weekday === 0 ? today : addDaysToIsoDate(today, -weekday), to: undefined };
  }
  if (range === 'month') return { from: `${today.slice(0, 8)}01`, to: undefined };
  return { from, to };
}

/** Who acted: the person by name, or the actor type by its label. */
function actorLine(entry: AuditEntry): string {
  if (entry.actor_name !== null) return entry.actor_name;
  return labelFor(AUDIT_ACTOR_TYPE_LABELS, entry.actor_type ?? 'system');
}

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{
    entity_type?: string;
    entity_id?: string;
    customer_id?: string;
    site_id?: string;
    action?: string;
    actor_employee_id?: string;
    from?: string;
    to?: string;
    range?: string;
    q?: string;
    cursor?: string;
  }>;
}) {
  const params = await searchParams;
  const term = (params.q ?? '').trim();
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="יומן פעולות" />
        <Card>
          <p className="text-sm text-muted">יומן הפעולות פתוח להנהלה בלבד.</p>
        </Card>
      </>
    );
  }

  const timeWindow = rangeWindow(
    params.range,
    params.from === '' ? undefined : params.from,
    params.to === '' ? undefined : params.to,
  );

  let entries: AuditEntry[];
  let nextCursor: string | null;
  let customerChoices: { value: string; label: string }[];
  let panelCustomer: string | undefined;
  let panelCustomerSites: { value: string; label: string }[];
  let employeeOptions: { value: string; label: string }[];

  try {
    const client = serverApiClient();
    // The lists come first: the business->branch filter (finding 15) resolves
    // a single-branch business to its one site before the journal is asked.
    const [sites, employees] = await Promise.all([
      listSites(client, { limit: 200 }).catch(() => ({ items: [], meta: {} })),
      listEmployees(client).catch(() => []),
    ]);

    const customerParam = params.customer_id === '' ? undefined : params.customer_id;
    const siteParam = params.site_id === '' ? undefined : params.site_id;
    const ownSites =
      customerParam === undefined
        ? []
        : sites.items.filter((site) => site.customer_id === customerParam);
    // A branch of some OTHER business is a stale leftover of switching the
    // business in the panel, and must not narrow. A site the 200-item list
    // does not know (a deep link) is trusted as it always was.
    const siteBelongs =
      siteParam !== undefined &&
      (customerParam === undefined ||
        ownSites.some((site) => site.id === siteParam) ||
        !sites.items.some((site) => site.id === siteParam));
    const effectiveSiteId =
      siteParam !== undefined && siteBelongs
        ? siteParam
        : ownSites.length === 1
          ? ownSites[0]?.id
          : undefined;

    const page = await listAuditLog(client, {
      entity_type: params.entity_type === '' ? undefined : params.entity_type,
      entity_id: params.entity_id === '' ? undefined : params.entity_id,
      site_id: effectiveSiteId,
      action: params.action === '' ? undefined : params.action,
      actor_employee_id: params.actor_employee_id === '' ? undefined : params.actor_employee_id,
      from: timeWindow.from,
      to: timeWindow.to,
      // The search runs on the server since round 2d (item 1.3): the whole
      // journal answers, not the loaded page.
      q: term === '' ? undefined : term,
      cursor: params.cursor ?? null,
      limit: PAGE_SIZE,
    });
    entries = page.items;
    nextCursor = page.meta.next_cursor ?? null;

    customerChoices = [
      ...new Map(sites.items.map((site) => [site.customer_id, site.customer_name])),
    ]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, 'he'));
    panelCustomer =
      customerParam ??
      (siteParam === undefined
        ? undefined
        : sites.items.find((site) => site.id === siteParam)?.customer_id);
    panelCustomerSites =
      panelCustomer === undefined
        ? []
        : sites.items
            .filter((site) => site.customer_id === panelCustomer)
            .map((site) => ({ value: site.id, label: site.name }));

    employeeOptions = employees
      .map((employee) => ({ value: employee.id, label: employee.full_name }))
      .sort((a, b) => a.label.localeCompare(b.label, 'he'));
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key !== 'cursor' && value !== undefined && value !== '') query.set(key, value);
  }
  const base = query.toString() === '' ? '/audit' : `/audit?${query.toString()}`;

  const activeCount = [
    params.action,
    params.entity_type,
    params.customer_id ?? params.site_id,
    params.actor_employee_id,
    params.entity_id,
    timeWindow.from ?? timeWindow.to,
  ].filter((value) => value !== undefined && value !== '').length;

  // Searching keeps the filters, and filtering keeps the search: each form
  // carries the other's values as hidden fields.
  const keptFilters: Record<string, string> = {};
  for (const key of [
    'action',
    'entity_type',
    'customer_id',
    'site_id',
    'actor_employee_id',
    'entity_id',
    'from',
    'to',
    'range',
  ] as const) {
    const value = params[key];
    if (value !== undefined && value !== '') keptFilters[key] = value;
  }

  return (
    <>
      <PageHeader
        title="יומן פעולות"
        description="רישום של פעולות חשובות: מי עשה מה ומתי. אי אפשר לערוך או למחוק רישום."
      />

      <div className="mb-4 space-y-3">
        <SearchForm
          action="/audit"
          defaultValue={term}
          placeholder="חיפוש לפי עובד, פעולה או רשומה"
          hidden={keptFilters}
        />

        <FilterPanel
          action="/audit"
          activeCount={activeCount}
          clearHref="/audit"
          {...(term === '' ? {} : { hidden: { q: term } })}
        >
          <SelectField
            name="actor_employee_id"
            label="עובד"
            defaultValue={params.actor_employee_id ?? ''}
            options={withCurrent(
              [{ value: '', label: 'כל העובדים' }, ...employeeOptions],
              params.actor_employee_id,
              'עובד שנבחר מקישור (לא פעיל)',
            )}
          />
          <SelectField
            name="entity_type"
            label="סוג הרשומה"
            defaultValue={params.entity_type ?? ''}
            options={
              // A type from a link that the label table does not know yet is
              // kept as itself rather than silently dropped.
              params.entity_type !== undefined &&
              params.entity_type !== '' &&
              !(params.entity_type in AUDIT_ENTITY_LABELS)
                ? [
                    { value: '', label: 'כל הסוגים' },
                    { value: params.entity_type, label: params.entity_type },
                  ]
                : [{ value: '', label: 'כל הסוגים' }]
            }
            groups={entityGroups()}
          />
          <SelectField
            name="action"
            label="הפעולה"
            defaultValue={params.action ?? ''}
            options={[
              { value: '', label: 'כל הפעולות' },
              ...Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => ({ value, label })),
            ]}
          />
          <SelectField
            name="customer_id"
            label="לקוח (עסק)"
            defaultValue={panelCustomer ?? ''}
            options={[{ value: '', label: 'כל הלקוחות' }, ...customerChoices]}
          />
          {panelCustomerSites.length > 1 ? (
            <SelectField
              name="site_id"
              label="סניף"
              defaultValue={params.site_id ?? ''}
              options={[{ value: '', label: 'כל הסניפים' }, ...panelCustomerSites]}
            />
          ) : null}
          <SelectField
            name="range"
            label="טווח תאריכים"
            defaultValue={params.range ?? ''}
            options={[
              { value: '', label: 'כל הזמן' },
              { value: 'today', label: 'היום' },
              { value: 'week', label: 'השבוע' },
              { value: 'month', label: 'החודש' },
              { value: 'custom', label: 'מותאם — לפי התאריכים למטה' },
            ]}
          />
          <DateField name="from" label="מתאריך" defaultValue={params.from ?? ''} />
          <DateField name="to" label="עד תאריך" defaultValue={params.to ?? ''} />
          {params.entity_id !== undefined && params.entity_id !== '' && (
            // A single record, reached from a link; kept while the other filters change.
            <HiddenField name="entity_id" value={params.entity_id} />
          )}
        </FilterPanel>
      </div>

      {entries.length === 0 ? (
        <EmptyState label="אין רישומים שעונים על הסינון הזה." />
      ) : (
        <div className="space-y-2">
          {entries.map((entry) => (
            <CollapsedSection
              key={entry.id}
              summary={`${formatInstant(entry.occurred_at)} · ${actorLine(entry)} · ${labelFor(AUDIT_ACTION_LABELS, entry.action)}`}
            >
              <FieldGrid>
                <Field
                  label="על מה"
                  value={`${labelFor(AUDIT_ENTITY_LABELS, entry.entity_type)}${entry.entity_id === null ? '' : ` · ${entry.entity_id.slice(0, 8)}`}`}
                />
                <Field
                  label="שינוי"
                  value={<ValueSummary previous={entry.previous_value} next={entry.new_value} />}
                />
                <Field
                  label="מזהה בקשה"
                  value={entry.request_id === null ? '—' : entry.request_id.slice(0, 8)}
                />
              </FieldGrid>
            </CollapsedSection>
          ))}
        </div>
      )}

      {(nextCursor !== null || params.cursor !== undefined) && (
        <div className="mt-3 flex flex-wrap gap-4 text-sm">
          {params.cursor !== undefined && <RowLink href={base} label="חזרה לרישומים החדשים" />}
          {nextCursor !== null && (
            <RowLink
              href={`${base}${base.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(nextCursor)}`}
              label="לרישומים ישנים יותר"
            />
          )}
        </div>
      )}

      <Section title="על התאריכים">
        <p className="text-sm text-muted">
          חלון התאריכים נספר לפי שעון ירושלים. רישום שנוצר בעשר בלילה שייך ליום שבו המשרד חושב שהוא
          נוצר, ולא ליום שאחריו.
        </p>
      </Section>
    </>
  );
}

/**
 * A one-line summary of a JSON change.
 *
 * The stored values are arbitrary objects, and a folded row is the wrong place
 * for a formatted document — so this names the fields that changed and leaves
 * the detail to whoever opens the record itself.
 */
function ValueSummary({ previous, next }: { previous: unknown; next: unknown }) {
  const keys = new Set<string>();
  for (const value of [previous, next]) {
    if (typeof value === 'object' && value !== null) {
      for (const key of Object.keys(value)) keys.add(key);
    }
  }

  if (keys.size === 0) return <>—</>;

  return <span className="text-xs">{[...keys].join(', ')}</span>;
}
