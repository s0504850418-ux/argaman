import { ApiClientError } from '@argaman/api-client';
import { resolveServiceAreaChoice } from '@argaman/client-core';

/**
 * Reading a form, and reporting what the API said about it.
 *
 * Every write in this interface is a server action driven by a plain HTML
 * form. That is not nostalgia: the session lives in an httpOnly cookie and the
 * access token never reaches the browser, so a form post is the one way to
 * change something without shipping a client component that would need the
 * token in its hands.
 *
 * A server action cannot return a value to a server-rendered page, so a
 * refusal comes back as a redirect carrying the API's own error code, which
 * the page turns into words. The code travels rather than the message because
 * the codes are frozen (API_CONTRACTS.md §2) and the messages are not.
 */

/**
 * A text field, trimmed.
 *
 * A form entry is a string or a File and a File stringifies to nothing useful,
 * so anything that is not a string is treated as absent rather than coerced.
 */
export function textField(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** A text field, or null when it was left empty. */
export function optionalTextField(formData: FormData, name: string): string | null {
  const value = textField(formData, name);
  return value === '' ? null : value;
}

/**
 * An amount as typed, as the decimal string the API takes.
 *
 * People type `2,400` because that is how every screen shows it. The grouping
 * commas, a shekel sign and stray spaces are dropped here and nothing else is
 * touched: what is left is still a string, and the API's money schema is what
 * decides whether it is a valid amount. Never through a number.
 */
export function normaliseAmount(value: string): string {
  return value.replace(/[,\s₪]/g, '');
}

/** A money field, normalised. Empty stays empty. */
export function moneyField(formData: FormData, name: string): string {
  return normaliseAmount(textField(formData, name));
}

/** A money field, or null when it was left empty. */
export function optionalMoneyField(formData: FormData, name: string): string | null {
  const value = moneyField(formData, name);
  return value === '' ? null : value;
}

/**
 * The "אזור שירות" list (`ServiceAreaField`): the chosen area, or the typed
 * one when "אזור חדש…" was chosen. Null when none.
 */
export function serviceAreaField(formData: FormData, name: string): string | null {
  return resolveServiceAreaChoice(textField(formData, name), textField(formData, `${name}_new`));
}

/** Every checked value of a repeated field. */
export function multiField(formData: FormData, name: string): string[] {
  return formData
    .getAll(name)
    .filter((value): value is string => typeof value === 'string' && value !== '');
}

/** A checkbox, as a boolean. Absent means unchecked, which is how HTML works. */
export function booleanField(formData: FormData, name: string): boolean {
  return formData.get(name) !== null;
}

/**
 * Runs the API call and returns the error code, or null when it worked.
 *
 * The call is the only thing inside the try. A `redirect()` works by throwing,
 * so wrapping one would catch the redirect and report it as a failure.
 */
export async function runAction(work: () => Promise<void>): Promise<string | null> {
  try {
    await work();
    return null;
  } catch (error) {
    return error instanceof ApiClientError ? error.code : 'INTERNAL_ERROR';
  }
}

/** Adds `?error=CODE` to a path, keeping any query already on it. */
export function withError(path: string, code: string): string {
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}error=${encodeURIComponent(code)}`;
}

/** Adds `?done=1`, so a screen can say that something happened. */
export function withDone(path: string): string {
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}done=1`;
}

/**
 * Finding 15 (fix run 2026-10-01): a CustomerSiteFormField submits
 * `customer_id` plus one `site_id__<customerId>` field per business, and
 * only the branch of the submitted business counts — every other branch
 * field is inert. '' when no business was chosen, or when a multi-branch
 * business was chosen without its branch; the API's own validation answers
 * those exactly as it answered an empty `site_id`.
 */
export function customerSiteField(formData: FormData): string {
  const customer = textField(formData, 'customer_id');
  return customer === '' ? '' : textField(formData, `site_id__${customer}`);
}
