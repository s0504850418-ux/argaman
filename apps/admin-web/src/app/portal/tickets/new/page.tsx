import { redirect } from 'next/navigation';

import { createTicket, listSites } from '@argaman/api-client';
import type { SiteSummary, TicketSummary } from '@argaman/api-client';
import { sosDescriptionFromTicket } from '@argaman/client-core';
import { TICKET_PRIORITIES } from '@argaman/shared-types';
import { createTicketSchema } from '@argaman/shared-validation';

import {
  BlockedNotice,
  ErrorPanel,
  FormCard,
  FormError,
  HiddenField,
  Note,
  PageHeader,
  SelectField,
  TextAreaField,
  TextField,
} from '@/components/ui';
import { TicketWhenField, TicketWhenSubmit } from '@/components/ticket-when-field';
import { serverApiClient } from '@/lib/api';
import { optionalTextField, runAction, textField, withError } from '@/lib/forms';
import { TICKET_PRIORITY_LABELS } from '@/lib/labels';
import { newChangeId } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * Opening a ticket.
 *
 * The form validates with `createTicketSchema` — the same schema the server
 * validates with — so a field this form accepts is never rejected on submit,
 * and tightening the rule tightens both halves at once.
 *
 * The visit is not chosen here. A ticket attaches to the site's next scheduled
 * visit server-side, because asking a customer to pick one from a list is a
 * worse experience than letting the office move it later.
 *
 * "מתי" (owner instruction, round 2a item 2): "בביקור הקרוב" is this ticket;
 * "היום — קריאת חירום" opens no ticket and goes on to the emergency form with
 * what was typed, where the fee and the arrival commitment come before sending.
 */

const NEW_TICKET = '/portal/tickets/new';

async function openTicket(formData: FormData) {
  'use server';

  const parsed = createTicketSchema.safeParse({
    site_id: textField(formData, 'site_id'),
    title: textField(formData, 'title'),
    description: optionalTextField(formData, 'description') ?? undefined,
    priority: textField(formData, 'priority'),
  });
  if (!parsed.success) redirect(withError(NEW_TICKET, 'VALIDATION_FAILED'));

  if (textField(formData, 'when') === 'emergency') {
    const query = new URLSearchParams({
      site_id: parsed.data.site_id,
      description: sosDescriptionFromTicket(parsed.data.title, parsed.data.description ?? ''),
    });
    redirect(`/portal/sos/new?${query.toString()}`);
  }

  const changeId = textField(formData, 'client_change_id');
  const created: { ticket: TicketSummary | null } = { ticket: null };

  const failure = await runAction(async () => {
    created.ticket = await createTicket(serverApiClient(), {
      site_id: parsed.data.site_id,
      title: parsed.data.title,
      description: parsed.data.description,
      priority: parsed.data.priority,
      // The id rendered into the form. A resubmission carries the same one, so
      // the server sees a retry rather than a second ticket.
      client_change_id: changeId === '' ? null : changeId,
    });
  });

  if (failure !== null) redirect(withError(NEW_TICKET, failure));
  if (created.ticket === null) redirect(withError(NEW_TICKET, 'INTERNAL_ERROR'));
  // A redirect rather than a "back": returning to a submitted form invites a
  // second submission of a ticket that already exists.
  redirect(`/portal/tickets/${created.ticket.id}`);
}

export default async function NewTicketPage({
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
        <PageHeader title="פתיחת קריאה" backHref="/portal/tickets" backLabel="חזרה לקריאות" />
        <BlockedNotice
          title="לא נמצאו סניפים המשויכים לחשבון שלכם."
          detail="קריאה נפתחת על סניף, ולחשבון הזה לא משויך סניף. פנו למשרד ארגמן."
        />
      </>
    );
  }

  const single = sites.length === 1 ? sites[0] : undefined;

  return (
    <>
      <PageHeader title="פתיחת קריאה" backHref="/portal/tickets" backLabel="חזרה לקריאות" />

      <FormError code={error} />

      <FormCard
        title="במה מדובר"
        description="הקריאה תשויך לביקור הקרוב בסניף. לתקלה שאינה יכולה להמתין פתחו קריאת חירום."
        action={openTicket}
      >
        <HiddenField name="client_change_id" value={newChangeId()} />
        <div className="group space-y-3">
          {single === undefined ? (
            <SelectField
              name="site_id"
              label="סניף"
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

          <TextField
            name="title"
            label="נושא הקריאה"
            required
            placeholder="לדוגמה: תקלה במקרר"
            hint="עד 200 תווים"
          />
          <TextAreaField name="description" label="תיאור (לא חובה)" rows={4} />
          <SelectField
            name="priority"
            label="דחיפות"
            defaultValue="normal"
            options={TICKET_PRIORITIES.filter((value) => value !== 'sos').map((value) => ({
              value,
              label: TICKET_PRIORITY_LABELS[value],
            }))}
          />
          {/* SOS is not a priority a customer sets on a ticket: it is a separate
            request with its own arrival commitment, opened from its own flow. */}
          <TicketWhenField />
          <TicketWhenSubmit label="פתיחת הקריאה" />
        </div>
      </FormCard>
    </>
  );
}
