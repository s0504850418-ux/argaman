import type { CreateContractTermsBody } from '@argaman/api-client';

import { optionalTextField, textField } from '@/lib/forms';

/**
 * The fields of `ContractTermsFields` as the body of a new contract-terms
 * version (DECISIONS.md §37), read the one way for the site's terms form and
 * for the set-up wizard (round 2a item 9). An empty field means the price list
 * or the default window, never zero; Friday is never a service day, and the
 * form does not offer it.
 */
export function contractTermsFromForm(
  formData: FormData,
): Omit<CreateContractTermsBody, 'valid_from' | 'change_reason' | 'notes'> {
  const useDefault = formData.get('default_schedule') === '1';
  const schedule = useDefault
    ? null
    : [0, 1, 2, 3, 4, 5, 6].map((day) => {
        if (day === 5 || formData.get(`day_${String(day)}_open`) !== '1') return null;
        return {
          open: textField(formData, `day_${String(day)}_from`),
          // "עד סוף היום" is a checkbox beside the time box, which stops at
          // 23:59 (owner instruction, round 2a item 5, 2026-09-29); it sends
          // the '24:00' that used to be typed, so the body is unchanged.
          close:
            formData.get(`day_${String(day)}_to_end`) === '1'
              ? '24:00'
              : textField(formData, `day_${String(day)}_to`),
        };
      });
  const rate = optionalTextField(formData, 'agreed_sos_rate');
  return {
    service_schedule: schedule,
    night_coverage: formData.get('night_coverage') === '1',
    agreed_sos_rate: rate === null ? null : rate.replace(/,/g, ''),
  };
}
