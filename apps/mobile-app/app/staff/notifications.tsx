import { useSession } from '@argaman/mobile-core';

import { InboxList } from '@/components/inbox-list';

/**
 * The staff inbox.
 *
 * For the owner a row opens the record it points at on this surface — a
 * ticket, an emergency, an overage. For the office the records have no
 * screen here, so reading marks the row read and the record is a web screen
 * away.
 */
const OWNER_ROUTES = new Map<string, (id: string) => string>([
  ['tickets', (id) => `/staff/tickets/${id}`],
  ['sos_requests', (id) => `/staff/sos/${id}`],
  ['time_overages', (id) => `/staff/approvals/${id}`],
  ['visits', (id) => `/staff/visits/${id}`],
  ['quotes', (id) => `/staff/quotes/${id}`],
]);

export default function StaffNotificationsScreen() {
  const { actor } = useSession();
  const isOwner = actor?.actor_type === 'employee' && actor.role === 'owner_admin';

  return (
    <InboxList
      destinationFor={(notification) => {
        if (!isOwner) return null;
        const route = OWNER_ROUTES.get(notification.related_entity_type);
        return route === undefined ? null : route(notification.related_entity_id);
      }}
    />
  );
}
