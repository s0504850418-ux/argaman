import { InboxList } from '@/components/inbox-list';

/**
 * The staff inbox.
 *
 * Rows open nowhere yet: the records they point at — tickets, emergencies,
 * overages — have no screen on this surface, and sending the office to a
 * customer's portal route would be wrong twice over. Reading marks the row
 * read; the record itself is a web screen away.
 */
export default function StaffNotificationsScreen() {
  return <InboxList destinationFor={() => null} />;
}
