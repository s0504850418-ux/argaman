import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createSos,
  getSosArrivalCommitment,
  listEmployees,
  listSites,
  listSos,
} from '@argaman/api-client';
import type {
  EmployeeSummary,
  SiteSummary,
  SosArrivalCommitment,
  SosSummary,
} from '@argaman/api-client';
import { businessSiteTitle } from '@argaman/client-core';
import { SOS_STATUSES, SOS_TEST_CALL_LABEL, hebrewCount, isSosClosed } from '@argaman/shared-types';
import type { SosStatus } from '@argaman/shared-types';

import {
  Badge,
  CancelLink,
  CheckboxField,
  DataTable,
  ErrorPanel,
  FilterTabs,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  StatusBadge,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { FilterPanel } from '@/components/entity-ui';
import { SosCommitmentNotice } from '@/components/sos-commitment-notice';
import { SosFeeNotice } from '@/components/sos-fee-notice';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import {
  booleanField,
  optionalTextField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { SOS_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The emergency board.
 *
 * One thing matters more than any other on this screen and it is the clock: an
 * SOS carries a three-hour arrival commitment, and a call whose target has
 * passed is the reason somebody is reading this. So lateness is words on the
 * row rather than a figure to work out, the calls that need a hand are sorted
 * to the top, and the one quick pair is "פתוחות / הכול".
 *
 * No price appears anywhere. `compensation_due` (which keeps its name) is the
 * flag the system raises when arrival was late. It only tells management: a
 * late arrival earns the customer no compensation (DECISIONS.md section 38).
 */

const PAGE_SIZE = 100;

/**
 * The one status choice of the filter panel: the six machine statuses plus
 * the two standing queues, composed from the query flags the server already
 * takes (`unassigned`, `awaiting_billing_decision`) — no server change.
 */
type StatusChoice = SosStatus | 'unassigned' | 'decision';

function isStatusChoice(value: string | undefined): value is StatusChoice {
  return (
    value === 'unassigned' ||
    value === 'decision' ||
    (value !== undefined && (SOS_STATUSES as readonly string[]).includes(value))
  );
}

function sosHref(params: { choice?: StatusChoice | undefined; openOnly?: boolean }): string {
  const query = new URLSearchParams();
  if (params.choice !== undefined) query.set('status', params.choice);
  // `open_only` is sent only when it is true: the server coerces the value and
  // any non-empty string, `false` included, coerces to true.
  if (params.openOnly === true) query.set('open', '1');
  const text = query.toString();
  return text === '' ? '/sos' : `/sos?${text}`;
}

async function open(formData: FormData) {
  'use server';

  const failure = await runAction(async () => {
    await createSos(serverApiClient(), {
      site_id: textField(formData, 'site_id'),
      description: textField(formData, 'description'),
      sos_trigger_reason_id: optionalTextField(formData, 'sos_trigger_reason_id'),
      // Left empty, the server routes the call to the site's regular
      // technician, derived from who has been there before.
      assigned_employee_id: optionalTextField(formData, 'assigned_employee_id'),
      // A drill (release gates item 25): the whole path runs, and every
      // notification of the call goes to the sink instead of to a person.
      ...(booleanField(formData, 'test_mode') ? { test_mode: true } : {}),
    });
  });

  revalidatePath('/sos');

  // A refusal reopens the form, so the reason is read beside it.
  if (failure !== null) {
    redirect(withError(`/sos?new=1&site_id=${textField(formData, 'site_id')}`, failure));
  }
  redirect(withDone('/sos'));
}

/** "חלף היעד ב־3 שעות" — how far past the target the clock is. */
function lateBy(target: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - new Date(target).getTime()) / 60_000));
  if (minutes < 60) return `חלף היעד ב־${hebrewCount(minutes, 'דקה אחת', 'דקות')}`;
  return `חלף היעד ב־${hebrewCount(Math.floor(minutes / 60), 'שעה אחת', 'שעות')}`;
}

export default async function SosPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    open?: string;
    unassigned?: string;
    decision?: string;
    customer_id?: string;
    site_id?: string;
    error?: string;
    done?: string;
    new?: string;
    /** What was typed on the ticket form that chose "היום — קריאת חירום" (round 2a item 2). */
    description?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  // The panel's one status choice, and the older flag links still honoured:
  // `?unassigned=1` and `?decision=1` read as the matching choice.
  const choice: StatusChoice | undefined = isStatusChoice(params.status)
    ? params.status
    : params.unassigned === '1'
      ? 'unassigned'
      : params.decision === '1'
        ? 'decision'
        : undefined;
  const status =
    choice !== undefined && (SOS_STATUSES as readonly string[]).includes(choice)
      ? (choice as SosStatus)
      : undefined;
  const unassignedOnly = choice === 'unassigned';
  // Closed with an arrival and no departure: management decides (DECISIONS.md §39).
  const awaitingDecision = choice === 'decision';
  const openOnly = params.open === '1';
  // Finding 15: the business is chosen first; a single-branch business IS
  // its branch, and only a multi-branch one is asked for the branch.
  const pickedCustomer =
    params.customer_id === undefined || params.customer_id === '' ? null : params.customer_id;
  const chosenSite =
    adding && params.site_id !== undefined && params.site_id !== '' ? params.site_id : null;
  const client = serverApiClient();
  const actor = await currentActor();
  // sos_requests/create_on_behalf: management and the office. A technician
  // takes a call, and does not open one on a customer's behalf.
  const mayOpen = hasRole(actor, ['owner_admin', 'office_staff']);

  let calls: SosSummary[];
  let sites: SiteSummary[] = [];
  let technicians: EmployeeSummary[] = [];
  let preview: SosArrivalCommitment | null = null;

  try {
    const [page, sitePage, technicianList, commitment] = await Promise.all([
      listSos(client, {
        status,
        open_only: openOnly ? true : undefined,
        unassigned: unassignedOnly ? true : undefined,
        awaiting_billing_decision: awaitingDecision ? true : undefined,
        limit: PAGE_SIZE,
      }),
      // The join for "העסק · הסניף" on every row, and the new-call form's list.
      listSites(client, { limit: 200 }).catch(() => null),
      mayOpen
        ? listEmployees(client, { role: 'technician' }).catch(() => null)
        : Promise.resolve(null),
      // What the customer is promised, computed now for the chosen site —
      // shown before the call is sent (DECISIONS.md §38).
      mayOpen && chosenSite !== null
        ? getSosArrivalCommitment(client, chosenSite).catch(() => null)
        : Promise.resolve(null),
    ]);
    calls = page.items;
    sites = sitePage?.items ?? [];
    technicians = technicianList ?? [];
    preview = commitment;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const pickedCustomerSites =
    pickedCustomer === null ? [] : sites.filter((site) => site.customer_id === pickedCustomer);
  const effectiveSite =
    chosenSite ??
    (adding && pickedCustomerSites.length === 1 ? (pickedCustomerSites[0]?.id ?? null) : null);
  if (preview === null && mayOpen && effectiveSite !== null && effectiveSite !== chosenSite) {
    preview = await getSosArrivalCommitment(client, effectiveSite).catch(() => null);
  }
  const customerChoices = [
    ...new Map(sites.map((site) => [site.customer_id, site.customer_name])),
  ].map(([id, name]) => ({ id, name }));

  const siteById = new Map(sites.map((site) => [site.id, site]));
  const now = Date.now();
  const isLate = (call: SosSummary): boolean =>
    !isSosClosed(call.status) && new Date(call.arrival_target_at).getTime() < now;
  const needsAction = (call: SosSummary): boolean =>
    !isSosClosed(call.status) &&
    ((call.manual_handling_required_at ?? null) !== null ||
      isLate(call) ||
      call.assigned_employee_id === null);

  // The calls that need a hand first, then the rest of the open ones by how
  // soon their target falls, then the closed ones as the API sent them.
  const ordered = calls
    .map((call, index) => ({ call, index }))
    .sort((left, right) => {
      const rank = (entry: { call: SosSummary }) =>
        needsAction(entry.call) ? 0 : isSosClosed(entry.call.status) ? 2 : 1;
      const byRank = rank(left) - rank(right);
      if (byRank !== 0) return byRank;
      if (rank(left) < 2) {
        return (
          new Date(left.call.arrival_target_at).getTime() -
          new Date(right.call.arrival_target_at).getTime()
        );
      }
      return left.index - right.index;
    })
    .map((entry) => entry.call);

  const columns: readonly Column<SosSummary>[] = [
    {
      header: 'קריאה',
      cell: (call) => {
        const site = siteById.get(call.site_id);
        return (
          <>
            <RowLink
              href={`/sos/${call.id}`}
              label={
                site === undefined
                  ? call.site_name
                  : businessSiteTitle(site.customer_name, call.site_name)
              }
            />
            {call.test_mode === true && (
              <>
                {' '}
                <Badge label={SOS_TEST_CALL_LABEL} tone="warning" />
              </>
            )}
          </>
        );
      },
    },
    {
      header: 'סטטוס',
      cell: (call) => (
        <>
          <StatusBadge status={call.status} label={SOS_STATUS_LABELS[call.status]} />
          {!isSosClosed(call.status) && (call.manual_handling_required_at ?? null) !== null && (
            <>
              {' '}
              <Badge label="דורשת טיפול ידני" tone="danger" />
            </>
          )}
        </>
      ),
    },
    {
      header: 'יעד הגעה',
      cell: (call) =>
        isSosClosed(call.status) ? (
          '—'
        ) : isLate(call) ? (
          <Badge label={lateBy(call.arrival_target_at, now)} tone="warning" />
        ) : (
          `צפוי להגיע ב־${formatInstant(call.arrival_target_at).slice(11)}`
        ),
    },
    {
      header: 'טכנאי',
      cell: (call) =>
        call.assigned_employee_id === null ? 'לא שויכה' : (call.assigned_employee_name ?? 'שויכה'),
    },
  ];

  const tabs: FilterOption[] = [
    {
      href: sosHref({ openOnly: true }),
      label: 'פתוחות',
      active: openOnly && choice === undefined,
    },
    { href: sosHref({}), label: 'הכול', active: !openOnly && choice === undefined },
  ];

  return (
    <>
      <PageHeader
        title="קריאות חירום"
        description="יעד ההגעה הוא שלוש שעות מתחילת ההתחייבות: מרגע הפתיחה בשעות השירות של הסניף, ומחוץ להן — מפתיחת חלון השירות הבא. קריאה שחלף יעד ההגעה שלה מסומנת באדום. קריאה מסניף שעדיין לא היה בו ביקור נפתחת בלי טכנאי — פתחו אותה ושייכו מי יוצא."
        {...(mayOpen && !adding
          ? {
              actions: <LinkButton href="/sos?new=1" label="פתיחת קריאת חירום" tone="danger" />,
            }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'קריאת החירום נפתחה ונשלחה לצוות.' : undefined} />

      {/* Opened from the button at the top (owner instruction, part F). */}
      {mayOpen && adding && (
        <Section title="פתיחת קריאת חירום">
          {effectiveSite === null ? (
            <form className="flex flex-wrap items-end gap-3" method="get" action="/sos">
              <input type="hidden" name="new" value="1" />
              {params.description !== undefined && (
                <input type="hidden" name="description" value={params.description} />
              )}
              {pickedCustomer !== null && pickedCustomerSites.length > 1 ? (
                <>
                  <input type="hidden" name="customer_id" value={pickedCustomer} />
                  <div className="min-w-72">
                    <SelectField
                      name="site_id"
                      label="סניף"
                      required
                      options={[
                        { value: '', label: 'בחרו סניף' },
                        ...pickedCustomerSites.map((site) => ({
                          value: site.id,
                          label: site.name,
                        })),
                      ]}
                    />
                  </div>
                </>
              ) : (
                <div className="min-w-72">
                  <SelectField
                    name="customer_id"
                    label="לקוח (עסק)"
                    required
                    options={[
                      { value: '', label: 'בחרו לקוח' },
                      ...customerChoices.map((entry) => ({
                        value: entry.id,
                        label: entry.name,
                      })),
                    ]}
                  />
                </div>
              )}
              <SubmitButton label="המשך — הצגת יעד ההגעה" />
            </form>
          ) : (
            <FormCard
              title={`קריאה חדשה · ${
                sites.find((site) => site.id === effectiveSite)?.name ?? 'הסניף שנבחר'
              }`}
              description="השאירו את הטכנאי ריק כדי לנתב את הקריאה לטכנאי הקבוע של הסניף. בסניף שטרם היה בו ביקור אין טכנאי קבוע להסיק ממנו — הקריאה תיפתח כרגיל, השעון יתחיל לרוץ, והיא תמתין לשיוך ידני ברשימה 'ממתינות לשיוך'."
              action={open}
            >
              {preview !== null && <SosCommitmentNotice preview={preview} />}
              {actor !== null && <SosFeeNotice siteId={effectiveSite} actor={actor} />}
              <HiddenField name="site_id" value={effectiveSite} />
              {(preview?.reasons ?? []).length > 0 && (
                <SelectField
                  name="sos_trigger_reason_id"
                  label="סיבת הקריאה (לא חובה)"
                  options={[
                    { value: '', label: 'לא צוינה' },
                    ...(preview?.reasons ?? []).map((reason) => ({
                      value: reason.id,
                      label: reason.name,
                    })),
                  ]}
                />
              )}
              <TextAreaField
                name="description"
                label="תיאור התקלה"
                required
                rows={3}
                {...(params.description === undefined ? {} : { defaultValue: params.description })}
              />
              <SelectField
                name="assigned_employee_id"
                label="טכנאי"
                options={[
                  { value: '', label: 'הטכנאי הקבוע של הסניף' },
                  ...technicians.map((technician) => ({
                    value: technician.id,
                    label: technician.full_name,
                  })),
                ]}
              />
              <CheckboxField
                name="test_mode"
                value="1"
                label="קריאת בדיקה — כל ההתראות נרשמות ביעד הבדיקה ואינן נשלחות לאף אדם"
              />
              <SubmitButton label="פתיחת קריאת חירום" tone="danger" />
            </FormCard>
          )}
          <div className="mt-2 flex gap-3">
            {effectiveSite !== null && <RowLink href="/sos?new=1" label="החלפת לקוח או סניף" />}
            <CancelLink href="/sos" />
          </div>
        </Section>
      )}

      <FilterTabs options={tabs} />

      <div className="mb-4">
        <FilterPanel
          action="/sos"
          activeCount={choice !== undefined ? 1 : 0}
          clearHref={sosHref({ openOnly })}
          {...(openOnly ? { hidden: { open: '1' } } : {})}
        >
          <div className="max-w-md">
            <SelectField
              name="status"
              label="סטטוס"
              defaultValue={choice ?? ''}
              options={[
                { value: '', label: 'הכול' },
                { value: 'open', label: SOS_STATUS_LABELS.open },
                { value: 'unassigned', label: 'ממתינה לשיוך' },
                { value: 'decision', label: 'ממתינה להחלטת הנהלה' },
                { value: 'claimed', label: SOS_STATUS_LABELS.claimed },
                { value: 'en_route', label: SOS_STATUS_LABELS.en_route },
                { value: 'escalated', label: SOS_STATUS_LABELS.escalated },
                { value: 'resolved', label: SOS_STATUS_LABELS.resolved },
                {
                  value: 'closed_without_service',
                  label: SOS_STATUS_LABELS.closed_without_service,
                },
              ]}
            />
          </div>
        </FilterPanel>
      </div>

      <DataTable
        columns={columns}
        rows={ordered}
        rowKey={(call) => call.id}
        empty="אין קריאות חירום שעונות על הסינון הזה."
      />
    </>
  );
}
