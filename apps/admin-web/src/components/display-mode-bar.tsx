import { CUSTOMER_USER_ROLE_LABELS, EMPLOYEE_ROLE_LABELS, labelFor } from '@argaman/shared-types';

import { stopDisplay } from '@/lib/display-actions';
import { displayModeState } from '@/lib/display-mode';

/**
 * The one constant mark of display mode (finding 20): on every screen, who
 * is being displayed and the one-press way back — no sign-out, no second
 * sign-in. Rendered from the root layout so no surface can lose it, and
 * rendered as nothing at all when the mode is off.
 */
export async function DisplayModeBar() {
  const mode = await displayModeState();
  if (mode === null) return null;

  const roleLabel = labelFor(
    mode.user_type === 'employee' ? EMPLOYEE_ROLE_LABELS : CUSTOMER_USER_ROLE_LABELS,
    mode.role,
  );

  return (
    <div className="sticky top-0 z-50 flex items-center justify-between gap-3 border-b border-line bg-sky px-4 py-2 text-sm">
      <span className="font-semibold">{`מצב הצגה: ${mode.full_name} · ${roleLabel}`}</span>
      <form action={stopDisplay}>
        <button
          type="submit"
          className="rounded border border-line bg-base px-3 py-1 font-semibold"
        >
          חזרה לבעלים
        </button>
      </form>
    </div>
  );
}
