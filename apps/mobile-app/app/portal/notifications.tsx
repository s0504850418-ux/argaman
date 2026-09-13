import { InboxList } from '@/components/inbox-list';

import { destinationFor } from '@argaman/client-core';

/** The customer's inbox: the shared list, with rows opening in the portal. */
export default function NotificationsScreen() {
  return <InboxList destinationFor={destinationFor} />;
}
