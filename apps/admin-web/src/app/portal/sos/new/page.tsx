import { redirect } from 'next/navigation';

import { createSos, getSosArrivalCommitment, listSites } from '@argaman/api-client';
import type { SiteSummary, SosArrivalCommitment, SosSummary } from '@argaman/api-client';
import { createSosSchema } from '@argaman/shared-validation';

import {
  BlockedNotice,
  ErrorPanel,
  FormCard,
  FormError,
  HiddenField,
  Note,
  PageHeader,
  RowLink,
  SelectField,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import { SosCommitmentNotice } from '@/components/sos-commitment-notice';
import { SosFeeNotice } from '@/components/sos-fee-notice';
import { currentActor } from '@/lib/actor';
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
 * What it costs is shown before sending (owner instruction, round 2a item 2,
 * 2026-09-29): the call-out fee of the site's plan, to those allowed to read
 * the plan — a site employee is told a fee applies, without the figure
 * (`SosFeeNotice`). It is billed from arrival to departure and appears on the
 * charge (DECISIONS.md section 32).
 *
 * What it promises **is** shown, before sending (section 38): the date and hour
 * the three hours start and end, computed by the server for that site now.
 * With more than one site the branch is chosen first, then the commitment is
 * shown with the form — the web has no client script to recompute it live.
 *
 * A site with no visit history is created rather than refused and waits for
 * the office to route it (DECISIONS.md section 3).
 */

const NEW_SOS = '/portal/sos/new';

async function raise(formData: FormData) {
  'use server';

  const reason = textField(formData, 'sos_trigger_reason_id');
  const parsed = createSosSchema.safeParse({
    site_id: textField(formData, 'site_id'),
    description: textField(formData, 'description'),
    sos_trigger_reason_id: reason === '' ? null : reason,
  });
  const back = `${NEW_SOS}?site_id=${textField(formData, 'site_id')}`;
  if (!parsed.success) redirect(withError(back, 'VALIDATION_FAILED'));

  const changeId = textField(formData, 'client_change_id');
  const created: { sos: SosSummary | null } = { sos: null };

  const failure = await runAction(async () => {
    created.sos = await createSos(
      serverApiClient(),
      {
        site_id: parsed.data.site_id,
        description: parsed.data.description,
        sos_trigger_reason_id: parsed.data.sos_trigger_reason_id ?? null,
        client_change_id: changeId === '' ? null : changeId,
      },
      // The same id as the idempotency key: a retry after a timeout must not
      // send a second technician to the same failure.
      changeId === '' ? {} : { idempotencyKey: changeId },
    );
  });

  if (failure !== null) redirect(withError(back, failure));
  if (created.sos === null) redirect(withError(back, 'INTERNAL_ERROR'));
  redirect(`/portal/sos/${created.sos.id}`);
}

export default async function NewSosPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; site_id?: string; description?: string }>;
}) {
  const { error, site_id: siteParam, description } = await searchParams;
  const actor = await currentActor();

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
  const chosen = single ?? sites.find((site) => site.id === siteParam);

  // The commitment for the chosen branch, now — before anything is sent.
  let preview: SosArrivalCommitment | null = null;
  if (chosen !== undefined) {
    preview = await getSosArrivalCommitment(serverApiClient(), chosen.id).catch(() => null);
  }

  return (
    <>
      <PageHeader
        title="פתיחת קריאת חירום"
        backHref="/portal/sos"
        backLabel="חזרה לקריאות החירום"
      />

      <FormError code={error} />

      {chosen === undefined ? (
        <form
          method="get"
          action={NEW_SOS}
          className="space-y-3 rounded-lg border border-line bg-white p-4"
        >
          <h2 className="text-sm font-semibold">באיזה סניף</h2>
          <p className="text-xs text-muted">בחרו את הסניף, ונציג את יעד ההגעה לפני שליחת הקריאה.</p>
          {description !== undefined && (
            <input type="hidden" name="description" value={description} />
          )}
          <SelectField
            name="site_id"
            label="באיזה סניף"
            required
            options={sites.map((site) => ({ value: site.id, label: site.name }))}
          />
          <SubmitButton label="המשך" />
        </form>
      ) : (
        <FormCard
          title="מה קרה"
          description="לאחר הפתיחה נשלחת התראה לטכנאי האחראי ולהנהלה, ומצב הקריאה יופיע בעמוד הקריאה."
          action={raise}
        >
          {preview !== null && <SosCommitmentNotice preview={preview} />}
          {actor !== null && <SosFeeNotice siteId={chosen.id} actor={actor} />}
          <HiddenField name="client_change_id" value={newChangeId()} />
          <HiddenField name="site_id" value={chosen.id} />
          <Note>
            {chosen.name} — {chosen.address}
          </Note>
          {single === undefined && <RowLink href={NEW_SOS} label="סניף אחר" />}

          {(preview?.reasons ?? []).length > 0 && (
            <SelectField
              name="sos_trigger_reason_id"
              label="מה קרה בקצרה (לא חובה)"
              options={[
                { value: '', label: 'לא צוין' },
                ...(preview?.reasons ?? []).map((reason) => ({
                  value: reason.id,
                  label: reason.name,
                })),
              ]}
            />
          )}

          <TextAreaField
            name="description"
            label="תיאור התקלה"
            required
            rows={4}
            {...(description === undefined ? {} : { defaultValue: description })}
          />

          <SubmitButton label="פתיחת קריאת חירום" tone="danger" />
        </FormCard>
      )}
    </>
  );
}
