import { listNotificationSink } from '@argaman/api-client';
import type { NotificationSinkEntry } from '@argaman/api-client';

import {
  Badge,
  Card,
  DataTable,
  ErrorPanel,
  FilterTabs,
  PageHeader,
  RowLink,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import { EVENT_TYPE_LABELS, NOTIFICATION_CHANNEL_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The test destination (release gates item 25).
 *
 * Every notification the system did not send to a person, and what it would
 * have said: a test SOS call ("קריאת בדיקה") sends all of its notifications
 * here, and an environment running NOTIFICATION_DELIVERY_MODE=sink sends every
 * WhatsApp, SMS, e-mail and push message here. This is how the owner sees that
 * a drill reached the people it should have without it reaching them.
 *
 * Management only, like the audit log it resembles; the API refuses everyone
 * else, and the table has no client-readable policy at all. Nothing here can
 * be edited: the sink refuses UPDATE and DELETE at the database.
 */

const PAGE_SIZE = 100;

const REASON_LABELS: Readonly<Record<NotificationSinkEntry['reason'], string>> = {
  test_call: 'קריאת בדיקה',
  environment: 'סביבת בדיקות',
};

function sinkHref(reason: NotificationSinkEntry['reason'] | undefined, entity?: string): string {
  const query = new URLSearchParams();
  if (reason !== undefined) query.set('reason', reason);
  if (entity !== undefined) query.set('entity', entity);
  const text = query.toString();
  return text === '' ? '/notification-sink' : `/notification-sink?${text}`;
}

export default async function NotificationSinkPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string; entity?: string }>;
}) {
  const params = await searchParams;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="יעד הבדיקה" />
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            יעד הבדיקה פתוח להנהלה בלבד.
          </p>
        </Card>
      </>
    );
  }

  const reason =
    params.reason === 'test_call' || params.reason === 'environment' ? params.reason : undefined;
  const entity = params.entity !== undefined && params.entity !== '' ? params.entity : undefined;

  let entries: NotificationSinkEntry[];
  try {
    entries = (
      await listNotificationSink(serverApiClient(), {
        reason,
        related_entity_id: entity,
        limit: PAGE_SIZE,
      })
    ).items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<NotificationSinkEntry>[] = [
    { header: 'מתי', cell: (entry) => formatInstant(entry.recorded_at) },
    { header: 'למי', cell: (entry) => entry.recipient_name ?? '—' },
    {
      header: 'ערוץ',
      cell: (entry) => labelFor(NOTIFICATION_CHANNEL_LABELS, entry.channel),
    },
    { header: 'אירוע', cell: (entry) => labelFor(EVENT_TYPE_LABELS, entry.event_type) },
    { header: 'כותרת', cell: (entry) => entry.title },
    { header: 'תוכן', cell: (entry) => entry.body },
    {
      header: 'סיבה',
      cell: (entry) => <Badge label={REASON_LABELS[entry.reason]} tone="warning" />,
    },
    {
      header: 'רשומה',
      cell: (entry) =>
        entry.related_entity_type === 'sos_requests' ? (
          <RowLink href={`/sos/${entry.related_entity_id}`} label="לקריאה" />
        ) : (
          <RowLink href={sinkHref(reason, entry.related_entity_id)} label="רק זו" />
        ),
    },
  ];

  const tabs: FilterOption[] = [
    { href: sinkHref(undefined), label: 'הכול', active: reason === undefined },
    { href: sinkHref('test_call'), label: 'קריאות בדיקה', active: reason === 'test_call' },
    { href: sinkHref('environment'), label: 'סביבת בדיקות', active: reason === 'environment' },
  ];

  return (
    <>
      <PageHeader
        title="יעד הבדיקה"
        description="התראות שלא נשלחו לאף אדם, ומה היה נשלח: כל ההתראות של קריאת בדיקה, וכל הודעות הוואטסאפ, המסרונים, הדוא״ל וההתראות לטלפון כשהסביבה מוגדרת לשליחה ליעד הבדיקה. הרשימה אינה ניתנת לעריכה."
        backHref="/notifications"
        backLabel="חזרה להתראות"
      />

      <FilterTabs options={tabs} />

      <DataTable
        columns={columns}
        rows={entries}
        rowKey={(entry) => entry.id}
        empty="יעד הבדיקה ריק: עדיין לא נרשמה אליו אף התראה."
      />
    </>
  );
}
