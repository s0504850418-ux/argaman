import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  cancelTicket,
  getTicket,
  getTicketAttachmentUrl,
  listTicketAttachments,
} from '@argaman/api-client';
import { canCustomerCancelTicket } from '@argaman/business-rules';
import { ATTACHMENT_TAG_LABELS, labelFor } from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';

import {
  Card,
  CancelLink,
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
  PhotoGrid,
  Section,
  StatusBadge,
  SubmitButton,
} from '@/components/ui';
import { SurchargesSection } from '@/components/surcharges-section';
import { TicketCatalogSection } from '@/components/ticket-catalog-section';
import { currentActor } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDateLong, formatInstant, formatTime, orDash } from '@/lib/format';
import { runAction, textField, withDone, withError } from '@/lib/forms';
import { TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS } from '@/lib/labels';
import { newChangeId } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * One ticket, and the only action a customer has on it.
 *
 * The cancellation window is evaluated here with the same shared rule the
 * server enforces, so the button disappears once it has closed rather than
 * being offered and then refused. The server remains the authority, so a
 * refusal is still displayed if one comes back.
 *
 * The photos are the technician's own record of the work. A ticket cannot be
 * closed without one, so the customer paying for it should be able to see it.
 * Each link is signed per request and expires in minutes: there is no durable
 * URL anywhere in this system, because a link that outlived the permission
 * behind it would be a permission nobody could revoke.
 */

/** Enough to show the work without issuing a signed link per thumbnail forever. */
const MAX_PHOTOS = 8;

function ticketHref(id: string): string {
  return `/portal/tickets/${id}`;
}

async function cancel(formData: FormData) {
  'use server';

  const ticketId = textField(formData, 'ticket_id');
  const changeId = textField(formData, 'client_change_id');

  const failure = await runAction(async () => {
    await cancelTicket(serverApiClient(), ticketId, {
      client_change_id: changeId === '' ? null : changeId,
    });
  });

  revalidatePath(ticketHref(ticketId));

  if (failure !== null) redirect(withError(ticketHref(ticketId), failure));
  redirect(withDone(ticketHref(ticketId)));
}

export default async function PortalTicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; done?: string; step?: string }>;
}) {
  const { id } = await params;
  const { error, done, step } = await searchParams;
  const client = serverApiClient();

  try {
    const [ticket, actor] = await Promise.all([getTicket(client, id), currentActor()]);

    // A ticket with no readable photos is not a broken ticket, so a failure
    // here leaves the rest of the page intact.
    const attachments = await listTicketAttachments(client, id).catch(() => []);
    const photos = (
      await Promise.all(
        attachments
          .filter((attachment) => attachment.upload_status === 'uploaded')
          .slice(0, MAX_PHOTOS)
          .map(async (attachment) => {
            const link = await getTicketAttachmentUrl(client, id, attachment.id).catch(() => null);
            return link === null
              ? null
              : {
                  id: attachment.id,
                  url: link.url,
                  label: labelFor(ATTACHMENT_TAG_LABELS, attachment.tag),
                };
          }),
      )
    ).filter((photo) => photo !== null);

    const cancellationWindow = canCustomerCancelTicket({
      visitDate: ticket.visit_scheduled_date as IsoDate | null,
      now: new Date(),
    });
    const isTerminal =
      ticket.status === 'done' || ticket.status === 'cancelled' || ticket.status === 'incomplete';
    const canCancel = !isTerminal && cancellationWindow.ok;

    return (
      <>
        <PageHeader
          title={ticket.title}
          backHref="/portal/tickets"
          backLabel="חזרה לקריאות"
          actions={
            <StatusBadge status={ticket.status} label={TICKET_STATUS_LABELS[ticket.status]} />
          }
        />

        <FormError code={error} />
        <FormSuccess message={done === '1' ? 'הקריאה בוטלה.' : undefined} />

        <Card>
          <FieldGrid>
            <Field label="דחיפות" value={TICKET_PRIORITY_LABELS[ticket.priority]} />
            <Field label="נפתחה" value={formatInstant(ticket.created_at)} />
            {ticket.incomplete_reason !== null && (
              <Field label="סיבה" value={ticket.incomplete_reason} />
            )}
          </FieldGrid>
        </Card>

        {ticket.description !== null && ticket.description !== '' && (
          <Section title="פירוט">
            <Card>
              <p className="text-sm whitespace-pre-wrap">{ticket.description}</p>
            </Card>
          </Section>
        )}

        {/* The tier (an estimate) and the time the work actually took (§40). */}
        <TicketCatalogSection
          ticket={ticket}
          back={`/portal/tickets/${ticket.id}`}
          mayPlan={false}
        />

        {/* A surcharge waits for the account owner's approval before the work (§40). */}
        <SurchargesSection
          kind="ticket"
          sourceId={ticket.id}
          back={`/portal/tickets/${ticket.id}`}
          actor={actor}
          isOwnWork={false}
        />

        {photos.length > 0 && (
          <Section title="תמונות מהעבודה">
            <PhotoGrid photos={photos} />
          </Section>
        )}

        <Section title="הביקור המשויך">
          {ticket.visit_scheduled_date === null ? (
            <Note>הקריאה עדיין לא שויכה לביקור. המשרד ישבץ אותה לביקור הקרוב.</Note>
          ) : (
            <Card>
              <FieldGrid>
                <Field label="מועד" value={formatDateLong(ticket.visit_scheduled_date)} />
                <Field label="שעה" value={orDash(formatTime(ticket.visit_scheduled_start_time))} />
              </FieldGrid>
            </Card>
          )}
        </Section>

        <Section title="ביטול">
          {/*
           * The confirmation pattern of round 2c: the danger act opens as a
           * query-param second step, never as a form already armed on the page.
           */}
          {canCancel && step !== 'cancel' && (
            <LinkButton
              href={`${ticketHref(ticket.id)}?step=cancel`}
              label="ביטול הקריאה"
              tone="danger"
            />
          )}
          {canCancel && step === 'cancel' && (
            <FormCard
              title="ביטול הקריאה"
              description="הביטול נרשם מיד ואינו ניתן לשחזור. קריאה חדשה אפשר לפתוח בכל עת."
              action={cancel}
            >
              <HiddenField name="ticket_id" value={ticket.id} />
              <HiddenField name="client_change_id" value={newChangeId()} />
              <SubmitButton label="ביטול הקריאה" tone="danger" />
              <CancelLink href={ticketHref(ticket.id)} />
            </FormCard>
          )}
          {!canCancel &&
            (isTerminal ? (
              <Note>הקריאה הסתיימה ואינה ניתנת לביטול.</Note>
            ) : cancellationWindow.ok ? null : (
              // The window has closed. Saying so, with the reason, is more
              // useful than a button that refuses.
              <Note>{cancellationWindow.message}</Note>
            ))}
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
