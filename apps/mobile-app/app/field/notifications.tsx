import { InboxList } from '@/components/inbox-list';

/**
 * The field inbox, behind the header's bell (owner instruction, 2026-09-28,
 * item 6: the bell with its badge is on every surface's header).
 *
 * A technician's rows point at their own work on this surface — a ticket, an
 * emergency, a visit. Anything else marks itself read and stays a sentence.
 */
const FIELD_ROUTES = new Map<string, (id: string) => string>([
  ['tickets', (id) => `/field/tickets/${id}`],
  ['sos_requests', (id) => `/field/sos/${id}`],
  ['visits', (id) => `/field/visits/${id}`],
]);

export default function FieldNotificationsScreen() {
  return (
    <InboxList
      destinationFor={(notification) => {
        const route = FIELD_ROUTES.get(notification.related_entity_type);
        return route === undefined ? null : route(notification.related_entity_id);
      }}
    />
  );
}
