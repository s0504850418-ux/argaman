import { redirect } from 'next/navigation';

import { listNotifications, markNotificationRead } from '@argaman/api-client';
import type { NotificationInbox } from '@argaman/api-client';
import { destinationFor } from '@argaman/client-core';

import {
  Badge,
  Card,
  EmptyState,
  ErrorPanel,
  FilterTabs,
  Note,
  PageHeader,
  QuickAction,
  Section,
} from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import { runAction, textField } from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * The in-app inbox.
 *
 * Only the in-app channel appears. A WhatsApp message is read in WhatsApp, and
 * listing it here would invite somebody to mark as read something they never
 * saw. What the other channels did is a delivery question, answered by the
 * server rather than by this page.
 *
 * Opening a row marks it read and then goes where the event points. Marking
 * happens on open rather than on render, because "read" here means a person
 * looked at it, and that is the only moment this page can honestly claim it.
 * A row whose event has no portal screen is read and stays put.
 */

const INBOX = '/portal/notifications';

async function open(formData: FormData) {
  'use server';

  const id = textField(formData, 'id');
  const destination = textField(formData, 'destination');
  const unread = textField(formData, 'unread') === '1';

  if (unread) {
    // Failing to mark it read must not stop the person reaching what the
    // message is about, so the result is deliberately ignored: the row stays
    // unread and the next open retries.
    await runAction(async () => {
      await markNotificationRead(serverApiClient(), id);
    });
  }

  redirect(destination === '' ? INBOX : destination);
}

export default async function PortalNotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ unread?: string }>;
}) {
  const params = await searchParams;
  const unreadOnly = params.unread === '1';

  let inbox: NotificationInbox;
  try {
    inbox = await listNotifications(serverApiClient(), {
      limit: 50,
      // Sent only when true: the server coerces any non-empty value, `false`
      // included, to true.
      ...(unreadOnly ? { unread_only: true as const } : {}),
    });
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  return (
    <>
      <PageHeader title="הודעות" />

      <FilterTabs
        options={[
          { href: INBOX, label: 'הכל', active: !unreadOnly },
          {
            href: `${INBOX}?unread=1`,
            label: `שלא נקראו (${String(inbox.unread_count)})`,
            active: unreadOnly,
          },
        ]}
      />

      {inbox.items.length === 0 ? (
        <EmptyState label="אין הודעות להצגה." />
      ) : (
        <div className="space-y-3">
          {inbox.items.map((item) => {
            const destination = destinationFor(item);
            return (
              <Card key={item.id}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium">{item.title}</p>
                    <p className="mt-1 text-sm">{item.body}</p>
                    <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                      {formatInstant(item.created_at)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {item.read_at === null && <Badge label="חדש" tone="info" />}
                    <QuickAction
                      action={open}
                      label={destination === null ? 'סימון כנקרא' : 'פתיחה'}
                      values={{
                        id: item.id,
                        destination: destination ?? '',
                        unread: item.read_at === null ? '1' : '',
                      }}
                    />
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {inbox.next_cursor !== null && (
        <Section>
          <Note>מוצגות ההודעות האחרונות.</Note>
        </Section>
      )}
    </>
  );
}
