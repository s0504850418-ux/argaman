import { SOS_TEST_CALL_EXPLANATION, SOS_TEST_CALL_LABEL } from '@argaman/shared-types';

import { Badge } from '@/components/ui';

/**
 * A test call, said once at the top of the call (release gates item 25).
 *
 * Opened by the office or management with `test_mode`: the call runs the
 * whole path, and every notification of it went to the sink rather than to a
 * person. Rendered nothing for an ordinary call, or for a server older than
 * the field.
 */
export function SosTestCallNotice({ testMode }: { testMode: boolean | undefined }) {
  if (testMode !== true) return null;
  return (
    <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
      <Badge label={SOS_TEST_CALL_LABEL} tone="warning" /> {SOS_TEST_CALL_EXPLANATION}
    </p>
  );
}
