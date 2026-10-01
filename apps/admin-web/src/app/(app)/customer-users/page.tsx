import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';

import {
  inviteCustomerUser,
  listCustomerUsers,
  listCustomers,
  listSites,
  sendCustomerUserPasswordReset,
  updateCustomerUser,
} from '@argaman/api-client';
import type { CustomerSummary, CustomerUserSummary, SiteSummary } from '@argaman/api-client';
import { CUSTOMER_USER_ROLES } from '@argaman/shared-types';
import type { CustomerUserRole } from '@argaman/shared-types';
import { hebrewCount } from '@argaman/shared-types';

import { GroupHeading, NavRow, NavRows, SearchForm } from '@/components/entity-ui';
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
 * The people on the customer's side, as Argaman manages them — reshaped in
 * the fix run of 2026-10-01 (finding 21): the first screen is the BUSINESSES
 * alone (name, how many users, a chevron; one row per business even with
 * one user), a business opens to its own users, and a user opens to the
 * existing per-user step exactly as it was. The search on the first screen
 * finds a business and a user alike (name or email) and opens straight into
 * either. Inviting a user is an action inside the business's screen, with
 * the business already chosen.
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

function businessHref(customerId: string, extra?: Record<string, string>): string {
  const query = new URLSearchParams({ customer_id: customerId, ...(extra ?? {}) });
  return `${BASE}?${query.toString()}`;
}

function userHref(userId: string): string {
  return `${BASE}?user=${userId}`;
}

async function invite(formData: FormData) {
  'use server';

  const customerId = textField(formData, 'customer_id');
  const failure = await runAction(async () => {
    await inviteCustomerUser(serverApiClient(), {
      customer_id: customerId,
      email: textField(formData, 'email'),
      full_name: textField(formData, 'full_name'),
      role: textField(formData, 'role') as CustomerUserRole,
      phone: optionalTextField(formData, 'phone'),
      site_ids: multiField(formData, 'site_ids'),
    });
  });

  revalidatePath(BASE);

  // A refusal reopens the invitation, so the reason is read beside it.
  if (failure !== null) redirect(withError(businessHref(customerId, { new: '1' }), failure));
  redirect(withDone(businessHref(customerId)));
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
    customer_id?: string;
    q?: string;
    user?: string;
    step?: string;
    error?: string;
    done?: string;
    new?: string;
  }>;
}) {
  const params = await searchParams;
  const term = (params.q ?? '').trim();
  const customerParam = params.customer_id === '' ? undefined : params.customer_id;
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
  let customers: CustomerSummary[] = [];

  try {
    const [userList, sitePage, customerPage] = await Promise.all([
      listCustomerUsers(client),
      listSites(client, { limit: 200 }).catch(() => null),
      listCustomers(client, { limit: 200 }).catch(() => null),
    ]);
    users = userList;
    sites = sitePage?.items ?? [];
    customers = customerPage?.items ?? [];
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const usersOf = (customerId: string) =>
    users
      .filter((user) => user.customer_id === customerId)
      .sort((a, b) => a.full_name.localeCompare(b.full_name, 'he'));

  const userRow = (user: CustomerUserSummary, title: string) => (
    <Link
      key={user.id}
      href={userHref(user.id)}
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

  // ------------------------------------------------------------------
  // The per-user step: everything done TO one person, behind one click.
  // ------------------------------------------------------------------
  const opened =
    params.user === undefined ? undefined : users.find((user) => user.id === params.user);

  if (params.user !== undefined) {
    if (opened === undefined) {
      return (
        <>
          <PageHeader title="משתמשי לקוח" backHref={BASE} backLabel="חזרה לרשימת העסקים" />
          <EmptyState label="המשתמש לא נמצא." />
        </>
      );
    }

    const businessBack = businessHref(opened.customer_id);
    const stepHref = userHref(opened.id);
    const customerSites = sites.filter((site) => site.customer_id === opened.customer_id);
    const isOwnerRole = opened.role === 'primary_account_owner';

    return (
      <>
        <PageHeader
          title={opened.full_name}
          description={opened.customer_name}
          backHref={businessBack}
          backLabel={`חזרה אל ${opened.customer_name}`}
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
  // The business screen: one customer's users, and the invitation.
  // ------------------------------------------------------------------
  if (customerParam !== undefined) {
    const business =
      customers.find((customer) => customer.id === customerParam) ??
      (() => {
        const fromUsers = users.find((user) => user.customer_id === customerParam);
        return fromUsers === undefined
          ? undefined
          : ({ id: customerParam, name: fromUsers.customer_name } as CustomerSummary);
      })();

    if (business === undefined) {
      return (
        <>
          <PageHeader title="משתמשי לקוח" backHref={BASE} backLabel="חזרה לרשימת העסקים" />
          <EmptyState label="העסק לא נמצא." />
        </>
      );
    }

    const businessUsers = usersOf(business.id);
    const businessSites = sites.filter((site) => site.customer_id === business.id);
    const adding = params.new === '1';

    return (
      <>
        <PageHeader
          title={business.name}
          description="המשתמשים מטעם העסק, והזמנת משתמש חדש."
          backHref={BASE}
          backLabel="חזרה לרשימת העסקים"
          {...(!adding
            ? {
                actions: (
                  <LinkButton
                    href={businessHref(business.id, { new: '1' })}
                    label="הזמנת משתמש לקוח"
                  />
                ),
              }
            : {})}
        />

        <FormError code={params.error} />
        <FormSuccess message={params.done === '1' ? 'העדכון נשמר.' : undefined} />

        {adding && (
          <Section
            title="הזמנת משתמש לקוח"
            description="ההזמנה נשלחת בדוא״ל והמשתמש בוחר סיסמה בעצמו. המערכת אינה מייצרת סיסמה, אינה מציגה אחת ואינה שומרת אחת."
          >
            <FormCard title={`משתמש חדש אצל ${business.name}`} action={invite}>
              <HiddenField name="customer_id" value={business.id} />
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
                {businessSites.map((site) => (
                  <CheckboxField key={site.id} name="site_ids" value={site.id} label={site.name} />
                ))}
              </div>
              <SubmitButton label="שליחת הזמנה" />
            </FormCard>
            <CancelLink href={businessHref(business.id)} />
          </Section>
        )}

        <Section>
          {businessUsers.length === 0 ? (
            <EmptyState label="אין משתמשים." />
          ) : (
            <div className="space-y-2">
              {businessUsers.map((user) => userRow(user, user.full_name))}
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

  // ------------------------------------------------------------------
  // The first screen: the businesses alone, and one search across both.
  // ------------------------------------------------------------------
  const businessList = [...customers]
    .sort((a, b) => a.name.localeCompare(b.name, 'he'))
    .map((customer) => ({
      id: customer.id,
      name: customer.name,
      count: users.filter((user) => user.customer_id === customer.id).length,
    }));
  // A business only the user list knows (its customer fell off the 200-item
  // page) still gets its row rather than losing its people.
  for (const user of users) {
    if (!businessList.some((business) => business.id === user.customer_id)) {
      businessList.push({
        id: user.customer_id,
        name: user.customer_name,
        count: users.filter((candidate) => candidate.customer_id === user.customer_id).length,
      });
    }
  }

  const matchingBusinesses =
    term === '' ? businessList : businessList.filter((business) => business.name.includes(term));
  const matchingUsers = term === '' ? [] : users.filter((user) => matches(user, term));

  const businessRow = (business: { id: string; name: string; count: number }) => (
    <Link
      key={business.id}
      href={businessHref(business.id)}
      className="flex min-h-[52px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-2 hover:bg-base"
    >
      <span className="min-w-0">
        <span className="block font-heading text-sm font-bold text-ink">{business.name}</span>
        <span className="block text-xs text-placeholder">
          {business.count === 0
            ? 'אין משתמשים'
            : hebrewCount(business.count, 'משתמש אחד', 'משתמשים')}
        </span>
      </span>
      <ChevronLeft aria-hidden="true" size={16} className="shrink-0 text-placeholder" />
    </Link>
  );

  return (
    <>
      <PageHeader
        title="משתמשי לקוח"
        description="מי מטעם הלקוחות משתמש במערכת. כל עסק נפתח למשתמשים שלו."
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'העדכון נשמר.' : undefined} />

      <div className="mb-4">
        <SearchForm action={BASE} defaultValue={term} placeholder="חיפוש עסק או משתמש" />
      </div>

      {term === '' ? (
        <Section>
          {matchingBusinesses.length === 0 ? (
            <EmptyState label="אין עסקים להצגה." />
          ) : (
            <div className="space-y-2">{matchingBusinesses.map(businessRow)}</div>
          )}
        </Section>
      ) : (
        <>
          <Section>
            {matchingBusinesses.length === 0 && matchingUsers.length === 0 ? (
              <EmptyState label="אין עסק או משתמש שעונים על החיפוש." />
            ) : (
              <div className="space-y-2">
                {matchingBusinesses.length > 0 && (
                  <>
                    <GroupHeading title="עסקים" level="business" />
                    {matchingBusinesses.map(businessRow)}
                  </>
                )}
                {matchingUsers.length > 0 && (
                  <>
                    <GroupHeading title="משתמשים" level="business" />
                    {matchingUsers.map((user) =>
                      userRow(user, `${user.customer_name} · ${user.full_name}`),
                    )}
                  </>
                )}
              </div>
            )}
          </Section>
        </>
      )}
    </>
  );
}
