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
import { SOS_STATUSES, SOS_TEST_CALL_LABEL, isSosClosed } from '@argaman/shared-types';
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
 * passed is the reason somebody is reading this. So lateness is a badge on the
 * row rather than a figure to work out, and the board opens on the calls that
 * are still open.
 *
 * No price appears anywhere. `compensation_due` (which keeps its name) is the
 * flag the system raises when arrival was late. It only tells management: a
 * late arrival earns the customer no compensation (DECISIONS.md section 38).
 */

const PAGE_SIZE = 100;

function isSosStatus(value: string | undefined): value is SosStatus {
  return value !== undefined && (SOS_STATUSES as readonly string[]).includes(value);
}

function sosHref(params: {
  status?: SosStatus | undefined;
  openOnly?: boolean;
  unassigned?: boolean;
  awaitingDecision?: boolean;
}): string {
  const query = new URLSearchParams();
  if (params.status !== undefined) query.set('status', params.status);
  if (params.unassigned === true) query.set('unassigned', '1');
  if (params.awaitingDecision === true) query.set('decision', '1');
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

export default async function SosPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    open?: string;
    unassigned?: string;
    decision?: string;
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
  const status = isSosStatus(params.status) ? params.status : undefined;
  const openOnly = params.open === '1';
  const unassignedOnly = params.unassigned === '1';
  // Closed with an arrival and no departure: management decides (DECISIONS.md §39).
  const awaitingDecision = params.decision === '1';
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
      mayOpen ? listSites(client, { limit: 200 }).catch(() => null) : Promise.resolve(null),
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

  const now = Date.now();
  const isLate = (call: SosSummary): boolean =>
    !isSosClosed(call.status) && new Date(call.arrival_target_at).getTime() < now;

  const columns: readonly Column<SosSummary>[] = [
    {
      header: 'סניף',
      cell: (call) => (
        <>
          <RowLink href={`/sos/${call.id}`} label={call.site_name} />
          {call.test_mode === true && (
            <>
              {' '}
              <Badge label={SOS_TEST_CALL_LABEL} tone="warning" />
            </>
          )}
        </>
      ),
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
    { header: 'נפתחה', cell: (call) => formatInstant(call.requested_at) },
    {
      header: 'יעד הגעה',
      cell: (call) => (
        <>
          {formatInstant(call.arrival_target_at)}
          {isLate(call) && (
            <>
              {' '}
              <Badge label="חלף היעד" tone="danger" />
            </>
          )}
        </>
      ),
    },
    {
      header: 'שויכה ל',
      cell: (call) =>
        call.assigned_employee_id === null ? <Badge label="ממתינה לשיוך" tone="danger" /> : 'שויכה',
    },
    { header: 'הגעה בפועל', cell: (call) => formatInstant(call.technician_arrived_at) },
    {
      header: 'הגעה באיחור',
      cell: (call) =>
        call.compensation_due ? <Badge label="כן — לידיעת ההנהלה" tone="warning" /> : '—',
    },
  ];

  const tabs: FilterOption[] = [
    {
      href: sosHref({}),
      label: 'הכול',
      active: status === undefined && !openOnly && !unassignedOnly && !awaitingDecision,
    },
    { href: sosHref({ openOnly: true }), label: 'פתוחות', active: openOnly },
    {
      // The urgent assignment queue: an emergency at a site with no visit
      // history is created unassigned rather than refused, and waits here.
      href: sosHref({ unassigned: true }),
      label: 'ממתינות לשיוך',
      active: unassignedOnly,
    },
    {
      // Closed without a departure signature: not billed until management
      // records the departure that is billed, or waives it.
      href: sosHref({ awaitingDecision: true }),
      label: 'ממתינות להחלטת הנהלה',
      active: awaitingDecision,
    },
    ...SOS_STATUSES.map((value) => ({
      href: sosHref({ status: value }),
      label: SOS_STATUS_LABELS[value],
      active: status === value,
    })),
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
          {chosenSite === null ? (
            <form className="flex flex-wrap items-end gap-3" method="get" action="/sos">
              <input type="hidden" name="new" value="1" />
              {params.description !== undefined && (
                <input type="hidden" name="description" value={params.description} />
              )}
              <div className="min-w-72">
                <SelectField
                  name="site_id"
                  label="סניף"
                  required
                  options={[
                    { value: '', label: 'בחרו סניף' },
                    ...sites.map((site) => ({
                      value: site.id,
                      label: `${site.customer_name} · ${site.name}`,
                    })),
                  ]}
                />
              </div>
              <SubmitButton label="המשך — הצגת יעד ההגעה" />
            </form>
          ) : (
            <FormCard
              title={`קריאה חדשה · ${
                sites.find((site) => site.id === chosenSite)?.name ?? 'הסניף שנבחר'
              }`}
              description="השאירו את הטכנאי ריק כדי לנתב את הקריאה לטכנאי הקבוע של הסניף. בסניף שטרם היה בו ביקור אין טכנאי קבוע להסיק ממנו — הקריאה תיפתח כרגיל, השעון יתחיל לרוץ, והיא תמתין לשיוך ידני ברשימה 'ממתינות לשיוך'."
              action={open}
            >
              {preview !== null && <SosCommitmentNotice preview={preview} />}
              {actor !== null && <SosFeeNotice siteId={chosenSite} actor={actor} />}
              <HiddenField name="site_id" value={chosenSite} />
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
            {chosenSite !== null && <RowLink href="/sos?new=1" label="החלפת סניף" />}
            <CancelLink href="/sos" />
          </div>
        </Section>
      )}

      <FilterTabs options={tabs} />

      <DataTable
        columns={columns}
        rows={calls}
        rowKey={(call) => call.id}
        empty="אין קריאות חירום שעונות על הסינון הזה."
      />
    </>
  );
}
