import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createInternalNote,
  getSite,
  getSitePlan,
  listCustomerUsers,
  listEmployees,
  listInternalNotes,
  listServiceAreas,
  listSiteMaintenancePlan,
  updateSite,
} from '@argaman/api-client';
import type {
  CustomerUserSummary,
  EmployeeSummary,
  InternalNote,
  RecurringPattern,
  SitePlan,
  SitePlanHistory,
} from '@argaman/api-client';
import {
  OWNER_CONTACT_LABEL,
  upcomingVersionLine,
  versionEndLabel,
  versionStatusLabel,
} from '@argaman/client-core';
import { VISIT_FREQUENCY_LABELS, hebrewCount } from '@argaman/shared-types';

import { NavRow, NavRows } from '@/components/entity-ui';
import {
  CancelLink,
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
  RedDot,
  RowLink,
  Section,
  SelectField,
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
 * Round 2c gives it the entity template (principle 7): a facts card, then
 * navigation rows that say where they lead — a new ticket with this branch
 * already chosen, the branch's visits, its tickets, its money — and every
 * form behind a step (`?note=1`, `?edit=1`, `?contact=1`, `?technician=1`)
 * rather than always open. Empty contact fields are not shown as dashes;
 * "הוספת איש קשר" offers to fill them.
 *
 * Changing or freezing a plan is not here. Both carry rules — upgrade-only,
 * thirty days' notice, and a rewrite of the visits already generated — that
 * belong beside the schedule they move, so the plan screen owns them and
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

  if (failure !== null) redirect(withError(`${siteHref(siteId)}?note=1`, failure));
  redirect(withDone(siteHref(siteId)));
}

/**
 * The fields the office may correct — name, address, service area, and since
 * round 2a the branch's contact person and telephone — which are `sites`
 * (U)'s non-financial list. Status moves only through the plan screen's
 * freeze and the customer's archive. An empty name, address or area stays as
 * it was; an empty contact field clears it (owner instruction, round 2a item
 * 4, 2026-09-29).
 */
async function edit(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');

  const failure = await runAction(async () => {
    await updateSite(serverApiClient(), siteId, {
      name: optionalTextField(formData, 'name'),
      address: optionalTextField(formData, 'address'),
      service_area: serviceAreaField(formData, 'service_area'),
      contact_name: optionalTextField(formData, 'contact_name'),
      contact_phone: optionalTextField(formData, 'contact_phone'),
    });
  });

  revalidatePath(siteHref(siteId));

  if (failure !== null) redirect(withError(`${siteHref(siteId)}?edit=1`, failure));
  redirect(`${siteHref(siteId)}?saved=1`);
}

/** "הוספת איש קשר" (round 2c): the two contact fields alone, as a step. */
async function saveContact(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');

  const failure = await runAction(async () => {
    await updateSite(serverApiClient(), siteId, {
      contact_name: optionalTextField(formData, 'contact_name'),
      contact_phone: optionalTextField(formData, 'contact_phone'),
    });
  });

  revalidatePath(siteHref(siteId));

  if (failure !== null) redirect(withError(`${siteHref(siteId)}?contact=1`, failure));
  redirect(`${siteHref(siteId)}?saved=1`);
}

/**
 * "טכנאי קבוע" → "החלפה" (owner instruction, round 2a items 4 and 9): an
 * active technician or senior technician, or nobody. The API moves the future
 * visits the system had given the previous one to the new one; a visit the
 * office assigned by hand stays where it is.
 */
async function setTechnician(formData: FormData) {
  'use server';

  const siteId = textField(formData, 'site_id');

  const failure = await runAction(async () => {
    await updateSite(serverApiClient(), siteId, {
      default_technician_id: optionalTextField(formData, 'default_technician_id'),
    });
  });

  revalidatePath(siteHref(siteId));

  if (failure !== null) redirect(withError(`${siteHref(siteId)}?technician=1`, failure));
  redirect(`${siteHref(siteId)}?saved=1`);
}

/** The regular technician as the card reads: the name, "(מושבת)", or "לא נקבע". */
function regularTechnicianLabel(site: {
  default_technician_id?: string | null;
  default_technician_name?: string | null;
  default_technician_active?: boolean;
}): string {
  if (site.default_technician_id == null) return 'לא נקבע';
  const name = site.default_technician_name ?? '—';
  return site.default_technician_active === false ? `${name} (מושבת)` : name;
}

export default async function SitePage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<{
    error?: string;
    done?: string;
    saved?: string;
    created?: string;
    technician?: string;
    note?: string;
    edit?: string;
    contact?: string;
  }>;
}) {
  const { siteId } = await params;
  const {
    error,
    done,
    saved,
    created,
    technician,
    note,
    edit: editStep,
    contact,
  } = await searchParams;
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
    const choosingTechnician = mayEdit && technician === '1';
    const editing = mayEdit && editStep === '1';
    const addingNote = note === '1';
    const addingContact = mayEdit && contact === '1';
    const [site, plan, notes, users, areas, staff, maintenanceRows] = await Promise.all([
      getSite(client, siteId),
      getSitePlan(client, siteId).catch(() => null),
      listInternalNotes(client, siteId).catch(() => null),
      listCustomerUsers(client, { site_id: siteId }).catch(() => null),
      mayEdit ? listServiceAreas(client).catch(() => []) : Promise.resolve([]),
      choosingTechnician
        ? listEmployees(client).catch((): EmployeeSummary[] => [])
        : Promise.resolve<EmployeeSummary[]>([]),
      // Round 2d part 2: the row count on the plan's nav row.
      listSiteMaintenancePlan(client, siteId).catch(() => null),
    ]);
    const maintenanceRowCount =
      maintenanceRows === null ? null : maintenanceRows.filter((row) => row.active).length;
    // Only an active technician or senior technician may be the regular one.
    const technicians = staff.filter(
      (employee) => employee.role === 'technician' || employee.role === 'senior_technician',
    );
    const hasContact =
      (site.contact_name != null && site.contact_name !== '') ||
      (site.contact_phone != null && site.contact_phone !== '');

    return (
      <>
        {/* The branch's name once, at the head; the customer once, as the
            fact that links up. The card no longer says the business name
            three times over. */}
        <PageHeader
          title={site.name}
          description={site.address}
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
            {site.has_open_sos === true && <Field label="קריאת חירום" value={<RedDot />} />}
            <Field label="אזור שירות" value={orDash(site.service_area)} />
            {hasContact && <Field label="איש קשר בסניף" value={orDash(site.contact_name)} />}
            {hasContact && (
              <Field label="טלפון איש הקשר" value={<PhoneLink phone={site.contact_phone} />} />
            )}
            {/* No contact of the branch's own: the BUSINESS OWNER, labelled
                so (owner decision, finding 1, 2026-10-01). */}
            {!hasContact && site.owner_contact_name != null && (
              <Field label={OWNER_CONTACT_LABEL} value={site.owner_contact_name} />
            )}
            {!hasContact && site.owner_contact_phone != null && (
              <Field
                label={`טלפון ${OWNER_CONTACT_LABEL}`}
                value={<PhoneLink phone={site.owner_contact_phone} />}
              />
            )}
            <Field
              label="טכנאי קבוע"
              value={
                <span className="flex flex-wrap gap-x-3 gap-y-1">
                  <span>{regularTechnicianLabel(site)}</span>
                  {mayEdit && !choosingTechnician && (
                    <RowLink href={`${siteHref(site.id)}?technician=1`} label="החלפה" />
                  )}
                </span>
              }
            />
          </FieldGrid>
        </Card>

        <div className="mt-3">
          <NavRows>
            <NavRow
              href={`/tickets?new=1&site_id=${site.id}`}
              title="תקלה חדשה"
              explanation="פתיחת תקלה על שם הלקוח, עם הסניף הזה כבר נבחר."
            />
            <NavRow
              href={`/scheduling?site_id=${site.id}`}
              title="הביקורים של הסניף"
              explanation="לוח הביקורים מסונן לסניף הזה."
            />
            <NavRow
              href={`/tickets?site_id=${site.id}`}
              title="התקלות של הסניף"
              explanation="כל התקלות שנפתחו על הסניף, מהחדשה לישנה."
            />
            <NavRow
              href={`/finance/sites/${site.id}`}
              title="כספי הסניף"
              explanation="החיובים, התשלומים והיתרה של הסניף."
            />
            <NavRow
              href={`/customers/${site.id}/maintenance`}
              title={
                maintenanceRowCount === null || maintenanceRowCount === 0
                  ? 'תוכנית תחזוקה מונעת'
                  : `תוכנית תחזוקה מונעת · ${hebrewCount(maintenanceRowCount, 'שורה אחת', 'שורות')}`
              }
              explanation="מה נבדק בכל ביקור, כל כמה זמן ובאיזו כמות — לפי ההסכם עם הלקוח."
            />
          </NavRows>
        </div>

        {addingContact && (
          <Section title="הוספת איש קשר">
            <FormCard
              title="איש הקשר בסניף"
              description="השם והטלפון של מי שפוגשים בסניף. שדה ריק מרוקן את הערך."
              action={saveContact}
            >
              <HiddenField name="site_id" value={site.id} />
              <TextField
                name="contact_name"
                label="איש קשר בסניף"
                defaultValue={site.contact_name ?? ''}
              />
              <TextField
                name="contact_phone"
                label="טלפון איש הקשר"
                defaultValue={site.contact_phone ?? ''}
              />
              <SubmitButton label="שמירת איש הקשר" />
            </FormCard>
            <CancelLink href={siteHref(site.id)} />
          </Section>
        )}

        {choosingTechnician && (
          <Section title="החלפת הטכנאי הקבוע">
            <FormCard
              title="טכנאי קבוע"
              description="הביקורים העתידיים שהמערכת שיבצה לטכנאי הקודם יעברו לטכנאי החדש, וכל ביקור עתידי שאיש לא שובץ אליו יקבל אותו. ביקור ששובץ ידנית נשאר כפי שהוא."
              action={setTechnician}
            >
              <HiddenField name="site_id" value={site.id} />
              <SelectField
                name="default_technician_id"
                label="טכנאי קבוע"
                defaultValue={site.default_technician_id ?? ''}
                options={[
                  { value: '', label: 'ללא טכנאי קבוע' },
                  // The current one stays selectable even if since disabled,
                  // so saving without a change does not clear it.
                  ...(site.default_technician_id != null &&
                  !technicians.some((employee) => employee.id === site.default_technician_id)
                    ? [{ value: site.default_technician_id, label: regularTechnicianLabel(site) }]
                    : []),
                  ...technicians.map((employee) => ({
                    value: employee.id,
                    label: employee.full_name,
                  })),
                ]}
              />
              <SubmitButton label="שמירת השיבוץ" />
            </FormCard>
            <CancelLink href={siteHref(site.id)} />
          </Section>
        )}

        {editing && (
          <Section title="עריכת פרטי הסניף">
            <FormCard
              title="שם, כתובת, אזור שירות ואיש קשר"
              description="שם, כתובת ואזור ריקים נשארים כפי שהם; איש קשר או טלפון ריקים מתרוקנים. הסטטוס משתנה רק דרך הקפאה או ארכוב הלקוח, ולא כאן."
              action={edit}
            >
              <HiddenField name="site_id" value={site.id} />
              <TextField name="name" label="שם הסניף" defaultValue={site.name} />
              <TextField name="address" label="כתובת" defaultValue={site.address} />
              <ServiceAreaField name="service_area" areas={areas} current={site.service_area} />
              <TextField
                name="contact_name"
                label="איש קשר בסניף"
                defaultValue={site.contact_name ?? ''}
              />
              <TextField
                name="contact_phone"
                label="טלפון איש הקשר"
                defaultValue={site.contact_phone ?? ''}
              />
              <SubmitButton label="שמירת הפרטים" />
            </FormCard>
            <CancelLink href={siteHref(site.id)} />
          </Section>
        )}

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
              <p className="text-sm text-muted">אין לך הרשאה לקרוא הערות פנימיות.</p>
            </Card>
          ) : (
            <>
              <NotesTable notes={notes} />
              {addingNote ? (
                <div className="mt-3">
                  <FormCard title="הוספת הערה" action={addNote}>
                    <HiddenField name="site_id" value={site.id} />
                    <TextAreaField name="body" label="תוכן ההערה" required rows={4} />
                    <SubmitButton label="שמירת ההערה" />
                  </FormCard>
                  <CancelLink href={siteHref(site.id)} />
                </div>
              ) : (
                <div className="mt-3">
                  <NavRows>
                    <NavRow
                      href={`${siteHref(site.id)}?note=1`}
                      title="הוספת הערה"
                      explanation="הערה פנימית לצוות על הסניף; הלקוח אינו רואה אותה."
                    />
                  </NavRows>
                </div>
              )}
            </>
          )}
        </Section>

        <Section title="משתמשי הלקוח" description="מי מטעם הלקוח יכול לראות את הסניף הזה.">
          {users === null ? (
            <Card>
              <p className="text-sm text-muted">אין לך הרשאה לראות את משתמשי הלקוח.</p>
            </Card>
          ) : (
            <UsersTable users={users} />
          )}
        </Section>

        {mayEdit && !editing && !addingContact && (
          <Section title="עוד פעולות">
            <NavRows>
              {!hasContact && (
                <NavRow
                  href={`${siteHref(site.id)}?contact=1`}
                  title="הוספת איש קשר"
                  explanation="לסניף עוד אין איש קשר רשום — שם וטלפון של מי שפוגשים שם."
                />
              )}
              <NavRow
                href={`${siteHref(site.id)}?edit=1`}
                title="עריכת פרטי הסניף"
                explanation="שם, כתובת, אזור שירות ואיש הקשר של הסניף."
              />
            </NavRows>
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
          <p className="text-sm text-muted">לא ניתן לקרוא את המסלול של הסניף.</p>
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
    // The raw value is an internal identifier; the label table names it.
    { header: 'תדירות', cell: (pattern) => labelFor(VISIT_FREQUENCY_LABELS, pattern.frequency) },
  ];

  return (
    <>
      <Section
        title="המסלול בתוקף"
        actions={<RowLink href={`/plans/${siteId}`} label="מסלול הסניף, שינוי והקפאה" />}
      >
        {plan.current === null ? (
          <Card>
            <p className="text-sm text-muted">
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
