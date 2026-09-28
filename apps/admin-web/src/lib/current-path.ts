import { headers } from 'next/headers';

/**
 * The path being rendered, as the proxy recorded it (`x-argaman-path`).
 *
 * Server components are not told their URL; the proxy writes it onto the
 * request so the menu can mark the screen the person is on. Read from a
 * template — remounted on every navigation — never from a layout, which Next
 * keeps and would leave marking the screen the person arrived at first.
 */
export async function currentPath(): Promise<string> {
  return (await headers()).get('x-argaman-path') ?? '';
}

/** Is this menu item the screen being rendered, or an ancestor of it? */
export function isActivePath(currentPathname: string, href: string): boolean {
  if (currentPathname === href) return true;
  return currentPathname.startsWith(`${href}/`);
}
