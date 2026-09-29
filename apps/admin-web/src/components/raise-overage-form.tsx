import { OVERAGE_FORM_EXPLANATION } from '@argaman/client-core';
import type { OverageSourceKind } from '@argaman/client-core';

import {
  CheckboxField,
  FormCard,
  HiddenField,
  NumberField,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import { raiseOverage } from '@/lib/overage-actions';

/**
 * "Report extra time", on the screen of the work it was spent on.
 *
 * Rendered only for someone `canRaiseOverage` allows — the page decides that —
 * and the server checks again, including that a technician's work is their
 * own. The change id is minted when the form is drawn, so a double submit
 * reaches the server as one request.
 */
export function RaiseOverageForm({
  kind,
  sourceId,
}: {
  kind: OverageSourceKind;
  sourceId: string;
}) {
  return (
    <FormCard
      title="בקשת זמן נוסף"
      description={`מעבר לשעות המסלול · הלקוח מאשר לפני. ${OVERAGE_FORM_EXPLANATION}`}
      action={raiseOverage}
    >
      <HiddenField name="source_kind" value={kind} />
      <HiddenField name="source_id" value={sourceId} />
      <HiddenField name="client_change_id" value={crypto.randomUUID()} />
      <NumberField
        name="estimated_extra_minutes"
        label="זמן נוסף (דקות)"
        kind="integer"
        required
        hint="מספר דקות שלם."
      />
      <NumberField
        name="estimated_extra_cost"
        label="עלות מוערכת (₪, לפני מע״מ)"
        kind="decimal"
        required
        placeholder="300.00"
        hint="הסכום שהלקוח יתבקש לאשר."
      />
      <TextAreaField name="reason" label="סיבת החריגה" required rows={3} />
      <CheckboxField
        name="emergency_proceed"
        value="1"
        label="העבודה נמשכה לפני אישור כי לא היה בטוח לעצור (לא מדלג על אישור)"
      />
      <SubmitButton label="שליחת הבקשה" />
    </FormCard>
  );
}
