import Link from 'next/link';

import { ApiClientError, listTickets } from '@argaman/api-client';
import type { TicketSummary } from '@argaman/api-client';
import { TICKET_STATUSES } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import { serverApiClient } from '@/lib/api';

export const dynamic = 'force-dynamic';

const STATUS_LABELS: Readonly<Record<TicketStatus, string>> = {
  open: 'פתוחה',
  assigned_to_visit: 'משויכת לביקור',
  in_progress: 'בטיפול',
  done: 'הושלמה',
  incomplete: 'לא הושלמה',
  cancelled: 'בוטלה',
};

const PRIORITY_LABELS: Readonly<Record<string, string>> = {
  low: 'נמוכה',
  normal: 'רגילה',
  high: 'גבוהה',
  sos: 'חירום',
};

function isTicketStatus(value: string | undefined): value is TicketStatus {
  return value !== undefined && (TICKET_STATUSES as readonly string[]).includes(value);
}

export default async function TicketsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const params = await searchParams;
  const status = isTicketStatus(params.status) ? params.status : undefined;

  let tickets: TicketSummary[];
  try {
    const result = await listTickets(serverApiClient(), status ? { status } : {});
    tickets = result.items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  return (
    <section>
      <h1 className="text-2xl font-semibold tracking-tight">קריאות</h1>

      <nav className="mt-4 flex flex-wrap gap-2 text-sm">
        <FilterLink href="/tickets" label="הכל" active={status === undefined} />
        {TICKET_STATUSES.map((value) => (
          <FilterLink
            key={value}
            href={`/tickets?status=${value}`}
            label={STATUS_LABELS[value]}
            active={status === value}
          />
        ))}
      </nav>

      {tickets.length === 0 ? (
        <p className="mt-6 text-sm text-neutral-600 dark:text-neutral-400">אין קריאות להצגה.</p>
      ) : (
        <div className="mt-6 overflow-x-auto">
          <table className="w-full min-w-[40rem] border-collapse text-sm">
            <thead>
              <tr className="border-b border-neutral-200 text-start dark:border-neutral-800">
                <th className="p-2 text-start font-medium">כותרת</th>
                <th className="p-2 text-start font-medium">סטטוס</th>
                <th className="p-2 text-start font-medium">דחיפות</th>
                <th className="p-2 text-start font-medium">נפתחה</th>
              </tr>
            </thead>
            <tbody>
              {tickets.map((ticket) => (
                <tr
                  key={ticket.id}
                  className="border-b border-neutral-100 hover:bg-neutral-50 dark:border-neutral-900 dark:hover:bg-neutral-900"
                >
                  <td className="p-2">
                    <Link
                      href={`/tickets/${ticket.id}`}
                      className="text-violet-700 dark:text-violet-400"
                    >
                      {ticket.title}
                    </Link>
                  </td>
                  <td className="p-2">{STATUS_LABELS[ticket.status]}</td>
                  <td className="p-2">{PRIORITY_LABELS[ticket.priority] ?? ticket.priority}</td>
                  <td className="p-2 tabular-nums">
                    {new Date(ticket.created_at).toLocaleString('he-IL', {
                      timeZone: 'Asia/Jerusalem',
                    })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function FilterLink({ href, label, active }: { href: string; label: string; active: boolean }) {
  return (
    <Link
      href={href}
      className={
        active
          ? 'rounded-md bg-neutral-900 px-3 py-1 text-white dark:bg-neutral-100 dark:text-neutral-900'
          : 'rounded-md border border-neutral-300 px-3 py-1 dark:border-neutral-700'
      }
    >
      {label}
    </Link>
  );
}

/**
 * Shows what the API said rather than a generic failure.
 *
 * The messages are already written to be safe for an end user, and the request
 * id is what makes a support call traceable to a server log line.
 */
export function ErrorPanel({ error }: { error: unknown }) {
  const apiError = error instanceof ApiClientError ? error : null;

  return (
    <section className="rounded-md border border-red-200 bg-red-50 p-4 text-sm dark:border-red-900 dark:bg-red-950">
      <p className="font-medium text-red-800 dark:text-red-300">
        {apiError?.message ?? 'אירעה שגיאה בטעינת הנתונים.'}
      </p>
      {apiError?.requestId !== undefined && (
        <p className="mt-1 text-xs text-red-700 dark:text-red-400">
          מזהה בקשה: {apiError.requestId}
        </p>
      )}
    </section>
  );
}
