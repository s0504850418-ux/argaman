import { cookies } from 'next/headers';

/**
 * Display mode on the web (finding 20): the owner's choice of who to
 * display as lives in one cookie the server actions set and clear. The
 * cookie carries no credential — the header it names is honoured only for
 * the owner's own authenticated session, and a forged or stale cookie is
 * refused by the server like any forged header. It exists so every
 * server-rendered page and every server action sends the same header
 * without a script.
 */

export const DISPLAY_COOKIE = 'argaman-display-as';

export interface DisplayModeState {
  /** The exact X-Display-As value the server composed. */
  value: string;
  user_type: 'employee' | 'customer_user';
  id: string;
  full_name: string;
  role: string;
}

export async function displayModeState(): Promise<DisplayModeState | null> {
  try {
    const raw = (await cookies()).get(DISPLAY_COOKIE)?.value;
    if (raw === undefined || raw === '') return null;
    const parsed = JSON.parse(raw) as Partial<DisplayModeState>;
    if (
      typeof parsed.value !== 'string' ||
      typeof parsed.id !== 'string' ||
      typeof parsed.full_name !== 'string' ||
      typeof parsed.role !== 'string' ||
      (parsed.user_type !== 'employee' && parsed.user_type !== 'customer_user')
    ) {
      return null;
    }
    return parsed as DisplayModeState;
  } catch {
    return null;
  }
}
