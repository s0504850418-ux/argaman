import type { CurrentActor } from '@argaman/api-client';

import { HiddenField } from '@/components/ui';
import { asEmployee } from '@/lib/actor';
import { setShowDemoDataAction } from '@/lib/preference-actions';

/**
 * "הצג נתוני הדגמה": what the dashboard shows about the switch, and the one
 * action that turns it (DECISIONS.md §42).
 *
 * Off, every list and summary leaves the demonstration month out, which is
 * the system as a new customer sees it in their first month. Nothing for a
 * customer: the setting is Argaman staff's, and an older server that does not
 * know the switch shows nothing either.
 */
export function DemoDataSwitch({ actor }: { actor: CurrentActor | null }) {
  const employee = asEmployee(actor);
  if (employee?.show_demo_data === undefined) return null;
  const showing = employee.show_demo_data;
  return (
    <form action={setShowDemoDataAction} className="flex items-center gap-2 text-sm">
      <HiddenField name="show" value={showing ? 'false' : 'true'} />
      <span className="text-muted">נתוני הדגמה: {showing ? 'מוצגים' : 'מוסתרים'}</span>
      <button
        type="submit"
        aria-pressed={showing}
        className="rounded-md border border-sand px-3 py-1.5 text-sm font-medium hover:bg-base"
      >
        {showing ? 'הסתר נתוני הדגמה' : 'הצג נתוני הדגמה'}
      </button>
    </form>
  );
}
