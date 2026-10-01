import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { generateVisits, listEmployees, listSites, listSos, listVisits } from '@argaman/api-client';
import type { EmployeeSummary, SiteSummary, SosSummary, VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import { groupRowsBySite } from '@argaman/client-core';
import { SOS_STATUS_LABELS, VISIT_STATUSES, hebrewCount, labelFor } from '@argaman/shared-types';
import type { VisitStatus } from '@argaman/shared-types';

import {
  CancelLink,
  Card,
  DateField,
  EmptyState,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  StatusBadge,
  SubmitButton,
} from '@/components/ui';
import { CustomerSiteFormField } from '@/components/customer-site-field';
import { FilterPanel, GroupHeading } from '@/components/entity-ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDateLong, formatInstant, formatMinutes, formatTime } from '@/lib/format';
import { customerSiteField, optionalTextField, runAction, withDone, withError } from '@/lib/forms';
import { VISIT_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The visit board, read as a calendar: a heading per day, and inside each day
 * the businesses and their sites (principle 9) with the visits under them.
 * Cancelled visits stay off the board unless asked for by the status filter.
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

/** The preset windows of the date filter. `default` is the rolling two weeks. */
type RangeChoice = 'default' | 'today' | 'week' | 'next_week' | 'custom';

function isRangeChoice(value: string | undefined): value is RangeChoice {
  return (
    value === 'default' ||
    value === 'today' ||
    value === 'week' ||
    value === 'next_week' ||
    value === 'custom'
  );
}

/** The weekday of a business date, Sunday 0, read in UTC on purpose. */
function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

async function generate(formData: FormData) {
  'use server';

  const resolved = customerSiteField(formData);
  const siteId = resolved === '' ? null : resolved;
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
    range?: string;
    site_id?: string;
    customer?: string;
    area?: string;
    tech?: string;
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
  const range = isRangeChoice(params.range) ? params.range : undefined;

  // The window the presets stand for. A plain `?from=…&to=…` deep link (the
  // dashboard's "today", a bookmarked window) keeps working with no `range`.
  let from: string;
  let to: string;
  if (range === 'today') {
    from = today;
    to = today;
  } else if (range === 'week') {
    from = today;
    to = addDaysToIsoDate(today, 6 - weekdayOf(today));
  } else if (range === 'next_week') {
    const nextSunday = addDaysToIsoDate(today, 7 - weekdayOf(today));
    from = nextSunday;
    to = addDaysToIsoDate(nextSunday, 6);
  } else if (range === 'default') {
    from = today;
    to = addDaysToIsoDate(today, DEFAULT_WINDOW_DAYS);
  } else {
    from = params.from ?? today;
    to = params.to ?? addDaysToIsoDate(today, DEFAULT_WINDOW_DAYS);
  }

  const siteId = params.site_id === '' ? undefined : params.site_id;
  const customer = params.customer === '' ? undefined : params.customer;
  const area = params.area === '' ? undefined : params.area;
  const tech = params.tech === '' ? undefined : params.tech;
  const status = isVisitStatus(params.status) ? params.status : undefined;

  const client = serverApiClient();
  const actor = await currentActor();
  // The generation job is authorised as site_plans/create — the same row that
  // permits changing a plan, because generating a site's visits is the
  // schedule half of applying one.
  const mayGenerate = hasRole(actor, ['owner_admin', 'office_staff']);

  let visits: VisitSummary[];
  let sites: SiteSummary[];
  let employees: EmployeeSummary[];
  let openCalls: SosSummary[];

  try {
    const [visitPage, sitePage, employeeList, sosPage] = await Promise.all([
      // The technician filter is the server's own (round 2d item 1.2): only
      // visits the chosen employee actually holds a live assignment on.
      listVisits(client, { from, to, site_id: siteId, status, technician_id: tech, limit: 200 }),
      listSites(client, { limit: 200 }).catch(() => ({
        items: [] as SiteSummary[],
        meta: { request_id: '' },
      })),
      listEmployees(client).catch(() => [] as EmployeeSummary[]),
      // Open emergencies ride the board too (finding 7, 2026-10-01):
      // display and navigation only — a call is not a visit and is counted
      // nowhere as one. A refusal hides the strip.
      listSos(client, { open_only: true })
        .then((page) => page.items)
        .catch(() => [] as SosSummary[]),
    ]);
    visits = visitPage.items;
    sites = sitePage.items;
    openCalls = sosPage;
    employees = employeeList;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const siteById = new Map(sites.map((site) => [site.id, site]));

  // The closed choice lists of the filter panel, from the one sites read.
  const customers = [...new Map(sites.map((site) => [site.customer_id, site.customer_name]))];
  const panelCustomer =
    customer ?? (siteId === undefined ? undefined : siteById.get(siteId)?.customer_id);
  const panelCustomerSites =
    panelCustomer === undefined ? [] : sites.filter((site) => site.customer_id === panelCustomer);
  const areas = [
    ...new Set(sites.map((site) => site.service_area).filter((value): value is string => !!value)),
  ];
  // Every field employee, not the sites' regular technicians: the filter asks
  // "whose board is this", and since round 2d it is answered by the server
  // over the actual assignments.
  const technicians = employees
    .filter((employee) => employee.role === 'technician' || employee.role === 'senior_technician')
    .map((employee) => [employee.id, employee.full_name] as const);

  // Day first, then time within the day, and the joined customer/area filters
  // this side of the API. Cancelled visits leave the default board (principle
  // 8: the board is the work still standing); the status filter brings them
  // back. The technician filter runs on the server (round 2d item 1.2).
  const shown = visits
    .filter((visit) => {
      if (status === undefined && visit.status === 'cancelled') return false;
      const site = siteById.get(visit.site_id);
      if (customer !== undefined && site?.customer_id !== customer) return false;
      if (area !== undefined && site?.service_area !== area) return false;
      return true;
    })
    .sort((left, right) => {
      const byDate = left.scheduled_date.localeCompare(right.scheduled_date);
      return byDate !== 0
        ? byDate
        : left.scheduled_start_time.localeCompare(right.scheduled_start_time);
    });

  // One entry per day, in order — the board's headings.
  const days: { date: string; visits: VisitSummary[] }[] = [];
  for (const visit of shown) {
    const last = days[days.length - 1];
    if (last?.date === visit.scheduled_date) last.visits.push(visit);
    else days.push({ date: visit.scheduled_date, visits: [visit] });
  }

  const activeCount =
    (status !== undefined ? 1 : 0) +
    (customer !== undefined ? 1 : 0) +
    (siteId !== undefined ? 1 : 0) +
    (area !== undefined ? 1 : 0) +
    (tech !== undefined ? 1 : 0) +
    (range !== undefined && range !== 'default'
      ? 1
      : range === undefined && (params.from !== undefined || params.to !== undefined)
        ? 1
        : 0);

  const hereQuery = new URLSearchParams();
  if (range !== undefined) hereQuery.set('range', range);
  else if (params.from !== undefined || params.to !== undefined) {
    hereQuery.set('from', from);
    hereQuery.set('to', to);
  }
  if (siteId !== undefined) hereQuery.set('site_id', siteId);
  if (customer !== undefined) hereQuery.set('customer', customer);
  if (area !== undefined) hereQuery.set('area', area);
  if (tech !== undefined) hereQuery.set('tech', tech);
  if (status !== undefined) hereQuery.set('status', status);
  const here = hereQuery.toString() === '' ? '/scheduling' : `/scheduling?${hereQuery.toString()}`;

  return (
    <>
      <PageHeader
        title="לוח ביקורים"
        description={`${formatDateLong(from)} עד ${formatDateLong(to)}`}
      />

      <FormError code={params.error} />
      <FormSuccess
        message={
          params.done === '1'
            ? `יצירת הביקורים הסתיימה. נוצרו ${params.created ?? '0'} ביקורים ב-${params.sites ?? '0'} סניפים.`
            : undefined
        }
      />

      {/* Reached from the site's plan page (`/scheduling?generate=1`,
          principle 10). The board itself no longer offers a trigger. */}
      {mayGenerate && generating && (
        <Section title="יצירת ביקורים קדימה">
          <FormCard
            title="מילוי החלון המתגלגל"
            description="הביקורים נוצרים חצי שנה קדימה מהתבניות של כל מסלול בתוקף. אפשר להריץ שוב בכל עת: הרצה חוזרת אינה יוצרת כפילות ומדווחת אפס."
            action={generate}
          >
            <input type="hidden" name="back" value={here} />
            <CustomerSiteFormField
              sites={sites}
              defaultSiteId={siteId ?? null}
              customerEmptyLabel="כל הלקוחות — כל המסלולים"
            />
            <SubmitButton label="יצירת ביקורים" />
          </FormCard>
          <CancelLink href={here} />
        </Section>
      )}

      <div className="mb-4">
        <FilterPanel action="/scheduling" activeCount={activeCount} clearHref="/scheduling">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <SelectField
              name="area"
              label="אזור שירות"
              defaultValue={area ?? ''}
              options={[
                { value: '', label: 'כל האזורים' },
                ...areas.map((value) => ({ value, label: value })),
              ]}
            />
            <SelectField
              name="customer"
              label="לקוח (עסק)"
              defaultValue={panelCustomer ?? ''}
              options={[
                { value: '', label: 'כל הלקוחות' },
                ...customers.map(([id, name]) => ({ value: id, label: name })),
              ]}
            />
            {panelCustomerSites.length > 1 ? (
              <SelectField
                name="site_id"
                label="סניף"
                defaultValue={siteId ?? ''}
                options={[
                  { value: '', label: 'כל הסניפים' },
                  ...panelCustomerSites.map((site) => ({ value: site.id, label: site.name })),
                ]}
              />
            ) : null}
            <SelectField
              name="status"
              label="סטטוס"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: 'הכול מלבד ביקורים שבוטלו' },
                ...VISIT_STATUSES.map((value) => ({
                  value,
                  label: VISIT_STATUS_LABELS[value],
                })),
              ]}
            />
            <SelectField
              name="tech"
              label="טכנאי"
              defaultValue={tech ?? ''}
              options={[
                { value: '', label: 'כל הטכנאים' },
                ...technicians.map(([id, name]) => ({ value: id, label: name })),
              ]}
            />
            <div className="group space-y-3">
              <SelectField
                name="range"
                label="טווח תאריכים"
                defaultValue={
                  range ??
                  (params.from !== undefined || params.to !== undefined ? 'custom' : 'default')
                }
                options={[
                  { value: 'default', label: 'השבועיים הקרובים' },
                  { value: 'today', label: 'היום' },
                  { value: 'week', label: 'השבוע' },
                  { value: 'next_week', label: 'השבוע הבא' },
                  { value: 'custom', label: 'טווח מותאם' },
                ]}
              />
              <div className="hidden grid-cols-2 gap-3 group-has-[option[value=custom]:checked]:grid">
                <DateField name="from" label="מתאריך" defaultValue={from} />
                <DateField name="to" label="עד תאריך" defaultValue={to} />
              </div>
            </div>
          </div>
        </FilterPanel>
      </div>

      {openCalls.length > 0 && (
        <section className="mb-4">
          <h2 className="mb-2 rounded-md bg-err-bg px-3 py-2 font-heading text-base font-bold text-err-text">
            קריאות חירום פתוחות
          </h2>
          <div className="space-y-2">
            {openCalls.map((call) => (
              <RowLink
                key={call.id}
                href={`/sos/${call.id}`}
                label={`קריאת חירום · ${call.site_name} · ${labelFor(SOS_STATUS_LABELS, call.status)} · יעד הגעה ${formatInstant(call.arrival_target_at)}`}
              />
            ))}
          </div>
        </section>
      )}

      {days.length === 0 ? (
        <EmptyState label="אין ביקורים בטווח התאריכים הזה." />
      ) : (
        <div className="space-y-2">
          {days.map((day) => (
            <section key={day.date}>
              {/* A distinct band per day (finding 16, fix run 2026-10-01):
                  today says so, and the count says how much of it there is. */}
              <h2 className="mt-6 mb-2 rounded-md bg-sky px-3 py-2 font-heading text-base font-bold text-blue-deep">
                {day.date === today
                  ? `היום · ${formatDateLong(day.date)}`
                  : formatDateLong(day.date)}
                <span className="font-body text-detail font-normal text-muted">
                  {` · ${hebrewCount(day.visits.length, 'ביקור אחד', 'ביקורים')}`}
                </span>
              </h2>
              {groupRowsBySite(day.visits, (visit) => {
                const site = siteById.get(visit.site_id);
                return {
                  customerId: site?.customer_id ?? visit.site_id,
                  customerName: site?.customer_name ?? '',
                  siteId: visit.site_id,
                  siteName: visit.site_name,
                };
              }).map((business) => (
                <div key={business.key}>
                  <GroupHeading title={business.title} level="business" />
                  {business.items !== undefined && <VisitRows visits={business.items} />}
                  {(business.sections ?? []).map((section) => (
                    <div key={section.key}>
                      <GroupHeading title={section.title} level="site" />
                      <VisitRows visits={section.items} />
                    </div>
                  ))}
                </div>
              ))}
            </section>
          ))}
        </div>
      )}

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

/**
 * The visits of one site inside one day: the hour (the link into the visit),
 * the planned length, and the status tag — what identifies and selects,
 * nothing else (principle 8). The date is the day's heading, never repeated.
 */
function VisitRows({ visits }: { visits: readonly VisitSummary[] }) {
  return (
    <ul className="mt-1 mb-2 space-y-1">
      {visits.map((visit) => (
        <li
          key={visit.id}
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md border border-line bg-white px-3.5 py-2"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-3">
            <RowLink
              href={`/scheduling/${visit.id}`}
              label={formatTime(visit.scheduled_start_time)}
            />
            <span className="text-xs text-muted">
              {formatMinutes(visit.planned_duration_minutes)}
            </span>
          </span>
          <StatusBadge status={visit.status} label={VISIT_STATUS_LABELS[visit.status]} />
        </li>
      ))}
    </ul>
  );
}
