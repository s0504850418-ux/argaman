import { GroupHeading } from '@/components/entity-ui';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  listNotifications,
  listOverages,
  listPortalDocuments,
  listSites,
  listTickets,
  listVisits,
  respondToVisit,
} from '@argaman/api-client';
import type { PortalDocument, SiteSummary, TicketSummary, VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import {
  foldedLineLabel,
  groupTicketsForPortal,
  HOME_DOCUMENTS_SHOWN,
  isAccountOwner,
  portalDocumentHref,
  visitAnswerOptions,
  visitAnswerSummary,
  visitResolutionSummary,
} from '@argaman/client-core';

import {
  ActionRow,
  Card,
  CardGrid,
  CancelLink,
  DataTable,
  DateField,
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
  RowLink,
  Section,
  Stat,
  StatusBadge,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatDateLong, formatInstant, formatMoney, formatTime } from '@/lib/format';
import { optionalTextField, runAction, textField, withError } from '@/lib/forms';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS } from '@/lib/labels';
import { PORTAL, currentCustomer, newChangeId } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * The customer's home: what is coming, what is open, what is waiting.
 *
 * Every read is scoped server-side to the sites this customer user may reach,
 * so nothing here filters by site: asking for "my tickets" and receiving only
 * mine is a property of the API, not of this page.
 *
 * The counts are read together and fail independently. A site employee has no
 * approval queue at all, and an account owner whose approvals request fails
 * should still see their visits — one refused read must not blank the page.
 *
 * Round 2a item 8 (owner instruction, 2026-09-29): the next visit has a card
 * of its own with "אישור" and "שינוי מועד", each a second step on this page
 * (`?respond=confirm`, `?respond=change`) rather than a click that sends at
 * once; "מסמכים אחרונים" stands where the recent tickets stood, and the
 * tickets move to the row below it.
 */

type Respond = 'confirm' | 'change';

async function respond(formData: FormData) {
  'use server';

  const visitId = textField(formData, 'visit_id');
  const action = textField(formData, 'action') === 'request_change' ? 'request_change' : 'confirm';
  const changeId = textField(formData, 'client_change_id');

  const failure = await runAction(async () => {
    await respondToVisit(serverApiClient(), visitId, {
      action,
      ...(action === 'request_change'
        ? {
            requested_date: optionalTextField(formData, 'requested_date'),
            note: optionalTextField(formData, 'note'),
          }
        : {}),
      client_change_id: changeId === '' ? null : changeId,
    });
  });

  revalidatePath(PORTAL);

  if (failure !== null) {
    redirect(
      withError(`${PORTAL}?respond=${action === 'confirm' ? 'confirm' : 'change'}`, failure),
    );
  }
  redirect(`${PORTAL}?answered=${action}`);
}

export default async function PortalHomePage({
  searchParams,
}: {
  searchParams: Promise<{ respond?: string; answered?: string; error?: string }>;
}) {
  const query = await searchParams;
  const customer = await currentCustomer();
  if (customer === null) return null;

  const mayApprove = isAccountOwner(customer);
  const client = serverApiClient();
  const today = businessDate(new Date());
  const horizon = addDaysToIsoDate(today, 30);
  const respondStep: Respond | null =
    query.respond === 'confirm' || query.respond === 'change' ? query.respond : null;

  let visits: VisitSummary[];
  let tickets: TicketSummary[];
  let documents: PortalDocument[] | null;
  let homeSites: SiteSummary[] = [];
  let unread: number;
  let waiting: number;

  try {
    const [visitPage, ticketPage, documentPage, inbox, approvals, sitePage] = await Promise.all([
      listVisits(client, { from: today, to: horizon, status: 'scheduled', limit: 5 }),
      listTickets(client, { limit: 5 }),
      // Its own failure costs its own section, not the page.
      listPortalDocuments(client, { limit: HOME_DOCUMENTS_SHOWN }).catch(() => null),
      listNotifications(client, { limit: 1 }).catch(() => null),
      mayApprove
        ? listOverages(client, { status: 'pending_customer_approval', limit: 50 }).catch(() => null)
        : Promise.resolve(null),
      // The branch names for the grouped defects (findings 10-11).
      listSites(client, { limit: 200 }).catch(() => null),
    ]);
    homeSites = sitePage?.items ?? [];
    visits = visitPage.items;
    tickets = ticketPage.items;
    documents = documentPage?.items ?? null;
    unread = inbox?.unread_count ?? 0;
    waiting = approvals?.items.length ?? 0;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const visitColumns: readonly Column<VisitSummary>[] = [
    { header: 'סניף', cell: (visit) => visit.site_name },
    { header: 'מועד', cell: (visit) => formatDateLong(visit.scheduled_date) },
    { header: 'שעה', cell: (visit) => formatTime(visit.scheduled_start_time) },
    {
      header: 'סטטוס',
      cell: (visit) => (
        <StatusBadge status={visit.status} label={VISIT_STATUS_LABELS[visit.status]} />
      ),
    },
  ];

  const documentColumns: readonly Column<PortalDocument>[] = [
    { header: 'תאריך', cell: (document) => formatDate(document.date) },
    {
      header: 'מסמך',
      cell: (document) => {
        const href = portalDocumentHref(document);
        return href === null ? document.title : <RowLink href={href} label={document.title} />;
      },
    },
    { header: 'סניף', cell: (document) => document.site_name },
    {
      header: 'סכום',
      cell: (document) => (document.amount === undefined ? '—' : formatMoney(document.amount)),
      numeric: true,
    },
  ];

  const siteNames = new Map(homeSites.map((site) => [site.id, site.name]));
  const multiSite = homeSites.length > 1;
  const ticketSections = groupTicketsForPortal(tickets, siteNames, today);

  const ticketColumns: readonly Column<TicketSummary>[] = [
    {
      header: 'נושא',
      cell: (ticket) => <RowLink href={`/portal/tickets/${ticket.id}`} label={ticket.title} />,
    },
    {
      header: 'סטטוס',
      cell: (ticket) => (
        <StatusBadge status={ticket.status} label={TICKET_STATUS_LABELS[ticket.status]} />
      ),
    },
    { header: 'נפתחה', cell: (ticket) => formatInstant(ticket.created_at) },
  ];

  return (
    <>
      <PageHeader
        title={`שלום ${customer.full_name}`}
        {...(customer.customer_name === null ? {} : { description: customer.customer_name })}
        actions={
          <>
            <LinkButton href="/portal/tickets/new" label="פתיחת תקלה חדשה" />
            <LinkButton href="/portal/sos/new" label="קריאת חירום" tone="danger" />
          </>
        }
      />

      <CardGrid>
        <Stat label="הודעות שלא נקראו" value={String(unread)} href="/portal/notifications" />
        {mayApprove && (
          <Stat
            label="בקשות לתוספת זמן שממתינות לכם"
            value={String(waiting)}
            href="/portal/approvals"
          />
        )}
      </CardGrid>

      <NextVisit
        visit={visits[0] ?? null}
        step={respondStep}
        answered={query.answered}
        error={query.error}
      />

      <Section
        title="הביקורים הקרובים"
        actions={<RowLink href="/portal/visits" label="כל הביקורים" />}
      >
        <DataTable
          columns={visitColumns}
          rows={visits}
          rowKey={(visit) => visit.id}
          empty="אין ביקורים מתוכננים בחודש הקרוב."
        />
      </Section>

      <Section title="מסמכים אחרונים" actions={<RowLink href="/portal/documents" label="הכול" />}>
        {documents === null ? (
          <Note>לא ניתן לטעון את המסמכים כרגע. נסו שוב בעוד רגע.</Note>
        ) : (
          <DataTable
            columns={documentColumns}
            rows={documents}
            rowKey={(document) => `${document.kind}-${document.id}`}
            empty={
              mayApprove
                ? 'דוחות ביקור, חיובים ותשלומים יופיעו כאן.'
                : 'דוחות ביקור יופיעו כאן אחרי הביקור הראשון.'
            }
          />
        )}
      </Section>

      <Section
        title="התקלות האחרונות"
        actions={<RowLink href="/portal/tickets" label="כל התקלות" />}
      >
        {/* Findings 10-11: split by branch, and defects of the same
            upcoming visit fold into one "ביקור קרוב" item. */}
        {ticketSections.length === 0 ? (
          <p className="text-sm text-muted">עדיין לא נפתחו תקלות.</p>
        ) : (
          ticketSections.map((section) => (
            <div key={section.siteId} className="mb-3">
              {multiSite && <GroupHeading title={section.siteName} level="site" />}
              {section.upcoming.map((group) => (
                <details
                  key={group.visitId}
                  className="mb-2 rounded-md border border-line bg-white"
                >
                  <summary className="flex min-h-[44px] cursor-pointer list-none flex-col justify-center gap-0.5 px-3.5 py-2 hover:bg-base [&::-webkit-details-marker]:hidden">
                    <span className="font-heading text-sm font-bold text-ink">
                      {`ביקור קרוב · ${formatDate(group.date)}`}
                    </span>
                    <span className="text-xs text-muted">
                      {group.lines.map(foldedLineLabel).join(' · ')}
                    </span>
                  </summary>
                  <ul className="space-y-1 border-t border-line p-2">
                    {group.tickets.map((ticket) => (
                      <li
                        key={ticket.id}
                        className="flex items-center justify-between gap-3 px-2 py-1"
                      >
                        <RowLink href={`/portal/tickets/${ticket.id}`} label={ticket.title} />
                        <StatusBadge
                          status={ticket.status}
                          label={TICKET_STATUS_LABELS[ticket.status]}
                        />
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
              {section.rest.length > 0 && (
                <DataTable
                  columns={ticketColumns}
                  rows={section.rest}
                  rowKey={(ticket) => ticket.id}
                  empty=""
                />
              )}
            </div>
          ))
        )}
      </Section>

      {!mayApprove && (
        <Section>
          <Note>חיובים, מסלול ואישור תוספות זמן פתוחים לבעל החשבון הראשי בארגון שלכם.</Note>
        </Section>
      )}
    </>
  );
}

/**
 * "הביקור הבא": the first scheduled visit, where it is, the way there, the
 * customer's answer so far, and the two answers they may give.
 *
 * What is offered follows the API's own rules (`visitAnswerOptions`): no
 * "אישור" once confirmed, and no "שינוי מועד" inside the last week — the
 * owner's sentence stands in its place. A refusal that comes back anyway is
 * shown above the card.
 */
function NextVisit({
  visit,
  step,
  answered,
  error,
}: {
  visit: VisitSummary | null;
  step: Respond | null;
  answered: string | undefined;
  error: string | undefined;
}) {
  if (visit === null) {
    return (
      <Section title="הביקור הבא">
        <Note>אין ביקור מתוכנן בחודש הקרוב. נעדכן ברגע שייקבע מועד.</Note>
      </Section>
    );
  }

  const options = visitAnswerOptions(visit, new Date());
  const response = visit.customer_response ?? null;
  const showConfirm = step === 'confirm' && options.mayConfirm;
  const showChange = step === 'change' && options.mayRequestChange;

  return (
    <Section title="הביקור הבא">
      <FormError code={error} />
      <FormSuccess
        message={
          answered === 'confirm'
            ? 'תודה, האישור נשלח.'
            : answered === 'request_change'
              ? 'הבקשה נשלחה למשרד. המועד הנוכחי נשאר בתוקף עד שהמשרד יחזור אליכם.'
              : undefined
        }
      />

      <Card variant="accent">
        <FieldGrid>
          <Field label="סניף" value={visit.site_name} />
          <Field label="מועד" value={formatDateLong(visit.scheduled_date)} />
          <Field label="שעה" value={formatTime(visit.scheduled_start_time)} />
          {/* The address alone (finding 12, 2026-10-01): the customer
              knows where their own branch is; navigation stays with the
              technician and the office. */}
          <Field label="כתובת" value={visit.site_address} />
        </FieldGrid>

        {response !== null && (
          <p className="mt-3 text-sm text-body">
            {visitAnswerSummary(response, 'customer', formatDate)}
            {response.note === null ? '' : ` הערה: ${response.note}`}
          </p>
        )}
        {/* "המשרד טיפל בבקשה" — the office marked the request handled (round 2b item 8). */}
        {response?.resolution != null && (
          <p className="mt-1 text-sm font-semibold text-body">
            {visitResolutionSummary(response.resolution, 'customer')}
          </p>
        )}

        {(options.mayConfirm || options.mayRequestChange) && !showConfirm && !showChange && (
          <div className="mt-3">
            <ActionRow>
              {options.mayConfirm && (
                <LinkButton href={`${PORTAL}?respond=confirm`} label="אישור" size="sm" />
              )}
              {options.mayRequestChange && (
                <LinkButton
                  href={`${PORTAL}?respond=change`}
                  label="שינוי מועד"
                  tone="secondary"
                  size="sm"
                />
              )}
            </ActionRow>
          </div>
        )}

        {options.changeClosedMessage !== null && (
          <div className="mt-3">
            <Note>{options.changeClosedMessage}</Note>
          </div>
        )}
      </Card>

      {showConfirm && (
        <div className="mt-3">
          <FormCard
            title="אישור הביקור"
            description={`לאשר שהביקור ב${formatDateLong(visit.scheduled_date)} בשעה ${formatTime(visit.scheduled_start_time)} מתאים לכם?`}
            action={respond}
          >
            <HiddenField name="visit_id" value={visit.id} />
            <HiddenField name="action" value="confirm" />
            <HiddenField name="client_change_id" value={newChangeId()} />
            <SubmitButton label="אישור הביקור" />
            <CancelLink href={PORTAL} />
          </FormCard>
        </div>
      )}

      {showChange && (
        <div className="mt-3">
          <FormCard
            title="בקשה לשינוי מועד"
            description="הבקשה תגיע למשרד, שיחזור אליכם לתיאום. עד אז המועד הנוכחי נשאר בתוקף."
            action={respond}
          >
            <HiddenField name="visit_id" value={visit.id} />
            <HiddenField name="action" value="request_change" />
            <HiddenField name="client_change_id" value={newChangeId()} />
            <DateField
              name="requested_date"
              label="תאריך מבוקש (לא חובה)"
              min={addDaysToIsoDate(businessDate(new Date()), 1)}
            />
            <TextAreaField name="note" label="הערה (לא חובה)" rows={2} />
            <SubmitButton label="שליחת הבקשה" />
            <CancelLink href={PORTAL} />
          </FormCard>
        </div>
      )}
    </Section>
  );
}
