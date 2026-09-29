import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { listVisits, resolveVisitChangeRequest } from '@argaman/api-client';
import type { VisitSummary } from '@argaman/api-client';

import {
  CancelLink,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  Note,
  PageHeader,
  Section,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import { VisitChangeRequestsTable } from '@/components/visit-change-requests';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDateLong } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * "בקשות לשינוי מועד" — every future visit a customer asked to move (owner
 * instruction, round 2a item 8, 2026-09-29). The full list behind the
 * dashboard's block and the owner's "needs attention" row.
 *
 * A request moves nothing: the visit keeps its date until somebody acts on
 * it. Since round 2b item 8 each row also carries "טופל" — a query-param
 * second step confirming the mark with an optional note the customer is
 * shown — and a marked request leaves this list, the dashboard block and the
 * owner's attention row.
 */

/** The server's page ceiling; these are requests, not the calendar. */
const PAGE_LIMIT = 200;

const PAGE_PATH = '/scheduling/change-requests';

async function resolveChange(formData: FormData) {
  'use server';

  const visitId = textField(formData, 'visit_id');

  const failure = await runAction(async () => {
    await resolveVisitChangeRequest(serverApiClient(), visitId, {
      note: optionalTextField(formData, 'note'),
    });
  });

  revalidatePath(PAGE_PATH);

  if (failure !== null) redirect(withError(PAGE_PATH, failure));
  redirect(withDone(PAGE_PATH));
}

export default async function ChangeRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string; resolve?: string }>;
}) {
  const { error, done, resolve } = await searchParams;
  const actor = await currentActor();
  // The same authority the API holds the mark to: owner_admin and office_staff.
  const mayResolve = hasRole(actor, ['owner_admin', 'office_staff']);

  let visits: VisitSummary[];
  try {
    visits = (await listVisits(serverApiClient(), { change_requested: true, limit: PAGE_LIMIT }))
      .items;
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }

  const resolving = mayResolve ? visits.find((visit) => visit.id === resolve) : undefined;

  return (
    <>
      <PageHeader
        title="בקשות לשינוי מועד"
        description="ביקורים עתידיים שהלקוח ביקש להזיז, הקרוב ראשון."
        backHref="/scheduling"
        backLabel="חזרה ללוח הביקורים"
      />

      <FormError code={error} />
      <FormSuccess message={done === '1' ? 'הבקשה סומנה כטופלה.' : undefined} />

      {resolving !== undefined && (
        <Section>
          <FormCard
            title={`סימון הבקשה כטופלה — ${resolving.site_name} · ${formatDateLong(resolving.scheduled_date)}`}
            description="הבקשה תרד מהרשימה, והלקוח יראה באזור האישי שהמשרד טיפל בה. ההערה, אם תיכתב, תוצג ללקוח."
            action={resolveChange}
          >
            <HiddenField name="visit_id" value={resolving.id} />
            <TextAreaField name="note" label="הערה ללקוח (לא חובה)" rows={2} />
            <SubmitButton label="טופל" />
            <CancelLink href={PAGE_PATH} />
          </FormCard>
        </Section>
      )}

      <VisitChangeRequestsTable
        visits={visits}
        empty="אין בקשות פתוחות לשינוי מועד."
        {...(mayResolve
          ? { resolveHref: (visit: VisitSummary) => `${PAGE_PATH}?resolve=${visit.id}` }
          : {})}
      />

      <Section>
        <Note>
          הבקשה אינה מזיזה את הביקור. היא יורדת מהרשימה כשמסמנים אותה כטופלה, כשהביקור מבוטל או
          מתקיים, כשהלקוח מאשר בכל זאת את המועד, או כשהמועד עובר.
        </Note>
      </Section>
    </>
  );
}
