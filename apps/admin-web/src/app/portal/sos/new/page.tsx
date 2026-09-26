import { redirect } from 'next/navigation';

import { createSos, listSites } from '@argaman/api-client';
import type { SiteSummary, SosSummary } from '@argaman/api-client';
import { SOS_ARRIVAL_SLA_HOURS } from '@argaman/shared-types';
import { createSosSchema } from '@argaman/shared-validation';

import {
  BlockedNotice,
  ErrorPanel,
  FormCard,
  FormError,
  HiddenField,
  Note,
  PageHeader,
  SelectField,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { runAction, textField, withError } from '@/lib/forms';
import { newChangeId } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * Raising an emergency.
 *
 * Two fields, on purpose: which branch, and what has happened. Everything else
 * about an emergency is decided by the server and is not negotiable from here.
 * The customer does not name a technician — who is sent is Argaman's decision
 * — and does not set the arrival time, because a three-hour commitment
 * measured from a moment the caller supplies is not a commitment.
 *
 * What it costs is not shown here: the hourly rate belongs to the site's
 * package, is billed in proportion to the time on site, and appears on the
 * charge (DECISIONS.md section 1).
 *
 * A site with no visit history is created rather than refused and waits for
 * the office to route it (DECISIONS.md section 3).
 */

const NEW_SOS = '/portal/sos/new';

async function raise(formData: FormData) {
  'use server';

  const parsed = createSosSchema.safeParse({
    site_id: textField(formData, 'site_id'),
    description: textField(formData, 'description'),
  });
  if (!parsed.success) redirect(withError(NEW_SOS, 'VALIDATION_FAILED'));

  const changeId = textField(formData, 'client_change_id');
  const created: { sos: SosSummary | null } = { sos: null };

  const failure = await runAction(async () => {
    created.sos = await createSos(
      serverApiClient(),
      {
        site_id: parsed.data.site_id,
        description: parsed.data.description,
        client_change_id: changeId === '' ? null : changeId,
      },
      // The same id as the idempotency key: a retry after a timeout must not
      // send a second technician to the same failure.
      changeId === '' ? {} : { idempotencyKey: changeId },
    );
  });

  if (failure !== null) redirect(withError(NEW_SOS, failure));
  if (created.sos === null) redirect(withError(NEW_SOS, 'INTERNAL_ERROR'));
  redirect(`/portal/sos/${created.sos.id}`);
}

export default async function NewSosPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;

  let sites: SiteSummary[];
  try {
    sites = (await listSites(serverApiClient(), { limit: 100 })).items;
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }

  if (sites.length === 0) {
    return (
      <>
        <PageHeader
          title="פתיחת קריאת חירום"
          backHref="/portal/sos"
          backLabel="חזרה לקריאות החירום"
        />
        <BlockedNotice
          title="לא נמצאו סניפים המשויכים לחשבון שלכם."
          detail="קריאת חירום נפתחת על סניף, ולחשבון הזה לא משויך סניף. פנו למשרד ארגמן."
        />
      </>
    );
  }

  const single = sites.length === 1 ? sites[0] : undefined;

  return (
    <>
      <PageHeader
        title="פתיחת קריאת חירום"
        backHref="/portal/sos"
        backLabel="חזרה לקריאות החירום"
      />

      <FormError code={error} />

      <FormCard
        title="מה קרה"
        description={`לאחר הפתיחה נשלחת התראה לטכנאי האחראי ולהנהלה. היעד להגעה הוא ${String(SOS_ARRIVAL_SLA_HOURS)} שעות, ומצב הקריאה יופיע בעמוד הקריאה.`}
        action={raise}
      >
        <HiddenField name="client_change_id" value={newChangeId()} />

        {single === undefined ? (
          <SelectField
            name="site_id"
            label="באיזה סניף"
            required
            options={sites.map((site) => ({ value: site.id, label: site.name }))}
          />
        ) : (
          <>
            <HiddenField name="site_id" value={single.id} />
            <Note>
              {single.name} — {single.address}
            </Note>
          </>
        )}

        <TextAreaField name="description" label="תיאור התקלה" required rows={4} />

        <SubmitButton label="פתיחת קריאת חירום" tone="danger" />
      </FormCard>
    </>
  );
}
