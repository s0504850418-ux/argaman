/**
 * The web's words for a record's state, copied from
 * `apps/admin-web/src/lib/labels.ts` (`STATUS_LABELS`): `active`, `frozen`,
 * `cancelled` and `disabled`, shared by several resources. Not in
 * `@argaman/shared-types`, which names each resource's status separately, and
 * the phone must not import from the web application.
 */
export const STATUS_LABELS: Readonly<Record<string, string>> = {
  active: 'פעיל',
  frozen: 'מוקפא',
  cancelled: 'מבוטל',
  disabled: 'מושבת',
};
