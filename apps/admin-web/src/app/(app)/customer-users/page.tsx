import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  inviteCustomerUser,
  listCustomerUsers,
  listSites,
  sendCustomerUserPasswordReset,
  updateCustomerUser,
} from '@argaman/api-client';
import type { CustomerUserSummary, SiteSummary } from '@argaman/api-client';
import { CUSTOMER_USER_ROLES } from '@argaman/shared-types';
import type { CustomerUserRole } from '@argaman/shared-types';

import {
  CancelLink,
  Card,
  CheckboxField,
  DataTable,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  PageHeader,
  PhoneLink,
  QuickAction,
  Section,
  SelectField,
  StatusBadge,
  SubmitButton,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { orDash } from '@/lib/format';
import {
  multiField,
  optionalTextField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { CUSTOMER_USER_ROLE_LABELS, STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The people on the customer's side, as Argaman manages them.
 *
 * Two rules the screen has to make visible rather than merely obey. An account
 * owner reaches every site of their customer through the customer itself, so
 * they get no site list at all and the checkboxes are absent for those rows —
 * offering them would suggest the list is what decides, and the API refuses it
 * outright. And site access is submitted as a complete list: an unchecked site
 * is a revoked site, which is the honest way to show a permission set.
 *
 * Creating an account and sending a reset link are both operations of the
 * identity service, performed server-side with a credential that never leaves
 * it. No password appears on this screen in either direction: an invitation
 * and a reset are both a link the provider sends to the address on the record,
 * and the person chooses their own secret at the far end.
 */

/**
 * Creating a customer-side account.
 *
 * The site list only means anything for a site_employee: an account owner
 * reaches every site of their customer through the customer itself, so ticking
 * boxes for them would create a second, divergent answer to the same question.
 * The server ignores them for that role, and this form says so rather than
 * relying on it.
 */
async function invite(formData: FormData) {
  'use server';

  const failure = await runAction(async () => {
    await inviteCustomerUser(serverApiClient(), {
      customer_id: textField(formData, 'customer_id'),
      email: textField(formData, 'email'),
      full_name: textField(formData, 'full_name'),
      role: textField(formData, 'role') as CustomerUserRole,
      phone: optionalTextField(formData, 'phone'),
      site_ids: multiField(formData, 'site_ids'),
    });
  });

  revalidatePath('/customer-users');

  // A refusal reopens the invitation, so the reason is read beside it.
  if (failure !== null) redirect(withError('/customer-users?new=1', failure));
  redirect(withDone('/customer-users'));
}

/** A reset link, to the address on the record and to no other. */
async function resetPassword(formData: FormData) {
  'use server';

  const failure = await runAction(async () => {
    await sendCustomerUserPasswordReset(serverApiClient(), textField(formData, 'customer_user_id'));
  });

  if (failure !== null) redirect(withError('/customer-users', failure));
  redirect(withDone('/customer-users'));
}

async function update(formData: FormData) {
  'use server';

  const back = textField(formData, 'back') === '' ? '/customer-users' : textField(formData, 'back');
  const id = textField(formData, 'customer_user_id');
  const status = textField(formData, 'status');

  const failure = await runAction(async () => {
    await updateCustomerUser(serverApiClient(), id, {
      status: status === 'disabled' ? 'disabled' : 'active',
      // Sent only for a site employee. An account owner has no list, and
      // sending an empty one for them would be refused.
      site_ids: formData.has('site_access_present') ? multiField(formData, 'site_id') : null,
    });
  });

  revalidatePath('/customer-users');

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

export default async function CustomerUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ site_id?: string; error?: string; done?: string; new?: string }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const siteFilter = params.site_id === '' ? undefined : params.site_id;
  const actor = await currentActor();
  const mayManage = hasRole(actor, ['owner_admin', 'office_staff']);

  if (!mayManage) {
    return (
      <>
        <PageHeader title="משתמשי לקוח" />
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            ניהול משתמשי הלקוח פתוח להנהלה ולמשרד בלבד.
          </p>
        </Card>
      </>
    );
  }

  const client = serverApiClient();
  let users: CustomerUserSummary[];
  let sites: SiteSummary[] = [];

  try {
    const [userList, sitePage] = await Promise.all([
      listCustomerUsers(client, { site_id: siteFilter }),
      listSites(client, { limit: 200 }).catch(() => null),
    ]);
    users = userList;
    sites = sitePage?.items ?? [];
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const here =
    siteFilter === undefined ? '/customer-users' : `/customer-users?site_id=${siteFilter}`;
  const siteNames = new Map(sites.map((site) => [site.id, site.name]));

  const columns: readonly Column<CustomerUserSummary>[] = [
    { header: 'לקוח', cell: (user) => user.customer_name },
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
    {
      header: 'סניפים',
      cell: (user) =>
        user.role === 'primary_account_owner'
          ? 'כל סניפי הלקוח'
          : user.site_ids.length === 0
            ? 'אין גישה לסניף'
            : user.site_ids.map((id) => siteNames.get(id) ?? id).join(', '),
    },
    {
      header: 'עדכון',
      cell: (user) => {
        const customerSites = sites.filter((site) => site.customer_id === user.customer_id);

        return (
          <form action={update} className="space-y-2">
            <HiddenField name="back" value={here} />
            <HiddenField name="customer_user_id" value={user.id} />
            <label className="block text-sm">
              <span className="mb-1 block">מצב החשבון</span>
              <select
                name="status"
                defaultValue={user.status}
                className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-800"
              >
                <option value="active">פעיל</option>
                <option value="disabled">מושבת</option>
              </select>
            </label>

            {user.role === 'site_employee' && (
              <>
                <HiddenField name="site_access_present" value="1" />
                <div className="space-y-1">
                  <span className="block text-xs text-neutral-500 dark:text-neutral-400">
                    סניפים מותרים — סמנו את כל הסניפים שהמשתמש יראה
                  </span>
                  {customerSites.map((site) => (
                    <label key={site.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        name="site_id"
                        value={site.id}
                        defaultChecked={user.site_ids.includes(site.id)}
                      />
                      <span>{site.name}</span>
                    </label>
                  ))}
                </div>
              </>
            )}

            <SubmitButton label="שמירה" />
          </form>
        );
      },
    },
    {
      header: 'גישה',
      cell: (user) => (
        <QuickAction
          action={resetPassword}
          label="שליחת קישור לאיפוס"
          values={{ customer_user_id: user.id }}
        />
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="משתמשי לקוח"
        description="מי מטעם הלקוחות משתמש במערכת, ולאילו סניפים יש לו גישה."
        {...(!adding
          ? {
              actions: <LinkButton href="/customer-users?new=1" label="הזמנת משתמש לקוח" />,
            }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'העדכון נשמר.' : undefined} />

      {/* The invitation opens from the button at the top (owner instruction, part F). */}
      {adding && (
        <Section
          title="הזמנת משתמש לקוח"
          description="ההזמנה נשלחת בדוא״ל והמשתמש בוחר סיסמה בעצמו. המערכת אינה מייצרת סיסמה, אינה מציגה אחת ואינה שומרת אחת."
        >
          <FormCard title="משתמש חדש" action={invite}>
            <SelectField
              name="customer_id"
              label="לקוח"
              required
              options={[
                { value: '', label: 'בחרו לקוח' },
                ...[...new Map(sites.map((site) => [site.customer_id, site.customer_name]))].map(
                  ([value, label]) => ({ value, label }),
                ),
              ]}
            />
            <TextField name="full_name" label="שם מלא" required />
            <TextField name="email" label="דוא״ל" type="email" required />
            <TextField name="phone" label="טלפון" />
            <SelectField
              name="role"
              label="תפקיד"
              required
              options={CUSTOMER_USER_ROLES.map((value) => ({
                value,
                label: CUSTOMER_USER_ROLE_LABELS[value],
              }))}
            />
            <div className="space-y-1">
              <span className="block text-sm">סניפים — לעובד בסניף בלבד</span>
              {sites.map((site) => (
                <CheckboxField
                  key={site.id}
                  name="site_ids"
                  value={site.id}
                  label={`${site.customer_name} · ${site.name}`}
                />
              ))}
            </div>
            <SubmitButton label="שליחת הזמנה" />
          </FormCard>
          <CancelLink href="/customer-users" />
        </Section>
      )}

      <form className="mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-64">
          <SelectField
            name="site_id"
            label="סניף"
            defaultValue={siteFilter ?? ''}
            options={[
              { value: '', label: 'כל הסניפים' },
              ...sites.map((site) => ({
                value: site.id,
                label: `${site.customer_name} · ${site.name}`,
              })),
            ]}
          />
        </div>
        <SubmitButton label="סינון" />
      </form>

      <DataTable
        columns={columns}
        rows={users}
        rowKey={(user) => user.id}
        empty="אין משתמשי לקוח שעונים על הסינון הזה."
      />

      <Section title="בעל חשבון ראשי">
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          בעל החשבון הראשי רואה את כל סניפי הלקוח שלו דרך הלקוח עצמו, ולכן אין לו רשימת סניפים ואי
          אפשר להגדיר לו אחת. הוא גם זה שמנהל את הרשאות הסניפים של עובדי הלקוח מטעמו, באפליקציית
          הלקוח.
        </p>
      </Section>
    </>
  );
}
