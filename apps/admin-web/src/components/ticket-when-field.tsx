import {
  DEFAULT_TICKET_WHEN,
  TICKET_WHEN_EXPLANATION,
  TICKET_WHEN_OPTIONS,
} from '@argaman/client-core';

import { RadioGroupField, SubmitButton } from '@/components/ui';

/**
 * "מתי" on every form that opens a ticket (owner instruction, round 2a item
 * 2, 2026-09-29): "בביקור הקרוב" — the default, a regular ticket the server
 * attaches to the site's next rolling visit, or leaves waiting for a visit
 * when none is scheduled — or "היום — קריאת חירום", which opens no ticket at
 * all: the form's action sends the person on to the emergency call form, with
 * what they typed, where the fee and the arrival commitment are shown before
 * anything is sent. No third choice.
 *
 * The form must wrap its fields in a `group`: the submit button's words
 * follow the choice in CSS alone, because nothing on this interface runs in
 * the browser.
 */
export function TicketWhenField() {
  return (
    <RadioGroupField
      name="when"
      legend="מתי"
      defaultValue={DEFAULT_TICKET_WHEN}
      options={TICKET_WHEN_OPTIONS.map((option) => ({
        value: option.value,
        label: option.label,
        ...(option.value === 'emergency'
          ? { description: 'עוברים לטופס קריאת החירום. לא נפתחת קריאה רגילה.' }
          : { description: 'הקריאה מצטרפת לביקור הבא של הסניף.' }),
      }))}
      hint={TICKET_WHEN_EXPLANATION}
    />
  );
}

/** The submit: "open the ticket", or "on to the emergency call" when that is chosen. */
export function TicketWhenSubmit({ label }: { label: string }) {
  return (
    <>
      <span className="block group-has-[input[name=when][value=emergency]:checked]:hidden">
        <SubmitButton label={label} />
      </span>
      <span className="hidden group-has-[input[name=when][value=emergency]:checked]:block">
        <SubmitButton label="המשך לקריאת חירום" tone="danger" />
      </span>
    </>
  );
}
