import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { generateVisits, listSites, listVisits } from '@argaman/api-client';
import type { SiteSummary, VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import { VISIT_STATUSES } from '@argaman/shared-types';
import type { VisitStatus } from '@argaman/shared-types';

import {
  CancelLink,
  Card,
  DataTable,
  ErrorPanel,
  FilterTabs,
  FormCard,
  FormError,
  FormSuccess,
  LinkButton,
  PageHeader,
  ResponsiveList,
  RowLink,
  Section,
  SelectField,
  StackedList,
  StatusBadge,
  SubmitButton,
  TextField,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDateLong, formatMinutes, formatTime } from '@/lib/format';
import { optionalTextField, runAction, withDone, withError } from '@/lib/forms';
import { VISIT_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The visit board: a window of days, the work in each of them, and the job
 * that keeps the window full.
 *
 * Two weeks is the default because that is the horizon the office works to;
 * the window is in the address bar, so a different one can be sent to a
 * colleague. `GET /visits` returns everything inside the window in one
 * response — it accepts a cursor and ignores it — so there is no paging here
 * and pretending otherwise would invent a control that does nothing.
 */

const DEFAULT_WINDOW_DAYS = 13;

function isVisitStatus(value: string | undefined): value is VisitStatus {
  return value !== undefined && (VISIT_STATUSES as readonly string[]).includes(value);
}

function schedulingHref(params: {
  from: string;
  to: string;
  siteId?: string | undefined;
  status?: VisitStatus | undefined;
}): string {
  const query = new URLSearchParams({ from: params.from, to: params.to });
  if (params.siteId !== undefined && params.siteId !== '') query.set('site_id', params.siteId);
  if (params.status !== undefined) query.set('status', params.status);
  return `/scheduling?${query.toString()}`;
}

/**
 * Fills the rolling six-month window.
 *
 * Doc 2 §11 requires this to be safe to run twice, and it is: the generator is
 * deterministic and is told which dates already exist, so a second run creates
 * nothing and says so. The counts come back in the address bar because a
 * server action has no other way to tell a server-rendered page what happened.
 */
async function generate(formData: FormData) {
  'use server';

  const siteId = optionalTextField(formData, 'site_id');
  const back = optionalTextField(formData, 'back') ?? '/scheduling';

  let created = 0;
  let sites = 0;

  const failure = await runAction(async () => {
    const result = await generateVisits(serverApiClient(), { site_id: siteId });
    created = result.visits_created;
    sites = result.sites;
  });

  revalidatePath('/scheduling');

  if (failure !== null) redirect(withError(back, failure));
  redirect(`${withDone(back)}&created=${String(created)}&sites=${String(sites)}`);
}

export default async function SchedulingPage({
  searchParams,
}: {
  searchParams: Promise<{
    from?: string;
    to?: string;
    site_id?: string;
    status?: string;
    error?: string;
    done?: string;
    created?: string;
    sites?: string;
    generate?: string;
  }>;
}) {
  const params = await searchParams;
  const generating = params.generate === '1';
  const today = businessDate(new Date());
  const from = params.from ?? today;
  const to = params.to ?? addDaysToIsoDate(today, DEFAULT_WINDOW_DAYS);
  const siteId = params.site_id === '' ? undefined : params.site_id;
  const status = isVisitStatus(params.status) ? params.status : undefined;

  const client = serverApiClient();
  const actor = await currentActor();
  // The generation job is authorised as site_plans/create — the same row that
  // permits changing a plan, because generating a site's visits is the
  // schedule half of applying one.
  const mayGenerate = hasRole(actor, ['owner_admin', 'office_staff']);

  let visits: VisitSummary[];
  let sites: SiteSummary[];

  try {
    const [visitPage, sitePage] = await Promise.all([
      listVisits(client, { from, to, site_id: siteId, status, limit: 200 }),
      listSites(client, { limit: 200 }).catch(() => ({
        items: [] as SiteSummary[],
        meta: { request_id: '' },
      })),
    ]);
    visits = visitPage.items;
    sites = sitePage.items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  // Day first, then time within the day: the board is read as a calendar, and
  // the API orders by date but says nothing about the order inside one.
  const ordered = [...visits].sort((left, right) => {
    const byDate = left.scheduled_date.localeCompare(right.scheduled_date);
    return byDate !== 0
      ? byDate
      : left.scheduled_start_time.localeCompare(right.scheduled_start_time);
  });

  // Named one by one, because the phone rendering shows a subset of them
  // under the row's link and must say the same thing the table says.
  const dayColumn: Column<VisitSummary> = {
    header: 'יום',
    cell: (visit) => formatDateLong(visit.scheduled_date),
  };
  const timeColumn: Column<VisitSummary> = {
    header: 'שעה',
    cell: (visit) => formatTime(visit.scheduled_start_time),
    numeric: true,
  };
  const siteColumn: Column<VisitSummary> = {
    header: 'סניף',
    cell: (visit) => <RowLink href={`/scheduling/${visit.id}`} label={visit.site_name} />,
  };
  const addressColumn: Column<VisitSummary> = {
    header: 'כתובת',
    cell: (visit) => visit.site_address,
  };
  const durationColumn: Column<VisitSummary> = {
    header: 'משך',
    cell: (visit) => formatMinutes(visit.planned_duration_minutes),
  };
  const statusColumn: Column<VisitSummary> = {
    header: 'סטטוס',
    cell: (visit) => (
      <StatusBadge status={visit.status} label={VISIT_STATUS_LABELS[visit.status]} />
    ),
  };
  const columns: readonly Column<VisitSummary>[] = [
    dayColumn,
    timeColumn,
    siteColumn,
    addressColumn,
    durationColumn,
    statusColumn,
  ];

  const here = schedulingHref({ from, to, siteId, status });

  const tabs: FilterOption[] = [
    {
      href: schedulingHref({ from, to, siteId }),
      label: 'הכול',
      active: status === undefined,
    },
    ...VISIT_STATUSES.map((value) => ({
      href: schedulingHref({ from, to, siteId, status: value }),
      label: VISIT_STATUS_LABELS[value],
      active: status === value,
    })),
  ];

  return (
    <>
      <PageHeader
        title="לוח ביקורים"
        description={`${formatDateLong(from)} עד ${formatDateLong(to)}`}
        {...(mayGenerate && !generating
          ? { actions: <LinkButton href={`${here}&generate=1`} label="יצירת ביקורים" /> }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess
        message={
          params.done === '1'
            ? `יצירת הביקורים הסתיימה. נוצרו ${params.created ?? '0'} ביקורים ב-${params.sites ?? '0'} סניפים.`
            : undefined
        }
      />

      {/* Opened from the button at the top (owner instruction, part F). */}
      {mayGenerate && generating && (
        <Section title="יצירת ביקורים קדימה">
          <FormCard
            title="מילוי החלון המתגלגל"
            description="הביקורים נוצרים חצי שנה קדימה מהתבניות של כל מסלול בתוקף. אפשר להריץ שוב בכל עת: הרצה חוזרת אינה יוצרת כפילות ומדווחת אפס."
            action={generate}
          >
            <input type="hidden" name="back" value={here} />
            <SelectField
              name="site_id"
              label="סניף"
              defaultValue={siteId ?? ''}
              options={[
                { value: '', label: 'כל הסניפים' },
                ...sites.map((site) => ({
                  value: site.id,
                  label: `${site.customer_name} · ${site.name}`,
                })),
              ]}
            />
            <SubmitButton label="יצירת ביקורים" />
          </FormCard>
          <CancelLink href={here} />
        </Section>
      )}

      <form className="mb-4 flex flex-wrap items-end gap-3">
        <TextField name="from" label="מתאריך" type="date" defaultValue={from} />
        <TextField name="to" label="עד תאריך" type="date" defaultValue={to} />
        <div className="min-w-64">
          <SelectField
            name="site_id"
            label="סניף"
            defaultValue={siteId ?? ''}
            options={[
              { value: '', label: 'כל הסניפים' },
              ...sites.map((site) => ({
                value: site.id,
                label: `${site.customer_name} · ${site.name}`,
              })),
            ]}
          />
        </div>
        {status !== undefined && <input type="hidden" name="status" value={status} />}
        <SubmitButton label="הצגה" />
      </form>

      <FilterTabs options={tabs} />

      <ResponsiveList
        stacked={
          <StackedList
            rows={ordered}
            rowKey={(visit) => visit.id}
            title={siteColumn.cell}
            lines={[dayColumn, timeColumn, addressColumn, durationColumn]}
            badge={statusColumn.cell}
            empty="אין ביקורים בטווח התאריכים הזה."
          />
        }
        table={
          <DataTable
            columns={columns}
            rows={ordered}
            rowKey={(visit) => visit.id}
            empty="אין ביקורים בטווח התאריכים הזה."
          />
        }
      />

      {siteId !== undefined && (
        <Section title="המסלול של הסניף">
          <Card>
            <p className="text-sm">
              <RowLink href={`/plans/${siteId}`} label="צפייה במסלול, שינוי מסלול והקפאה" />
            </p>
          </Card>
        </Section>
      )}
    </>
  );
}
