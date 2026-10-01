import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { getCustomer, getSitePlan, updateCustomer } from '@argaman/api-client';
import type { CustomerSiteSummary, SitePlanHistory } from '@argaman/api-client';
import { upcomingVersionLine } from '@argaman/client-core';
import { hebrewCount } from '@argaman/shared-types';

import { PaymentTermsSection } from '@/components/payment-terms-section';
import { NavRow, NavRows } from '@/components/entity-ui';
import {
  ActionRow,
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
  LinkButton,
  PageHeader,
  PhoneLink,
  RedDot,
  RowLink,
  Section,
  StatusBadge,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstantDate, formatMoney, orDash } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';
import { STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The customer card: one customer, every site of theirs, and the way into
 * each site's plan, visits, tickets and money.
 *
 * The list (`/customers`) finds a customer; this card is where the office
 * works on one. With two branches or more, the sites are compact rows
 * (principle 8) and each opens its own card. With one branch — most of the
 * customers — the branch's card content is embedded right here (principle 9's
 * flattening): its facts and its navigation rows, with no second click to a
 * screen holding one row. The customer's own details never leave the card,
 * and the moment a second branch is added the sites become a list again.
 *
 * Editing the details is a step (`?edit=1`) rather than an always-open form,
 * like every second step on this interface. The plan summaries are read
 * softly: a role that may see the customer and not a plan sees a dash rather
 * than an error.
 */

function customerHref(customerId: string): string {
  return `/customers/c/${customerId}`;
}

async function update(formData: FormData) {
  'use server';

  const customerId = textField(formData, 'customer_id');

  const failure = await runAction(async () => {
    await updateCustomer(serverApiClient(), customerId, {
      name: optionalTextField(formData, 'name'),
      legal_name: optionalTextField(formData, 'legal_name'),
      owner_contact_name: optionalTextField(formData, 'owner_contact_name'),
      owner_contact_phone: optionalTextField(formData, 'owner_contact_phone'),
      notes: optionalTextField(formData, 'notes'),
    });
  });

  revalidatePath(customerHref(customerId));

  if (failure !== null) redirect(withError(`${customerHref(customerId)}?edit=1`, failure));
  redirect(withDone(customerHref(customerId)));
}

/*
 * "ארכוב לקוח" and "החזרה מהארכיון" (owner instruction, round 2a item 4,
 * 2026-09-29): management only, each a deliberate second step on this page
 * (`?archive=1`, `?restore=1`). Archiving takes a reason; nothing is deleted.
 */

async function archive(formData: FormData) {
  'use server';

  const customerId = textField(formData, 'customer_id');
  const reason = textField(formData, 'archive_reason');
  const here = customerHref(customerId);
  if (reason === '') redirect(withError(`${here}?archive=1`, 'VALIDATION_FAILED'));

  let cancelled = 0;
  const failure = await runAction(async () => {
    const result = await updateCustomer(serverApiClient(), customerId, {
      archived: true,
      archive_reason: reason,
    });
    cancelled = result.visits_cancelled ?? 0;
  });

  revalidatePath(here);
  revalidatePath('/customers');

  if (failure !== null) redirect(withError(`${here}?archive=1`, failure));
  redirect(`${here}?done=archived&visits=${String(cancelled)}`);
}

async function restore(formData: FormData) {
  'use server';

  const customerId = textField(formData, 'customer_id');
  const here = customerHref(customerId);

  let created = 0;
  const failure = await runAction(async () => {
    const result = await updateCustomer(serverApiClient(), customerId, { archived: false });
    created = result.visits_created ?? 0;
  });

  revalidatePath(here);
  revalidatePath('/customers');

  if (failure !== null) redirect(withError(`${here}?restore=1`, failure));
  redirect(`${here}?done=restored&visits=${String(created)}`);
}

function doneMessage(done: string | undefined, visits: string | undefined): string | undefined {
  const count = String(Number(visits ?? '0'));
  if (done === '1') return 'פרטי הלקוח נשמרו.';
  if (done === 'archived') return `הלקוח הועבר לארכיון. ${count} ביקורים עתידיים בוטלו.`;
  if (done === 'restored') {
    return `הלקוח הוחזר מהארכיון. ${count} ביקורים נוצרו מחדש לפי המסלול.`;
  }
  return undefined;
}

/** The one plan line a summary shows: what is in force, and what is coming. */
function planLine(plan: SitePlanHistory | null): string {
  if (plan === null || (plan.current === null && plan.upcoming === null)) return '—';
  const now =
    plan.current === null
      ? 'אין מסלול בתוקף היום'
      : `${plan.current.plan_type === 'frozen' ? 'מוקפא' : 'רגיל'} · ${formatMoney(plan.current.monthly_price)} לחודש`;
  return plan.upcoming === null
    ? now
    : `${now} · ${upcomingVersionLine(plan.upcoming, 'plan')} (${formatMoney(plan.upcoming.monthly_price)} לחודש)`;
}

export default async function CustomerPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{
    error?: string;
    done?: string;
    visits?: string;
    archive?: string;
    restore?: string;
    edit?: string;
  }>;
}) {
  const { customerId } = await params;
  const {
    error,
    done,
    visits,
    archive: archiveStep,
    restore: restoreStep,
    edit: editStep,
  } = await searchParams;
  const client = serverApiClient();
  const actor = await currentActor();
  const mayEdit = hasRole(actor, ['owner_admin', 'office_staff']);
  const mayReadMoney = hasRole(actor, ['owner_admin']);
  // `sites` (D) in the matrix: the archive is management's alone.
  const mayArchive = hasRole(actor, ['owner_admin']);

  try {
    const customer = await getCustomer(client, customerId);
    // One branch: its card content is embedded below, plan included. A list
    // of branches carries no plan column, so nothing else is read for it.
    const onlySite = customer.sites.length === 1 ? customer.sites[0]! : null;
    const onlyPlan =
      onlySite === null ? null : await getSitePlan(client, onlySite.id).catch(() => null);
    const archived = customer.archived_at != null;
    const editing = mayEdit && editStep === '1';

    const columns: readonly Column<CustomerSiteSummary>[] = [
      {
        header: 'סניף',
        cell: (site) => (
          <span className="flex items-center gap-2">
            <RowLink href={`/customers/${site.id}`} label={site.name} />
            {site.has_open_sos === true ? <RedDot /> : null}
          </span>
        ),
      },
      {
        header: 'מצב',
        cell: (site) => (
          <StatusBadge status={site.status} label={labelFor(STATUS_LABELS, site.status)} />
        ),
      },
      { header: 'תקלות פתוחות', cell: (site) => String(site.open_tickets), numeric: true },
      {
        header: 'הביקור הבא',
        cell: (site) => (site.next_visit_date === null ? '—' : formatDate(site.next_visit_date)),
      },
    ];

    return (
      <>
        <PageHeader
          title={customer.name}
          description={
            customer.legal_name === null || customer.legal_name === customer.name
              ? hebrewCount(customer.site_count, 'סניף אחד', 'סניפים')
              : `${customer.legal_name} · ${hebrewCount(customer.site_count, 'סניף אחד', 'סניפים')}`
          }
          backHref="/customers"
          backLabel="חזרה ללקוחות"
          actions={
            <ActionRow>
              {/* The set-up wizard (round 2a item 9), with this customer chosen; an
                  archived customer takes no new branch until restored. */}
              {mayEdit && !archived && (
                <LinkButton
                  href={`/customers/new?existing=1&customer_id=${customer.id}`}
                  label="הוספת סניף"
                />
              )}
              <StatusBadge
                status={customer.status}
                label={archived ? 'בארכיון' : labelFor(STATUS_LABELS, customer.status)}
              />
            </ActionRow>
          }
        />

        <FormError code={error} />
        <FormSuccess message={doneMessage(done, visits)} />

        {archived && (
          <Section title="הלקוח בארכיון">
            <Card>
              <FieldGrid>
                <Field label="בארכיון מאז" value={formatInstantDate(customer.archived_at)} />
                <Field label="סיבה" value={orDash(customer.archived_reason)} />
                <Field label="הועבר על ידי" value={orDash(customer.archived_by_name)} />
              </FieldGrid>
              <p className="mt-2 text-sm text-muted">
                הביקורים העתידיים בוטלו והסניפים אינם מחויבים בחודש חדש. החיובים, התשלומים
                וההיסטוריה נשמרו כפי שהם.
              </p>
              {mayArchive && restoreStep !== '1' && (
                <div className="mt-3">
                  <LinkButton
                    href={`${customerHref(customer.id)}?restore=1`}
                    label="החזרה מהארכיון"
                  />
                </div>
              )}
            </Card>
          </Section>
        )}

        {mayArchive && !archived && archiveStep === '1' && (
          <Section title="ארכוב לקוח">
            <FormCard
              title={`העברת ${customer.name} לארכיון`}
              description="הלקוח וכל הסניפים שלו יעברו לארכיון, והביקורים העתידיים שלהם יבוטלו עם הסיבה. דבר אינו נמחק: החיובים, התשלומים, התקלות וההיסטוריה נשמרים, ואפשר להחזיר את הלקוח מהארכיון."
              action={archive}
            >
              <HiddenField name="customer_id" value={customer.id} />
              <TextAreaField name="archive_reason" label="סיבת הארכוב" required rows={3} />
              <SubmitButton label="העברה לארכיון" tone="danger" />
            </FormCard>
            <CancelLink href={customerHref(customer.id)} />
          </Section>
        )}

        {mayArchive && archived && restoreStep === '1' && (
          <Section title="החזרה מהארכיון">
            <FormCard
              title={`החזרת ${customer.name} מהארכיון`}
              description="הלקוח והסניפים שלו יחזרו לפעילות, והביקורים ייווצרו מחדש לפי המסלול מהיום והלאה. ביקורים שבוטלו בארכוב נשארים מבוטלים."
              action={restore}
            >
              <HiddenField name="customer_id" value={customer.id} />
              <SubmitButton label="החזרה מהארכיון" />
            </FormCard>
            <CancelLink href={customerHref(customer.id)} />
          </Section>
        )}

        <Card>
          <FieldGrid>
            <Field label="שם" value={customer.name} />
            <Field label="שם משפטי" value={orDash(customer.legal_name)} />
            <Field label="בעל העסק" value={orDash(customer.owner_contact_name)} />
            <Field
              label="טלפון בעל העסק"
              value={<PhoneLink phone={customer.owner_contact_phone ?? null} />}
            />
            <Field label="לקוח מאז" value={formatDate(customer.created_at.slice(0, 10))} />
            <Field label="הערות" value={orDash(customer.notes)} />
          </FieldGrid>
        </Card>

        {editing && (
          <Section title="עריכת פרטי הלקוח">
            <FormCard
              title="שם, שם משפטי והערות"
              description="שדה ריק נשאר כפי שהוא. שינוי שם אינו נוגע בסניפים, במסלולים או בחיובים."
              action={update}
            >
              <HiddenField name="customer_id" value={customer.id} />
              <TextField name="name" label="שם הלקוח" defaultValue={customer.name} />
              <TextField
                name="legal_name"
                label="שם משפטי"
                defaultValue={customer.legal_name ?? ''}
                hint="זה השם שיופיע על החשבונית."
              />
              <TextField
                name="owner_contact_name"
                label="בעל העסק — שם"
                defaultValue={customer.owner_contact_name ?? ''}
              />
              <TextField
                name="owner_contact_phone"
                label="טלפון בעל העסק"
                defaultValue={customer.owner_contact_phone ?? ''}
              />
              <TextAreaField
                name="notes"
                label="הערות"
                rows={3}
                defaultValue={customer.notes ?? ''}
              />
              <SubmitButton label="שמירת הפרטים" />
            </FormCard>
            <CancelLink href={customerHref(customer.id)} />
          </Section>
        )}

        {onlySite === null ? (
          <Section
            title="הסניפים של הלקוח"
            description="כל סניף הוא יחידת העבודה: המסלול, הביקורים, התקלות והחיובים שייכים לו. שם הסניף פותח את הכרטיס שלו."
          >
            <DataTable
              columns={columns}
              rows={customer.sites}
              rowKey={(site) => site.id}
              empty="ללקוח זה אין סניפים עדיין."
            />
          </Section>
        ) : (
          /* One branch: the site card's content, right here (principle 9). */
          <Section title={`הסניף — ${onlySite.name}`}>
            <Card>
              <FieldGrid>
                <Field label="כתובת" value={onlySite.address} />
                <Field label="אזור שירות" value={orDash(onlySite.service_area)} />
                <Field
                  label="מצב"
                  value={
                    <StatusBadge
                      status={onlySite.status}
                      label={labelFor(STATUS_LABELS, onlySite.status)}
                    />
                  }
                />
                <Field label="המסלול" value={planLine(onlyPlan)} />
                <Field label="תקלות פתוחות" value={String(onlySite.open_tickets)} />
                <Field
                  label="הביקור הבא"
                  value={
                    onlySite.next_visit_date === null ? '—' : formatDate(onlySite.next_visit_date)
                  }
                />
              </FieldGrid>
            </Card>
            <div className="mt-3">
              <NavRows>
                <NavRow
                  href={`/tickets?new=1&site_id=${onlySite.id}`}
                  title="תקלה חדשה"
                  explanation="פתיחת תקלה על שם הלקוח, עם הסניף הזה כבר נבחר."
                />
                <NavRow
                  href={`/scheduling?site_id=${onlySite.id}`}
                  title="הביקורים של הסניף"
                  explanation="לוח הביקורים מסונן לסניף הזה."
                />
                <NavRow
                  href={`/customers/${onlySite.id}`}
                  title="כרטיס הסניף המלא"
                  explanation="המסלול, ההערות הפנימיות, משתמשי הלקוח וכל שאר הפרטים."
                />
              </NavRows>
            </div>
          </Section>
        )}

        <PaymentTermsSection customerId={customer.id} back={customerHref(customer.id)} />

        {(mayEdit || mayArchive) && !editing && archiveStep !== '1' && restoreStep !== '1' && (
          <Section title="עוד פעולות">
            <NavRows>
              {mayEdit && (
                <NavRow
                  href={`${customerHref(customer.id)}?edit=1`}
                  title="עריכת פרטי הלקוח"
                  explanation="שם, שם משפטי והערות. שינוי שם אינו נוגע בסניפים או בחיובים."
                />
              )}
              {mayReadMoney && onlySite !== null && (
                <NavRow
                  href={`/finance/sites/${onlySite.id}`}
                  title="כספי הסניף"
                  explanation="החיובים, התשלומים והיתרה של הסניף."
                />
              )}
              {mayArchive && !archived && (
                <NavRow
                  href={`${customerHref(customer.id)}?archive=1`}
                  title="ארכוב לקוח"
                  explanation="הביקורים העתידיים יבוטלו; דבר אינו נמחק ואפשר להחזיר."
                  danger
                />
              )}
            </NavRows>
          </Section>
        )}
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
