import Link from 'next/link';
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

import { FilterPanel, GroupHeading, NavRow, NavRows, SearchForm } from '@/components/entity-ui';
import {
  Badge,
  CancelLink,
  Card,
  CheckboxField,
  EmptyState,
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
  Section,
  SelectField,
  StatusBadge,
  SubmitButton,
  TextField,
} from '@/components/ui';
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
 * Round 2c: the list is compact rows grouped customer ← user (a single-user
 * customer collapses to one line), with the one search box and the one
 * "סינון" panel on top. Everything done TO a user — the account state, the
 * site list, the reset link — lives in a per-user step (`?user=<id>`) rather
 * than as live forms inside table cells.
 *
 * Two rules the screen has to make visible rather than merely obey. An account
 * owner reaches every site of their customer through the customer itself, so
 * they get no site list at all and the checkboxes are absent for them —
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

const BASE = '/customer-users';

function usersHref(params: {
  site_id?: string | undefined;
  customer_id?: string | undefined;
  role?: string | undefined;
  status?: string | undefined;
  q?: string | undefined;
  user?: string | undefined;
  step?: string | undefined;
}): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, value);
  }
  const text = query.toString();
  return text === '' ? BASE : `${BASE}?${text}`;
}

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

  revalidatePath(BASE);

  // A refusal reopens the invitation, so the reason is read beside it.
  if (failure !== null) redirect(withError('/customer-users?new=1', failure));
  redirect(withDone(BASE));
}

/** A reset link, to the address on the record and to no other. */
async function resetPassword(formData: FormData) {
  'use server';

  const back = textField(formData, 'back') === '' ? BASE : textField(formData, 'back');

  const failure = await runAction(async () => {
    await sendCustomerUserPasswordReset(serverApiClient(), textField(formData, 'customer_user_id'));
  });

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

async function update(formData: FormData) {
  'use server';

  const back = textField(formData, 'back') === '' ? BASE : textField(formData, 'back');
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

  revalidatePath(BASE);

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

/** Case-insensitive substring, the same idea as the global search. */
function matches(user: CustomerUserSummary, term: string): boolean {
  if (term === '') return true;
  const needle = term.toLowerCase();
  return [user.full_name, user.customer_name, user.email ?? '', user.phone ?? ''].some((field) =>
    field.toLowerCase().includes(needle),
  );
}

export default async function CustomerUsersPage({
  searchParams,
}: {
  searchParams: Promise<{
    site_id?: string;
    customer_id?: string;
    role?: string;
    status?: string;
    q?: string;
    user?: string;
    step?: string;
    error?: string;
    done?: string;
    new?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const term = (params.q ?? '').trim();
  const siteFilter = params.site_id === '' ? undefined : params.site_id;
  const customerFilter = params.customer_id === '' ? undefined : params.customer_id;
  const roleFilter = params.role === '' ? undefined : params.role;
  const statusFilter = params.status === '' ? undefined : params.status;
  const actor = await currentActor();
  const mayManage = hasRole(actor, ['owner_admin', 'office_staff']);

  if (!mayManage) {
    return (
      <>
        <PageHeader title="משתמשי לקוח" />
        <Card>
          <p className="text-sm text-muted">ניהול משתמשי הלקוח פתוח להנהלה ולמשרד בלבד.</p>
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

  const filters = {
    site_id: siteFilter,
    customer_id: customerFilter,
    role: roleFilter,
    status: statusFilter,
    q: term === '' ? undefined : term,
  };
  const here = usersHref(filters);
  const customers = [...new Map(sites.map((site) => [site.customer_id, site.customer_name]))].map(
    ([value, label]) => ({ value, label }),
  );

  // ------------------------------------------------------------------
  // The per-user step: everything done TO one person, behind one click.
  // ------------------------------------------------------------------
  const opened =
    params.user === undefined ? undefined : users.find((user) => user.id === params.user);

  if (params.user !== undefined) {
    if (opened === undefined) {
      return (
        <>
          <PageHeader title="משתמשי לקוח" backHref={here} backLabel="חזרה לרשימת המשתמשים" />
          <EmptyState label="המשתמש לא נמצא." />
        </>
      );
    }

    const stepHref = usersHref({ ...filters, user: opened.id });
    const customerSites = sites.filter((site) => site.customer_id === opened.customer_id);
    const isOwnerRole = opened.role === 'primary_account_owner';

    return (
      <>
        <PageHeader
          title={opened.full_name}
          description={opened.customer_name}
          backHref={here}
          backLabel="חזרה לרשימת המשתמשים"
        />

        <FormError code={params.error} />
        <FormSuccess message={params.done === '1' ? 'העדכון נשמר.' : undefined} />

        <Card>
          <FieldGrid>
            <Field label="לקוח" value={opened.customer_name} />
            <Field label="תפקיד" value={CUSTOMER_USER_ROLE_LABELS[opened.role]} />
            <Field label="טלפון" value={<PhoneLink phone={opened.phone} />} />
            <Field label="דוא״ל" value={orDash(opened.email)} />
            <Field
              label="מצב"
              value={
                <StatusBadge
                  status={opened.status}
                  label={labelFor(STATUS_LABELS, opened.status)}
                />
              }
            />
          </FieldGrid>
        </Card>

        <Section title="פרטי הגישה">
          <FormCard
            title="מצב החשבון והסניפים"
            description={
              isOwnerRole
                ? 'בעל חשבון ראשי רואה את כל סניפי הלקוח דרך הלקוח עצמו, ולכן אין לו רשימת סניפים.'
                : 'סניף שלא מסומן — הגישה אליו מוסרת. ללא סניפים, המשתמש לא יראה דבר.'
            }
            action={update}
          >
            <HiddenField name="back" value={stepHref} />
            <HiddenField name="customer_user_id" value={opened.id} />
            <SelectField
              name="status"
              label="מצב החשבון"
              defaultValue={opened.status === 'disabled' ? 'disabled' : 'active'}
              options={[
                { value: 'active', label: 'פעיל' },
                { value: 'disabled', label: 'מושבת' },
              ]}
            />
            {isOwnerRole ? (
              <p className="text-sm text-muted">סניפים · כל סניפי הלקוח</p>
            ) : (
              <>
                <HiddenField name="site_access_present" value="1" />
                <div className="space-y-1">
                  <span className="block text-xs text-muted">
                    סניפים מותרים — סמנו את כל הסניפים שהמשתמש יראה
                  </span>
                  {customerSites.map((site) => (
                    <CheckboxField
                      key={site.id}
                      name="site_id"
                      value={site.id}
                      label={site.name}
                      defaultChecked={opened.site_ids.includes(site.id)}
                    />
                  ))}
                </div>
              </>
            )}
            <SubmitButton label="שמירת הפרטים" />
          </FormCard>
        </Section>

        <Section title="גישה">
          {params.step === 'reset' ? (
            <FormCard
              title="שליחת קישור לאיפוס"
              description="הקישור נשלח לכתובת הדוא״ל שברשומה בלבד, והמשתמש בוחר סיסמה חדשה בעצמו."
              action={resetPassword}
            >
              <HiddenField name="back" value={stepHref} />
              <HiddenField name="customer_user_id" value={opened.id} />
              <SubmitButton label="שליחת הקישור" />
              <CancelLink href={stepHref} />
            </FormCard>
          ) : (
            <NavRows>
              <NavRow
                href={`${stepHref}&step=reset`}
                title="שליחת קישור לאיפוס"
                explanation="קישור לבחירת סיסמה חדשה, לכתובת הדוא״ל שברשומה."
              />
            </NavRows>
          )}
        </Section>
      </>
    );
  }

  // ------------------------------------------------------------------
  // The list: grouped customer ← user, with search and one filter panel.
  // ------------------------------------------------------------------
  const shown = users.filter(
    (user) =>
      matches(user, term) &&
      (customerFilter === undefined || user.customer_id === customerFilter) &&
      (roleFilter === undefined || user.role === roleFilter) &&
      (statusFilter === undefined ||
        (statusFilter === 'disabled' ? user.status === 'disabled' : user.status !== 'disabled')),
  );

  const byCustomer = new Map<string, { name: string; users: CustomerUserSummary[] }>();
  for (const user of [...shown].sort(
    (a, b) =>
      a.customer_name.localeCompare(b.customer_name, 'he') ||
      a.full_name.localeCompare(b.full_name, 'he'),
  )) {
    const bucket = byCustomer.get(user.customer_id) ?? { name: user.customer_name, users: [] };
    bucket.users.push(user);
    byCustomer.set(user.customer_id, bucket);
  }

  const activeCount = [customerFilter, roleFilter, statusFilter, siteFilter].filter(
    (value) => value !== undefined,
  ).length;

  const siteGroups = [...byCustomerSites(sites)].map(([label, options]) => ({ label, options }));

  const userRow = (user: CustomerUserSummary, title: string) => (
    <Link
      key={user.id}
      href={usersHref({ ...filters, user: user.id })}
      className="flex min-h-[52px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-2 hover:bg-base"
    >
      <span className="min-w-0">
        <span className="block font-heading text-sm font-bold text-ink">{title}</span>
        <span className="block text-xs text-placeholder">
          {CUSTOMER_USER_ROLE_LABELS[user.role]}
        </span>
      </span>
      {user.status === 'disabled' ? (
        <Badge label={labelFor(STATUS_LABELS, 'disabled')} tone="neutral" />
      ) : (
        <Badge label={labelFor(STATUS_LABELS, user.status)} tone="positive" />
      )}
    </Link>
  );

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
          <CancelLink href={BASE} />
        </Section>
      )}

      <div className="space-y-3">
        <SearchForm
          action={BASE}
          defaultValue={term}
          placeholder="חיפוש משתמש או לקוח"
          hidden={Object.fromEntries(
            Object.entries({
              site_id: siteFilter,
              customer_id: customerFilter,
              role: roleFilter,
              status: statusFilter,
            }).filter((entry): entry is [string, string] => entry[1] !== undefined),
          )}
        />

        <FilterPanel
          action={BASE}
          activeCount={activeCount}
          clearHref={usersHref({ q: term === '' ? undefined : term })}
          {...(term === '' ? {} : { hidden: { q: term } })}
        >
          <SelectField
            name="customer_id"
            label="לקוח"
            defaultValue={customerFilter ?? ''}
            options={[{ value: '', label: 'כל הלקוחות' }, ...customers]}
          />
          <SelectField
            name="role"
            label="תפקיד בחשבון"
            defaultValue={roleFilter ?? ''}
            options={[
              { value: '', label: 'כל התפקידים' },
              ...CUSTOMER_USER_ROLES.map((value) => ({
                value,
                label: CUSTOMER_USER_ROLE_LABELS[value],
              })),
            ]}
          />
          <SelectField
            name="status"
            label="מצב החשבון"
            defaultValue={statusFilter ?? ''}
            options={[
              { value: '', label: 'פעילים ומושבתים' },
              { value: 'active', label: 'פעיל' },
              { value: 'disabled', label: 'מושבת' },
            ]}
          />
          <SelectField
            name="site_id"
            label="סניף"
            defaultValue={siteFilter ?? ''}
            options={[{ value: '', label: 'כל הסניפים' }]}
            groups={siteGroups}
          />
        </FilterPanel>
      </div>

      <Section>
        {shown.length === 0 ? (
          <EmptyState label="אין משתמשי לקוח שעונים על הסינון הזה." />
        ) : (
          <div className="space-y-2">
            {[...byCustomer.entries()].map(([customerId, group]) =>
              group.users.length === 1 ? (
                // A single-user customer collapses to one line: "לקוח · משתמש".
                userRow(group.users[0]!, `${group.name} · ${group.users[0]!.full_name}`)
              ) : (
                <div key={customerId}>
                  <GroupHeading title={group.name} level="business" />
                  <div className="space-y-2">
                    {group.users.map((user) => userRow(user, user.full_name))}
                  </div>
                </div>
              ),
            )}
          </div>
        )}
      </Section>

      <Section title="בעל חשבון ראשי">
        <p className="text-sm text-muted">
          בעל החשבון הראשי רואה את כל סניפי הלקוח שלו דרך הלקוח עצמו, ולכן אין לו רשימת סניפים ואי
          אפשר להגדיר לו אחת. הוא גם זה שמנהל את הרשאות הסניפים של עובדי הלקוח מטעמו, באפליקציית
          הלקוח.
        </p>
      </Section>
    </>
  );
}

/** Sites under their customer, for the grouped select (principle 2). */
function byCustomerSites(
  sites: readonly SiteSummary[],
): Map<string, { value: string; label: string }[]> {
  const groups = new Map<string, { value: string; label: string }[]>();
  for (const site of sites) {
    const bucket = groups.get(site.customer_name) ?? [];
    bucket.push({ value: site.id, label: site.name });
    groups.set(site.customer_name, bucket);
  }
  return groups;
}
