import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { listNotifications, markNotificationRead } from '@argaman/api-client';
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
  Section,
  SubmitButton,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import { runAction, textField, withDone, withError } from '@/lib/forms';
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

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ unread?: string; cursor?: string; error?: string; done?: string }>;
}) {
  const { unread, cursor, error, done } = await searchParams;
  const unreadOnly = unread === '1';
  const client = serverApiClient();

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
        // One form per unread row rather than one form for the screen: the API
        // marks a single delivery at a time and there is no bulk endpoint, so
        // a "mark everything" button would be a loop pretending to be an action.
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
        <FormSuccess message={done === '1' ? 'ההתראה סומנה כנקראה.' : undefined} />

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
          </Card>
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
