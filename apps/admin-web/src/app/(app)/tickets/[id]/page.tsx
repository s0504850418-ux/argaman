import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  ApiClientError,
  assignVisit,
  getTicket,
  listEmployees,
  listTicketAttachments,
  listVisits,
} from '@argaman/api-client';
import type { EmployeeSummary, TicketAttachmentSummary, VisitSummary } from '@argaman/api-client';

import { serverApiClient } from '@/lib/api';
import { ErrorPanel } from '../page';

export const dynamic = 'force-dynamic';

const STATUS_LABELS: Readonly<Record<string, string>> = {
  open: 'פתוחה',
  assigned_to_visit: 'משויכת לביקור',
  in_progress: 'בטיפול',
  done: 'הושלמה',
  incomplete: 'לא הושלמה',
  cancelled: 'בוטלה',
};

/**
 * Assigns technicians to the ticket's visit.
 *
 * The API takes the full set rather than a delta, so the form submits every
 * checked technician and a removal is expressed by absence. That also makes a
 * resubmitted form idempotent instead of adding a second assignment.
 */
/**
 * Reads a text field from a form submission.
 *
 * A form entry is a string or a File, and a File stringifies to nothing
 * useful, so a non-string is treated as absent rather than coerced.
 */
function textField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

async function assign(formData: FormData) {
  'use server';

  const visitId = textField(formData, 'visit_id');
  const ticketId = textField(formData, 'ticket_id');
  const employeeIds = formData
    .getAll('employee_id')
    .filter((value): value is string => typeof value === 'string' && value !== '');

  if (visitId === '' || employeeIds.length === 0) {
    redirect(`/tickets/${ticketId}?assign_error=no_technician`);
  }

  let failure: string | null = null;
  try {
    await assignVisit(serverApiClient(), visitId, {
      assignments: employeeIds.map((employee_id) => ({ employee_id, role_on_visit: 'primary' })),
    });
  } catch (error) {
    // The API's own message is already safe to show, but the code is what the
    // page branches on; the message travels via the request id in the log.
    failure = error instanceof ApiClientError ? error.code : 'INTERNAL_ERROR';
  }

  if (failure !== null) {
    redirect(`/tickets/${ticketId}?assign_error=${encodeURIComponent(failure)}`);
  }

  revalidatePath(`/tickets/${ticketId}`);
}

export default async function TicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ assign_error?: string }>;
}) {
  const { id } = await params;
  const { assign_error: assignError } = await searchParams;
  const client = serverApiClient();

  try {
    const ticket = await getTicket(client, id);

    const [attachments, visits, technicians] = await Promise.all([
      listTicketAttachments(client, id),
      ticket.visit_id === null
        ? Promise.resolve({ items: [] as VisitSummary[] })
        : listVisits(client, { site_id: ticket.site_id }),
      listEmployees(client, { role: 'technician' }),
    ]);

    const visit = visits.items.find((candidate) => candidate.id === ticket.visit_id) ?? null;

    return (
      <section className="max-w-3xl space-y-6">
        <div>
          <Link href="/tickets" className="text-sm text-violet-700 dark:text-violet-400">
            חזרה לרשימת הקריאות
          </Link>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight">{ticket.title}</h1>
        </div>

        <dl className="grid grid-cols-2 gap-3 text-sm">
          <Field label="סטטוס" value={STATUS_LABELS[ticket.status] ?? ticket.status} />
          <Field label="דחיפות" value={ticket.priority} />
          <Field
            label="נפתחה"
            value={new Date(ticket.created_at).toLocaleString('he-IL', {
              timeZone: 'Asia/Jerusalem',
            })}
          />
          <Field label="גרסה" value={String(ticket.version)} />
          {ticket.incomplete_reason !== null && (
            <Field label="סיבת אי-השלמה" value={ticket.incomplete_reason} />
          )}
        </dl>

        {ticket.description !== null && (
          <p className="whitespace-pre-wrap text-sm text-neutral-700 dark:text-neutral-300">
            {ticket.description}
          </p>
        )}

        <Attachments attachments={attachments} />

        {visit === null ? (
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            הקריאה אינה משויכת לביקור.
          </p>
        ) : (
          <AssignForm
            ticketId={ticket.id}
            visit={visit}
            technicians={technicians}
            error={assignError}
          />
        )}
      </section>
    );
  } catch (error) {
    return <ErrorPanel error={error} />;
  }
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-neutral-500 dark:text-neutral-400">{label}</dt>
      <dd className="mt-0.5">{value}</dd>
    </div>
  );
}

function Attachments({ attachments }: { attachments: TicketAttachmentSummary[] }) {
  if (attachments.length === 0) {
    return <p className="text-sm text-neutral-600 dark:text-neutral-400">אין קבצים מצורפים.</p>;
  }

  return (
    <div>
      <h2 className="text-sm font-medium">קבצים מצורפים</h2>
      <ul className="mt-2 space-y-1 text-sm">
        {attachments.map((attachment) => (
          <li key={attachment.id} className="flex gap-2">
            <span>{attachment.tag}</span>
            <span className="text-neutral-500">{attachment.file_type}</span>
            <span
              className={
                attachment.upload_status === 'uploaded'
                  ? 'text-green-700 dark:text-green-400'
                  : 'text-amber-700 dark:text-amber-400'
              }
            >
              {attachment.upload_status === 'uploaded' ? 'הועלה' : 'ממתין להעלאה'}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AssignForm({
  ticketId,
  visit,
  technicians,
  error,
}: {
  ticketId: string;
  visit: VisitSummary;
  technicians: EmployeeSummary[];
  error: string | undefined;
}) {
  return (
    <form
      action={assign}
      className="space-y-3 rounded-md border border-neutral-200 p-4 dark:border-neutral-800"
    >
      <h2 className="text-sm font-medium">
        שיבוץ טכנאים לביקור ב־{visit.scheduled_date} ({visit.site_name})
      </h2>

      <input type="hidden" name="ticket_id" value={ticketId} />
      <input type="hidden" name="visit_id" value={visit.id} />

      {error !== undefined && (
        <p className="rounded-md bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {error === 'no_technician' ? 'יש לבחור לפחות טכנאי אחד.' : 'השיבוץ נכשל.'}
        </p>
      )}

      {technicians.length === 0 ? (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">אין טכנאים פעילים.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {technicians.map((technician) => (
            <li key={technician.id}>
              <label className="flex items-center gap-2">
                <input type="checkbox" name="employee_id" value={technician.id} />
                <span>{technician.full_name}</span>
              </label>
            </li>
          ))}
        </ul>
      )}

      <button
        type="submit"
        className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
      >
        שבץ
      </button>
    </form>
  );
}
