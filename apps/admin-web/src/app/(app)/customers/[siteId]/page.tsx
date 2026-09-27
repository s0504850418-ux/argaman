import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createInternalNote,
  getSite,
  getSitePlan,
  listCustomerUsers,
  listInternalNotes,
  listServiceAreas,
  updateSite,
} from '@argaman/api-client';
import type {
  CustomerUserSummary,
  InternalNote,
  RecurringPattern,
  SitePlan,
  SitePlanHistory,
} from '@argaman/api-client';
import { upcomingVersionLine, versionEndLabel, versionStatusLabel } from '@argaman/client-core';

import {
  Card,
  DataTable,
  ErrorPanel,
  Field,
  FieldGrid,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  Note,
  PageHeader,
  PhoneLink,
  RowLink,
  Section,
  ServiceAreaField,
  StatusBadge,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { ContractTermsSection } from '@/components/contract-terms-section';
import { QuotaSection } from '@/components/quota-section';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import {
  formatDate,
  formatInstant,
  formatMinutes,
  formatMoney,
  formatTime,
  orDash,
} from '@/lib/format';
import {
  optionalTextField,
  runAction,
  serviceAreaField,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { CUSTOMER_USER_ROLE_LABELS, STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One site: its plan, its schedule pattern, the staff notes about it, and the
 * customer people who may see it.
 *
 * Changing or freezing a plan is not here. Both carry rules — upgrade-only,
 * thirty days' notice, and a rewrite of the visits already generated — that
 * belong beside the schedule they move, so the scheduling screen owns them and
 * this one links to it.
 */

/** `day_of_week` is 0 for Sunday, as the generator counts it. */
const WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'] as const;

function siteHref(siteId: string): string {
  return `/customers/${siteId}`;
}

async function addNote(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');

  const failure = await runAction(async () => {
    await createInternalNote(serverApiClient(), siteId, { body: textField(formData, 'body') });
  });

  revalidatePath(siteHref(siteId));

  if (failure !== null) redirect(withError(siteHref(siteId), failure));
  redirect(withDone(siteHref(siteId)));
}

/**
 * The three fields the office may correct — name, address, service area —
 * which are the whole of `sites` (U)'s non-financial list. Status moves only
 * through the plan screen's freeze and the cancel action.
 */
async function edit(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');

  const failure = await runAction(async () => {
    await updateSite(serverApiClient(), siteId, {
      name: optionalTextField(formData, 'name'),
      address: optionalTextField(formData, 'address'),
      service_area: serviceAreaField(formData, 'service_area'),
    });
  });

  revalidatePath(siteHref(siteId));

  if (failure !== null) redirect(withError(siteHref(siteId), failure));
  redirect(`${siteHref(siteId)}?saved=1`);
}

export default async function SitePage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<{ error?: string; done?: string; saved?: string; created?: string }>;
}) {
  const { siteId } = await params;
  const { error, done, saved, created } = await searchParams;
  const client = serverApiClient();
  const actor = await currentActor();
  const mayEdit = hasRole(actor, ['owner_admin', 'office_staff']);

  try {
    /*
     * One round trip, four reads.
     *
     * Each secondary read is allowed to fail on its own: a senior technician
     * may read the site and may not read its notes, and a site with no plan
     * yet simply has none. Either one throwing inside the Promise.all would
     * take the whole screen down over a section that was never going to be
     * shown. The site itself is not softened — without it there is no screen,
     * and its refusal is the one the catch below reports.
     */
    const [site, plan, notes, users, areas] = await Promise.all([
      getSite(client, siteId),
      getSitePlan(client, siteId).catch(() => null),
      listInternalNotes(client, siteId).catch(() => null),
      listCustomerUsers(client, { site_id: siteId }).catch(() => null),
      mayEdit ? listServiceAreas(client).catch(() => []) : Promise.resolve([]),
    ]);

    return (
      <>
        <PageHeader
          title={site.name}
          description={`${site.customer_name} · ${site.address}`}
          backHref="/customers?view=sites"
          backLabel="חזרה לרשימת הסניפים"
          actions={
            <StatusBadge status={site.status} label={labelFor(STATUS_LABELS, site.status)} />
          }
        />

        <FormError code={error} />
        <FormSuccess
          message={
            done === '1'
              ? 'ההערה נשמרה.'
              : saved === '1'
                ? 'פרטי הסניף נשמרו.'
                : created === '1'
                  ? 'הלקוח והסניף נוצרו. אפשר לקבוע מסלול, להוסיף הערות ולהזמין משתמשי לקוח.'
                  : undefined
          }
        />

        <Card>
          <FieldGrid>
            <Field
              label="לקוח"
              value={
                <RowLink href={`/customers/c/${site.customer_id}`} label={site.customer_name} />
              }
            />
            <Field label="כתובת" value={site.address} />
            <Field label="אזור שירות" value={orDash(site.service_area)} />
            <Field
              label="כספים"
              value={<RowLink href={`/finance/sites/${site.id}`} label="חיובים ותשלומים לסניף" />}
            />
            <Field
              label="לוח ביקורים"
              value={<RowLink href={`/scheduling?site_id=${site.id}`} label="הביקורים של הסניף" />}
            />
            <Field
              label="קריאות"
              value={<RowLink href={`/tickets?site_id=${site.id}`} label="הקריאות של הסניף" />}
            />
          </FieldGrid>
        </Card>

        <PlanSection plan={plan} siteId={site.id} />

        {/* The month's quota: the plan's hours less the actual time of completed visits (§40). */}
        {hasRole(actor, ['owner_admin', 'office_staff']) && (
          <QuotaSection siteId={site.id} showEntries={false} />
        )}

        {/* The site's contract terms: management only (§37). */}
        {hasRole(actor, ['owner_admin']) && (
          <ContractTermsSection siteId={site.id} back={`/customers/${site.id}`} />
        )}

        <Section
          title="הערות פנימיות"
          description="הערות אלה גלויות לצוות ארגמן בלבד ואינן מגיעות לעולם אל הלקוח שהן עוסקות בו."
        >
          {notes === null ? (
            <Card>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                אין לך הרשאה לקרוא הערות פנימיות.
              </p>
            </Card>
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              <NotesTable notes={notes} />
              <FormCard title="הוספת הערה" action={addNote}>
                <HiddenField name="site_id" value={site.id} />
                <TextAreaField name="body" label="תוכן ההערה" required rows={4} />
                <SubmitButton label="שמירה" />
              </FormCard>
            </div>
          )}
        </Section>

        <Section title="משתמשי הלקוח" description="מי מטעם הלקוח יכול לראות את הסניף הזה.">
          {users === null ? (
            <Card>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                אין לך הרשאה לראות את משתמשי הלקוח.
              </p>
            </Card>
          ) : (
            <UsersTable users={users} />
          )}
        </Section>

        {mayEdit && (
          <Section title="עריכת פרטי הסניף">
            <FormCard
              title="שם, כתובת ואזור שירות"
              description="שדה ריק נשאר כפי שהוא. הסטטוס משתנה רק דרך הקפאה או ביטול, ולא כאן."
              action={edit}
            >
              <HiddenField name="site_id" value={site.id} />
              <TextField name="name" label="שם הסניף" defaultValue={site.name} />
              <TextField name="address" label="כתובת" defaultValue={site.address} />
              <ServiceAreaField name="service_area" areas={areas} current={site.service_area} />
              <SubmitButton label="שמירה" />
            </FormCard>
          </Section>
        )}
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}

function PlanSection({ plan, siteId }: { plan: SitePlanHistory | null; siteId: string }) {
  if (plan === null) {
    return (
      <Section title="המסלול">
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            לא ניתן לקרוא את המסלול של הסניף.
          </p>
        </Card>
      </Section>
    );
  }

  // The status is the server's, from the one rule (valid_from <= today <
  // valid_to); a null valid_to only means no end date has been set.
  const historyColumns: readonly Column<SitePlan>[] = [
    { header: 'מצב', cell: (version) => versionStatusLabel(version) },
    { header: 'בתוקף מ־', cell: (version) => formatDate(version.valid_from) },
    {
      header: 'בתוקף עד',
      cell: (version) =>
        version.valid_to === null ? versionEndLabel(version) : formatDate(version.valid_to),
    },
    { header: 'סוג', cell: (version) => (version.plan_type === 'frozen' ? 'מוקפא' : 'רגיל') },
    { header: 'ביקורים בחודש', cell: (version) => String(version.visits_per_month), numeric: true },
    { header: 'שעות לביקור', cell: (version) => version.hours_per_visit, numeric: true },
    { header: 'מחיר חודשי', cell: (version) => formatMoney(version.monthly_price), numeric: true },
    { header: 'סיבת השינוי', cell: (version) => orDash(version.change_reason) },
  ];

  const patternColumns: readonly Column<RecurringPattern>[] = [
    {
      header: 'יום',
      cell: (pattern) => WEEKDAYS[pattern.day_of_week] ?? String(pattern.day_of_week),
    },
    { header: 'שעה', cell: (pattern) => formatTime(pattern.start_time_local) },
    { header: 'משך', cell: (pattern) => formatMinutes(pattern.duration_minutes) },
    { header: 'תדירות', cell: (pattern) => pattern.frequency },
  ];

  return (
    <>
      <Section
        title="המסלול בתוקף"
        actions={<RowLink href={`/plans/${siteId}`} label="מסלול הסניף, שינוי והקפאה" />}
      >
        {plan.current === null ? (
          <Card>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              {plan.upcoming === null
                ? 'לסניף זה אין מסלול בתוקף. עד שייקבע מסלול לא ייווצרו לו ביקורים ולא יונפק חיוב חודשי.'
                : 'לסניף זה אין מסלול בתוקף היום.'}
            </p>
          </Card>
        ) : (
          <Card>
            <FieldGrid>
              <Field label="מצב" value={versionStatusLabel(plan.current)} />
              <Field label="סוג" value={plan.current.plan_type === 'frozen' ? 'מוקפא' : 'רגיל'} />
              <Field label="ביקורים בחודש" value={String(plan.current.visits_per_month)} />
              <Field label="שעות לביקור" value={plan.current.hours_per_visit} />
              <Field label="מחיר חודשי" value={formatMoney(plan.current.monthly_price)} />
              <Field label="בתוקף מ־" value={formatDate(plan.current.valid_from)} />
              <Field
                label="מינימום ביקורים מובטח"
                value={orDash(plan.current.min_visits_guaranteed)}
              />
              <Field label="הערות הנחה" value={orDash(plan.current.discount_notes)} />
            </FieldGrid>
          </Card>
        )}
        {plan.upcoming !== null && (
          <div className="mt-3">
            <Note>
              {`${upcomingVersionLine(plan.upcoming, 'plan')}: ${String(plan.upcoming.visits_per_month)} ביקורים בחודש, ${plan.upcoming.hours_per_visit} שעות לביקור, ${formatMoney(plan.upcoming.monthly_price)} לחודש.`}
            </Note>
          </div>
        )}
      </Section>

      <Section title="תבניות הביקורים" description="מהן נגזרים הביקורים בחלון המתגלגל.">
        <DataTable
          columns={patternColumns}
          rows={plan.patterns}
          rowKey={(pattern) => pattern.id}
          empty="לא הוגדרו תבניות ביקור לסניף זה."
        />
      </Section>

      <Section
        title="היסטוריית המסלולים"
        description="כל שינוי נשמר כגרסה חדשה; הגרסאות הקודמות נשארות כאן לעיון."
      >
        <DataTable
          columns={historyColumns}
          rows={plan.history}
          rowKey={(version) => version.id}
          empty="לא נרשמו גרסאות מסלול."
        />
      </Section>
    </>
  );
}

function NotesTable({ notes }: { notes: InternalNote[] }) {
  const columns: readonly Column<InternalNote>[] = [
    { header: 'ההערה', cell: (note) => note.body },
    { header: 'נכתבה על ידי', cell: (note) => note.created_by_name },
    { header: 'מתי', cell: (note) => formatInstant(note.created_at) },
  ];

  return (
    <DataTable
      columns={columns}
      rows={notes}
      rowKey={(note) => note.id}
      empty="אין הערות פנימיות לסניף זה."
    />
  );
}

function UsersTable({ users }: { users: CustomerUserSummary[] }) {
  const columns: readonly Column<CustomerUserSummary>[] = [
    { header: 'שם', cell: (user) => user.full_name },
    { header: 'תפקיד', cell: (user) => CUSTOMER_USER_ROLE_LABELS[user.role] },
    { header: 'טלפון', cell: (user) => <PhoneLink phone={user.phone} /> },
    { header: 'דוא״ל', cell: (user) => orDash(user.email) },
    {
      header: 'מצב',
      cell: (user) => (
        <StatusBadge status={user.status} label={labelFor(STATUS_LABELS, user.status)} />
      ),
    },
  ];

  return (
    <>
      <DataTable
        columns={columns}
        rows={users}
        rowKey={(user) => user.id}
        empty="לא הוגדרו משתמשי לקוח לסניף זה."
      />
      <div className="mt-3">
        <RowLink href="/customer-users" label="ניהול משתמשי הלקוח" />
      </div>
    </>
  );
}
