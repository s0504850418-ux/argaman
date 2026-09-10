import { listAuditLog } from '@argaman/api-client';
import type { AuditEntry } from '@argaman/api-client';

import {
  Badge,
  Card,
  DataTable,
  ErrorPanel,
  FilterTabs,
  PageHeader,
  Section,
  SelectField,
  SubmitButton,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import { AUDIT_ACTION_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The audit trail.
 *
 * Read when something has gone wrong, so the screen is built for scanning: one
 * line per entry, the actor named rather than identified by a uuid, and the
 * request id kept visible because it is what ties an entry to the server log
 * of the request that caused it.
 *
 * There is nothing to edit here and there never will be. The table refuses
 * UPDATE and DELETE at the database, so this screen has no write of any kind.
 *
 * A day means a day in Jerusalem: the API converts the window explicitly
 * rather than inheriting whatever timezone the connection happens to have, so
 * an entry at ten at night belongs to the day the office thinks it does.
 */

const PAGE_SIZE = 100;

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{
    entity_type?: string;
    entity_id?: string;
    site_id?: string;
    action?: string;
    actor_employee_id?: string;
    from?: string;
    to?: string;
    override?: string;
    cursor?: string;
  }>;
}) {
  const params = await searchParams;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="יומן פעולות" />
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            יומן הפעולות פתוח להנהלה בלבד.
          </p>
        </Card>
      </>
    );
  }

  let entries: AuditEntry[];
  let nextCursor: string | null;

  try {
    const page = await listAuditLog(serverApiClient(), {
      entity_type: params.entity_type === '' ? undefined : params.entity_type,
      entity_id: params.entity_id === '' ? undefined : params.entity_id,
      site_id: params.site_id === '' ? undefined : params.site_id,
      action: params.action === '' ? undefined : params.action,
      actor_employee_id: params.actor_employee_id === '' ? undefined : params.actor_employee_id,
      from: params.from === '' ? undefined : params.from,
      to: params.to === '' ? undefined : params.to,
      // Sent only when asked for: the server coerces, and any value is true.
      override_used: params.override === '1' ? true : undefined,
      cursor: params.cursor ?? null,
      limit: PAGE_SIZE,
    });
    entries = page.items;
    nextCursor = page.meta.next_cursor ?? null;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<AuditEntry>[] = [
    { header: 'מתי', cell: (entry) => formatInstant(entry.occurred_at) },
    {
      header: 'מי',
      // A null actor is the system itself — a job, or a database default —
      // rather than a person whose name is missing.
      cell: (entry) => entry.actor_name ?? entry.actor_type ?? 'המערכת',
    },
    { header: 'הפעולה', cell: (entry) => labelFor(AUDIT_ACTION_LABELS, entry.action) },
    {
      header: 'על מה',
      cell: (entry) =>
        `${entry.entity_type}${entry.entity_id === null ? '' : ` · ${entry.entity_id.slice(0, 8)}`}`,
    },
    {
      header: 'שינוי',
      cell: (entry) => <ValueSummary previous={entry.previous_value} next={entry.new_value} />,
    },
    {
      header: 'עקיפה',
      cell: (entry) =>
        entry.tenant_boundary_override_used ? <Badge label="עקיפת גבול" tone="danger" /> : '—',
    },
    {
      header: 'מזהה בקשה',
      cell: (entry) => (entry.request_id === null ? '—' : entry.request_id.slice(0, 8)),
    },
  ];

  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key !== 'cursor' && value !== undefined && value !== '') query.set(key, value);
  }
  const base = query.toString() === '' ? '/audit' : `/audit?${query.toString()}`;

  return (
    <>
      <PageHeader
        title="יומן פעולות"
        description="רישום בלתי הפיך של פעולות קריטיות. אין כאן עריכה ואין מחיקה — הטבלה אוסרת אותן ברמת בסיס הנתונים."
      />

      <form className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField
          name="action"
          label="הפעולה"
          defaultValue={params.action ?? ''}
          options={[
            { value: '', label: 'כל הפעולות' },
            ...Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => ({ value, label })),
          ]}
        />
        <TextField
          name="entity_type"
          label="סוג הישות"
          defaultValue={params.entity_type ?? ''}
          hint="למשל tickets"
        />
        <TextField name="entity_id" label="מזהה הישות" defaultValue={params.entity_id ?? ''} />
        <TextField name="site_id" label="מזהה אתר" defaultValue={params.site_id ?? ''} />
        <TextField
          name="actor_employee_id"
          label="מזהה עובד"
          defaultValue={params.actor_employee_id ?? ''}
        />
        <TextField name="from" label="מתאריך" type="date" defaultValue={params.from ?? ''} />
        <TextField name="to" label="עד תאריך" type="date" defaultValue={params.to ?? ''} />
        <label className="flex items-end gap-2 text-sm">
          <input
            type="checkbox"
            name="override"
            value="1"
            defaultChecked={params.override === '1'}
          />
          <span>רק פעולות עם עקיפת גבול לקוח</span>
        </label>
        <div>
          <SubmitButton label="סינון" />
        </div>
      </form>

      <DataTable
        columns={columns}
        rows={entries}
        rowKey={(entry) => entry.id}
        empty="אין רישומים שעונים על הסינון הזה."
      />

      {(nextCursor !== null || params.cursor !== undefined) && (
        <FilterTabs
          options={[
            ...(params.cursor !== undefined
              ? [{ href: base, label: 'חזרה לרישומים החדשים', active: false }]
              : []),
            ...(nextCursor !== null
              ? [
                  {
                    href: `${base}${base.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(nextCursor)}`,
                    label: 'לרישומים ישנים יותר',
                    active: false,
                  },
                ]
              : []),
          ]}
        />
      )}

      <Section title="על התאריכים">
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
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
 * The stored values are arbitrary objects, and a table cell is the wrong place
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
