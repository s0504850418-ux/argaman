import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { getCustomer, getSitePlan, updateCustomer } from '@argaman/api-client';
import type { CustomerSiteSummary, SitePlanHistory } from '@argaman/api-client';
import { upcomingVersionLine } from '@argaman/client-core';

import { PaymentTermsSection } from '@/components/payment-terms-section';
import {
  ActionRow,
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
import { formatDate, formatMoney, orDash } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';
import { STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The customer card: one customer, every site of theirs, and the way into
 * each site's plan, visits, tickets and money.
 *
 * The list (`/customers`) finds a customer; this card is where the office
 * works on one. Each site keeps its own card, because the plan, the schedule
 * and the balance belong to the branch — this screen groups and summarises
 * them and links down, it does not duplicate them (owner decision, 2026-09-23).
 * The plan summaries are read softly: a role that may see the customer and
 * not a plan sees a dash rather than an error.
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
      notes: optionalTextField(formData, 'notes'),
    });
  });

  revalidatePath(customerHref(customerId));

  if (failure !== null) redirect(withError(customerHref(customerId), failure));
  redirect(withDone(customerHref(customerId)));
}

type SiteWithPlan = CustomerSiteSummary & { plan: SitePlanHistory | null };

export default async function CustomerPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ error?: string; done?: string }>;
}) {
  const { customerId } = await params;
  const { error, done } = await searchParams;
  const client = serverApiClient();
  const actor = await currentActor();
  const mayEdit = hasRole(actor, ['owner_admin', 'office_staff']);
  const mayReadMoney = hasRole(actor, ['owner_admin']);

  try {
    const customer = await getCustomer(client, customerId);
    const plans = await Promise.all(
      customer.sites.map((site) => getSitePlan(client, site.id).catch(() => null)),
    );
    const sites: SiteWithPlan[] = customer.sites.map((site, index) => ({
      ...site,
      plan: plans[index] ?? null,
    }));

    const columns: readonly Column<SiteWithPlan>[] = [
      {
        header: 'סניף',
        cell: (site) => <RowLink href={`/customers/${site.id}`} label={site.name} />,
      },
      {
        header: 'סטטוס',
        cell: (site) => (
          <StatusBadge status={site.status} label={labelFor(STATUS_LABELS, site.status)} />
        ),
      },
      { header: 'כתובת', cell: (site) => site.address },
      {
        header: 'מסלול בתוקף',
        // `current` is the version in effect today and `upcoming` the next one,
        // both decided by the server with the one rule — never the open-ended row.
        cell: (site) => {
          const plan = site.plan;
          if (plan === null || (plan.current === null && plan.upcoming === null)) {
            return orDash(null);
          }
          const now =
            plan.current === null
              ? 'אין מסלול בתוקף היום'
              : `${plan.current.plan_type === 'frozen' ? 'מוקפא' : 'רגיל'} · ${formatMoney(plan.current.monthly_price)} לחודש`;
          return plan.upcoming === null
            ? now
            : `${now} · ${upcomingVersionLine(plan.upcoming, 'plan')} (${formatMoney(plan.upcoming.monthly_price)} לחודש)`;
        },
      },
      { header: 'קריאות פתוחות', cell: (site) => String(site.open_tickets), numeric: true },
      {
        header: 'הביקור הבא',
        cell: (site) => (site.next_visit_date === null ? '—' : formatDate(site.next_visit_date)),
      },
      {
        header: 'לעבודה',
        cell: (site) => (
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            <RowLink href={`/scheduling?site_id=${site.id}`} label="ביקורים" />
            <RowLink href={`/tickets?site_id=${site.id}`} label="קריאות" />
            <RowLink href={`/plans/${site.id}`} label="מסלול והיסטוריה" />
            {mayReadMoney && <RowLink href={`/finance/sites/${site.id}`} label="חיובים ותשלומים" />}
          </span>
        ),
      },
    ];

    return (
      <>
        <PageHeader
          title={customer.name}
          description={
            customer.legal_name === null || customer.legal_name === customer.name
              ? `${String(customer.site_count)} סניפים`
              : `${customer.legal_name} · ${String(customer.site_count)} סניפים`
          }
          backHref="/customers"
          backLabel="חזרה ללקוחות"
          actions={
            <ActionRow>
              {/* The site form opens at the top of the customers screen, with this customer chosen. */}
              {mayEdit && (
                <LinkButton
                  href={`/customers?new=site&customer_id=${customer.id}`}
                  label="הוספת סניף"
                />
              )}
              <StatusBadge
                status={customer.status}
                label={labelFor(STATUS_LABELS, customer.status)}
              />
            </ActionRow>
          }
        />

        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'פרטי הלקוח נשמרו.' : undefined} />

        <Card>
          <FieldGrid>
            <Field label="שם" value={customer.name} />
            <Field label="שם משפטי" value={orDash(customer.legal_name)} />
            <Field label="לקוח מאז" value={formatDate(customer.created_at.slice(0, 10))} />
            <Field label="הערות" value={orDash(customer.notes)} />
          </FieldGrid>
        </Card>

        <Section
          title="הסניפים של הלקוח"
          description="כל סניף הוא יחידת העבודה: המסלול, הביקורים, הקריאות והחיובים שייכים לו. הקישורים פותחים את המסכים הקיימים מסוננים לסניף."
        >
          <DataTable
            columns={columns}
            rows={sites}
            rowKey={(site) => site.id}
            empty="ללקוח זה אין סניפים עדיין."
          />
        </Section>

        <PaymentTermsSection customerId={customer.id} back={customerHref(customer.id)} />

        {mayEdit && (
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
              <TextAreaField
                name="notes"
                label="הערות"
                rows={3}
                defaultValue={customer.notes ?? ''}
              />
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
