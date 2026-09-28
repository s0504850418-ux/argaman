import type { SosArrivalCommitment } from '@argaman/api-client';
import { commitmentText } from '@argaman/client-core';

import { formatInstant } from '@/lib/format';

/**
 * The arrival commitment for a call opened now, shown before it is sent
 * (DECISIONS.md section 38): computed by the server for that site at this
 * moment, from the one function every consumer reads. Never refuses the call.
 */
export function SosCommitmentNotice({ preview }: { preview: SosArrivalCommitment }) {
  const text = commitmentText(preview, formatInstant);
  return (
    <div
      className={
        preview.opened_inside_window
          ? 'rounded-md bg-sky-50 p-3 text-sm text-sky-900'
          : 'rounded-md bg-tint p-3 text-sm text-warn-text'
      }
    >
      <p className="font-medium">{text.headline}</p>
      {text.detail !== null && <p className="mt-1">{text.detail}</p>}
    </div>
  );
}
