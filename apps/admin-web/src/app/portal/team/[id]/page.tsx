import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { listCustomerUsers, listSites, updateCustomerUser } from '@argaman/api-client';
import {
  ACCOUNT_OWNER_ONLY,
  accessChanged,
  isAccountOwner,
  reachesEverySite,
} from '@argaman/client-core';

import {
  Card,
  CancelLink,
  CheckboxField,
  ErrorPanel,
  Field,
  FieldGrid,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  Note,
  PageHeader,
  PhoneLink,
  Section,
  SubmitButton,
} from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { multiField, runAction, textField, withDone, withError } from '@/lib/forms';
import { CUSTOMER_USER_ROLE_LABELS } from '@/lib/labels';
import { currentCustomer } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * One colleague, and the branches they may see.
 *
 * The list is sent whole rather than as an addition or a removal: the server
 * replaces the set, which is the only way for two people editing at once to
 * end up with a state either of them intended. Sending it unchanged is
 * avoided, because a permission change is audited and an entry describing a
 * change that did not happen makes the log harder to read than the thing it
 * records — so the action re-reads the person and compares before writing.
 */

function memberHref(id: string): string {
  return `/portal/team/${id}`;
}

async function saveAccess(formData: FormData) {
  'use server';

  const userId = textField(formData, 'user_id');
  const chosen = multiField(formData, 'site_ids');
  const client = serverApiClient();

  const failure = await runAction(async () => {
    const user = (await listCustomerUsers(client)).find((candidate) => candidate.id === userId);
    if (user === undefined) throw new Error('not found');
    if (!accessChanged(user.site_ids, chosen)) return;
    await updateCustomerUser(client, userId, { site_ids: chosen });
  });

  revalidatePath(memberHref(userId));

  // A refusal reopens the edit step, so the reason is read beside the boxes.
  if (failure !== null) redirect(withError(`${memberHref(userId)}?step=access`, failure));
  redirect(withDone(memberHref(userId)));
}

export default async function PortalTeamMemberPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; done?: string; step?: string }>;
}) {
  const { id } = await params;
  const { error, done, step } = await searchParams;
  const customer = await currentCustomer();

  if (!isAccountOwner(customer)) {
    return (
      <>
        <PageHeader title="הרשאות משתמש" backHref="/portal/team" backLabel="חזרה לרשימה" />
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </>
    );
  }

  const client = serverApiClient();

  try {
    const [users, sites] = await Promise.all([
      listCustomerUsers(client),
      listSites(client, { limit: 100 }),
    ]);
    const user = users.find((candidate) => candidate.id === id);

    if (user === undefined) {
      return (
        <>
          <PageHeader title="הרשאות משתמש" backHref="/portal/team" backLabel="חזרה לרשימה" />
          <Note>המשתמש לא נמצא.</Note>
        </>
      );
    }

    return (
      <>
        <PageHeader title={user.full_name} backHref="/portal/team" backLabel="חזרה לרשימה" />

        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'ההרשאות נשמרו.' : undefined} />

        <Card>
          <FieldGrid>
            <Field label="הרשאה" value={CUSTOMER_USER_ROLE_LABELS[user.role]} />
            {user.email !== null && <Field label="דואר אלקטרוני" value={user.email} />}
            {user.phone !== null && (
              <Field label="טלפון" value={<PhoneLink phone={user.phone} />} />
            )}
            <Field label="מצב החשבון" value={user.status === 'active' ? 'פעיל' : 'מושבת'} />
          </FieldGrid>
        </Card>

        <Section title="סניפים מותרים">
          {reachesEverySite(user) ? (
            <Note>
              בעל חשבון ראשי נכנס לכל הסניפים של הלקוח דרך הלקוח עצמו, ולכן אין לו רשימת סניפים
              לעריכה.
            </Note>
          ) : step === 'access' ? (
            // The permission edit is a query-param second step (round 2c):
            // reading who sees what never puts a live form under the finger.
            <FormCard
              title="לאילו סניפים העובד נכנס"
              description="ללא סניפים, העובד לא יראה ביקורים או קריאות כלל. סניף שלא מסומן — הגישה אליו מוסרת."
              action={saveAccess}
            >
              <HiddenField name="user_id" value={user.id} />
              {sites.items.map((site) => (
                <CheckboxField
                  key={site.id}
                  name="site_ids"
                  value={site.id}
                  label={site.name}
                  defaultChecked={user.site_ids.includes(site.id)}
                />
              ))}
              <SubmitButton label="שמירת ההרשאות" />
              <CancelLink href={memberHref(user.id)} />
            </FormCard>
          ) : (
            <Card>
              <p className="text-sm">
                {user.site_ids.length === 0
                  ? 'אין גישה לאף סניף.'
                  : sites.items
                      .filter((site) => user.site_ids.includes(site.id))
                      .map((site) => site.name)
                      .join(', ')}
              </p>
              <div className="mt-3">
                <LinkButton
                  href={`${memberHref(user.id)}?step=access`}
                  label="עריכת הסניפים"
                  tone="secondary"
                  size="sm"
                />
              </div>
            </Card>
          )}
        </Section>

        <Section>
          <Note>השבתת חשבון, שינוי הרשאה ואיפוס סיסמה מתבצעים על ידי ארגמן בלבד. פנו למשרד.</Note>
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
