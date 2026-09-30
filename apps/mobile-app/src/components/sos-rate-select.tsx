import { useState } from 'react';

import { ClosedSelect, NumberField, formatAmount, normaliseAmount } from '@argaman/mobile-core';
import { SOS_HOURLY_RATE_OPTIONS } from '@argaman/shared-types';

/**
 * The emergency call-out fee as round 2c asks it (plan-templates): a closed
 * choice of the tariffs in use, "ללא חיוב", or "סכום אחר" revealing a number
 * field. What is submitted stays the same decimal string (or null) the API
 * always took.
 */

export interface SosRateChoice {
  choice: string;
  setChoice: (next: string) => void;
  other: string;
  setOther: (next: string) => void;
  /** False only when "סכום אחר" is chosen and the box is empty. */
  valid: boolean;
}

/** Where an existing rate lands in the closed list: a tariff, none, or other. */
function initialChoice(rate: string | null): { choice: string; other: string } {
  if (rate === null) return { choice: 'none', other: '' };
  const known = SOS_HOURLY_RATE_OPTIONS.find((option) => option === rate);
  if (known !== undefined) return { choice: known, other: '' };
  return { choice: 'other', other: formatAmount(rate) };
}

export function useSosRateChoice(rate: string | null): SosRateChoice {
  const initial = initialChoice(rate);
  const [choice, setChoice] = useState(initial.choice);
  const [other, setOther] = useState(initial.other);
  return {
    choice,
    setChoice,
    other,
    setOther,
    valid: choice !== 'other' || other.trim() !== '',
  };
}

/** The decimal string the API takes, or null for "ללא חיוב". */
export function sosRateValue(state: SosRateChoice): string | null {
  if (state.choice === 'none') return null;
  if (state.choice === 'other') return normaliseAmount(state.other);
  return normaliseAmount(state.choice);
}

export function SosRateSelect({ choice, disabled }: { choice: SosRateChoice; disabled: boolean }) {
  return (
    <>
      <ClosedSelect
        label="דמי קריאת חירום"
        value={choice.choice}
        onChange={choice.setChoice}
        options={[
          ...SOS_HOURLY_RATE_OPTIONS.map((rate) => ({
            value: rate,
            label: `${formatAmount(rate)} לשעה`,
          })),
          { value: 'other', label: 'סכום אחר' },
          { value: 'none', label: 'ללא חיוב — קריאת חירום במסלול לא תחויב' },
        ]}
        disabled={disabled}
      />
      {choice.choice === 'other' ? (
        <NumberField
          label="הסכום לשעה, לפני מע״מ"
          kind="decimal"
          value={choice.other}
          onChangeText={choice.setOther}
          editable={!disabled}
        />
      ) : null}
    </>
  );
}
