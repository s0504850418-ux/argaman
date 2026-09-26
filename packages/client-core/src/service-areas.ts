import { normaliseServiceArea, serviceAreaKey } from '@argaman/shared-validation';

/**
 * The "אזור שירות" list on a form, the same on the web and on the phone.
 *
 * Owner instruction, part E (2026-09-27): a list of the areas already in use
 * (`GET /service-areas`), not free text, with an explicit "אזור חדש…" choice
 * that opens a text field. The server stores whatever is chosen or typed in
 * the spelling already in use, so this file only has to present the list
 * honestly: the record's own area is always one of the choices and is the
 * one preselected, even when the list failed to load or the record carries an
 * older spelling of a listed area. A form that preselected nothing would save
 * the lead with its area cleared.
 */

/** The value of the "אזור חדש…" choice. Mirrored in the web's `ServiceAreaField` styles. */
export const NEW_SERVICE_AREA = 'new-area';

export const SERVICE_AREA_LABELS = {
  none: 'ללא אזור',
  new: 'אזור חדש…',
  typed: 'שם האזור החדש',
} as const;

export interface ServiceAreaChoices {
  /** The listed areas, with the record's own added when the list lacks it. */
  options: string[];
  /** The option to preselect: the record's area as listed, or '' for none. */
  selected: string;
}

export function serviceAreaChoices(
  areas: readonly string[],
  current: string | null | undefined,
): ServiceAreaChoices {
  const tidy = normaliseServiceArea(current);
  if (tidy === null) return { options: [...areas], selected: '' };

  const key = serviceAreaKey(tidy);
  const listed = areas.find((area) => serviceAreaKey(area) === key);
  if (listed !== undefined) return { options: [...areas], selected: listed };
  return { options: [...areas, tidy], selected: tidy };
}

/**
 * The area a submitted form means: the typed one when "אזור חדש…" was
 * chosen, otherwise the chosen one. Null for none.
 */
export function resolveServiceAreaChoice(choice: string, typed: string): string | null {
  return normaliseServiceArea(choice === NEW_SERVICE_AREA ? typed : choice);
}
