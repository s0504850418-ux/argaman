import { InboxList } from '@/components/inbox-list';

import { destinationFor } from '@/lib/inbox';

/** The customer's inbox: the shared list, with rows opening in the portal. */
export default function NotificationsScreen() {
  return <InboxList destinationFor={destinationFor} />;
}
