/**
 * Where a notification leads, on the customer portal.
 *
 * A delivery names the entity that caused it, not a screen, because the same
 * business event reaches an office worker, a technician and a customer, and
 * each surface shows it in a different place. This is the portal's own
 * translation of that name into one of its routes.
 *
 * Anything without a screen here returns null and the row simply does not open.
 * A visit has no page of its own in the portal — the calendar is the answer to
 * "when is somebody coming" — and a charge cannot be opened from an id alone,
 * since its route is scoped by the site that owns it.
 */

/*
 * A Map rather than an object literal, deliberately.
 *
 * `related_entity_type` arrives from the server as free text, and a plain
 * object would answer `constructor` — or any other name on Object.prototype —
 * with something that is not a route at all. A Map has no inherited keys, so an
 * unknown type is simply unknown.
 */
const ROUTES = new Map<string, (id: string) => string>([
  ['tickets', (id) => `/portal/tickets/${id}`],
  ['sos_requests', (id) => `/portal/sos/${id}`],
  ['time_overages', (id) => `/portal/approvals/${id}`],
]);

export function destinationFor(notification: {
  related_entity_type: string;
  related_entity_id: string;
}): string | null {
  const route = ROUTES.get(notification.related_entity_type);
  return route === undefined ? null : route(notification.related_entity_id);
}
