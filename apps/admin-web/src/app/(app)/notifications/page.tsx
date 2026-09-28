import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  listNotifications,
  markNotificationRead,
  markNotificationsRead,
} from '@argaman/api-client';
import type { NotificationSummary } from '@argaman/api-client';

import {
  Badge,
  Card,
  DataTable,
  ErrorPanel,
  Field,
  FieldGrid,
  FilterTabs,
  FormError,
  FormSuccess,
  HiddenField,
  PageHeader,
  RowLink,
  Section,
  SubmitButton,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import { multiField, runAction, textField, withDone, withError } from '@/lib/forms';
import { EVENT_TYPE_LABELS, NOTIFICATION_CHANNEL_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The in-app inbox of whoever is signed in.
 *
 * There is no role gate on this screen and there should not be one: the API
 * takes the recipient from the authenticated actor and refuses to accept one
 * as a parameter, so every role — management down to a technician — sees their
 * own inbox and nobody else's. Somebody else's notification reads as a
 * notification that does not exist, at the route and again in RLS.
 */

/** The API's own default page size. Sent explicitly so the cursor link below is predictable. */
const PAGE_SIZE = 50;

/**
 * Builds a link to the inbox.
 *
 * `unread_only` is sent *only* when it is true. The query schema coerces with
 * `Boolean(string)`, which makes the string `"false"` coerce to true — so an
 * "all" tab that spelled its filter out would silently be an "unread" tab.
 */
function inboxHref(unreadOnly: boolean, cursor: string | null): string {
  const query = new URLSearchParams();
  if (unreadOnly) query.set('unread', '1');
  if (cursor !== null) query.set('cursor', cursor);
  const text = query.toString();
  return text === '' ? '/notifications' : `/notifications?${text}`;
}

/**
 * Marks one notification read.
 *
 * `read_at` is stamped once and never moves — the API coalesces it — so a
 * double submit is harmless and returns the first read time rather than
 * rewriting it. The form carries its own return address because a server
 * action cannot hand a value back to a server-rendered page, and landing back
 * on the plain inbox would lose the tab and the page position.
 */
async function markRead(formData: FormData) {
  'use server';

  const id = textField(formData, 'notification_id');
  const back = textField(formData, 'back');

  const failure = await runAction(async () => {
    await markNotificationRead(serverApiClient(), id);
  });

  revalidatePath('/notifications');

  if (failure !== null) redirect(withError(back, failure));
  redirect(withDone(back));
}

/**
 * Marks several read at once (owner instruction 7ד, 2026-09-24): the rows
 * ticked, or every unread notification. The ticks live in the table, tied to
 * this form by the HTML `form` attribute, which is how a plain server-rendered
 * table can carry a selection with no client code.
 */
async function markMany(formData: FormData) {
  'use server';

  const back = textField(formData, 'back');
  const all = textField(formData, 'mode') === 'all';
  const ids = multiField(formData, 'ids');

  if (!all && ids.length === 0) redirect(withError(back, 'VALIDATION_FAILED'));

  let marked = 0;
  const failure = await runAction(async () => {
    const result = await markNotificationsRead(
      serverApiClient(),
      all ? { all_unread: true } : { ids },
    );
    marked = result.marked;
  });

  revalidatePath('/notifications');

  if (failure !== null) redirect(withError(back, failure));
  const separator = back.includes('?') ? '&' : '?';
  redirect(`${back}${separator}marked=${String(marked)}`);
}

const BULK_FORM = 'bulk-read';

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{
    unread?: string;
    cursor?: string;
    error?: string;
    done?: string;
    marked?: string;
  }>;
}) {
  const { unread, cursor, error, done, marked } = await searchParams;
  const unreadOnly = unread === '1';
  const client = serverApiClient();
  // The test destination is management's alone, like the audit log.
  const mayReadSink = hasRole(await currentActor(), ['owner_admin']);

  try {
    const inbox = await listNotifications(client, {
      unread_only: unreadOnly ? true : undefined,
      // A stale or malformed cursor is not an error at the API; it simply
      // starts from the top. So a bookmarked page from last week degrades to
      // "the newest notifications" instead of a refusal.
      cursor: cursor ?? null,
      limit: PAGE_SIZE,
    });

    // Where every row's form returns to. Built from the tab and the cursor
    // only, never from `error` or `done`, so a successful mark clears the
    // banner the previous one left in the address bar.
    const here = inboxHref(unreadOnly, cursor ?? null);

    const columns: readonly Column<NotificationSummary>[] = [
      {
        header: 'בחירה',
        cell: (row) =>
          row.read_at === null ? (
            <input
              type="checkbox"
              name="ids"
              value={row.id}
              form={BULK_FORM}
              aria-label={`בחירת ההתראה ${row.title}`}
              className="h-4 w-4"
            />
          ) : null,
      },
      { header: 'כותרת', cell: (row) => row.title },
      { header: 'פירוט', cell: (row) => row.body },
      { header: 'האירוע', cell: (row) => labelFor(EVENT_TYPE_LABELS, row.event_type) },
      { header: 'התקבלה', cell: (row) => formatInstant(row.created_at) },
      {
        header: 'מצב',
        cell: (row) =>
          row.read_at === null ? (
            <Badge label="לא נקראה" tone="warning" />
          ) : (
            <Badge label={`נקראה · ${formatInstant(row.read_at)}`} tone="neutral" />
          ),
      },
      {
        // One row at a time still works; the bulk form above the table marks
        // the ticked rows, or every unread one, in one request.
        header: 'פעולה',
        cell: (row) =>
          row.read_at === null ? (
            <form action={markRead}>
              <HiddenField name="notification_id" value={row.id} />
              <HiddenField name="back" value={here} />
              <SubmitButton label="סימון כנקראה" />
            </form>
          ) : null,
      },
    ];

    // Paging is one-way: the cursor is an opaque position in this exact list,
    // so the only honest links are "further back" and "return to the newest".
    // `next_cursor` is non-null only when the page came back exactly full, so
    // the older link disappears by itself on the last page.
    const pageLinks: FilterOption[] = [];
    if (cursor !== undefined) {
      pageLinks.push({
        href: inboxHref(unreadOnly, null),
        label: 'חזרה להתראות החדשות',
        active: false,
      });
    }
    if (inbox.next_cursor !== null) {
      pageLinks.push({
        href: inboxHref(unreadOnly, inbox.next_cursor),
        label: 'להתראות ישנות יותר',
        active: false,
      });
    }

    return (
      <>
        <PageHeader
          title="התראות"
          description="ההתראות שנשלחו אליכם בתוך המערכת, מהחדשה לישנה."
          actions={
            inbox.unread_count === 0 ? (
              <Badge label="הכול נקרא" tone="positive" />
            ) : (
              <Badge label={`${String(inbox.unread_count)} שלא נקראו`} tone="warning" />
            )
          }
        />

        {/* The tabs drop the cursor on purpose: a position in the full inbox
            means nothing in the unread-only one. */}
        <FilterTabs
          options={[
            { href: inboxHref(false, null), label: 'הכול', active: !unreadOnly },
            { href: inboxHref(true, null), label: 'שלא נקראו', active: unreadOnly },
          ]}
        />

        {/* The banners sit above the table rather than inside a form, because
            the forms are one per row and any of them can be the one that failed. */}
        <FormError code={error} />
        <FormSuccess
          message={
            done === '1'
              ? 'ההתראה סומנה כנקראה.'
              : marked !== undefined
                ? `סומנו כנקראו: ${marked}.`
                : undefined
          }
        />

        {inbox.unread_count > 0 && (
          <form
            id={BULK_FORM}
            action={markMany}
            className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-neutral-200 bg-white p-3 text-sm dark:border-neutral-800 dark:bg-neutral-900"
          >
            <HiddenField name="back" value={here} />
            <span className="text-neutral-600 dark:text-neutral-400">
              סמנו שורות בעמודת „בחירה”, ואז:
            </span>
            <button
              type="submit"
              name="mode"
              value="selected"
              className="rounded-md bg-neutral-900 px-3 py-1.5 font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900"
            >
              סימון הנבחרות כנקראו
            </button>
            <button
              type="submit"
              name="mode"
              value="all"
              className="rounded-md border border-neutral-300 px-3 py-1.5 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
            >
              {`סימון כל ${String(inbox.unread_count)} שלא נקראו כנקראו`}
            </button>
          </form>
        )}

        <DataTable
          columns={columns}
          rows={inbox.items}
          rowKey={(row) => row.id}
          empty={
            unreadOnly
              ? 'אין התראות שלא נקראו. כל מה שהגיע אליכם כבר נפתח.'
              : 'עדיין לא הגיעו אליכם התראות. כאן יופיעו עדכונים על ביקורים, קריאות, קריאות חירום, חריגות זמן וחיובים, ברגע שייווצרו.'
          }
        />

        {/* Reuses the filter pills for the two paging links: the same row of
            link buttons, and no second idea of what a link button looks like. */}
        {pageLinks.length > 0 && <FilterTabs options={pageLinks} />}

        <Section
          title="ערוצים אחרים"
          description="המסך הזה מציג רק את הערוץ שבתוך המערכת. הודעת וואטסאפ נקראת בוואטסאפ, מסרון בטלפון ודוא״ל בתיבת הדואר; תהליך השליחה רושם לעצמו מה עלה בגורל כל הודעה בערוצים האחרים, ואין כרגע מסך שמציג את הרישום הזה."
        >
          <Card>
            <FieldGrid>
              <Field label="מופיע כאן" value={NOTIFICATION_CHANNEL_LABELS.in_app} />
              <Field
                label="נקרא במקום אחר"
                value={`${NOTIFICATION_CHANNEL_LABELS.whatsapp}, ${NOTIFICATION_CHANNEL_LABELS.sms}, ${NOTIFICATION_CHANNEL_LABELS.email}, ${NOTIFICATION_CHANNEL_LABELS.push}`}
              />
            </FieldGrid>
            {mayReadSink && (
              <p className="mt-3 text-sm">
                התראות של קריאת בדיקה, והודעות שנעצרו בסביבת בדיקות, נרשמות ביעד הבדיקה ולא נשלחות
                לאף אדם: <RowLink href="/notification-sink" label="יעד הבדיקה" />
              </p>
            )}
          </Card>
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
