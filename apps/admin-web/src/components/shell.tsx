import type { ReactNode } from 'react';

import { signOut, signOutEverywhere } from '@/lib/session-actions';

/**
 * The frame around every staff and portal screen.
 *
 * On a desk: a sidebar and the screen beside it, as it always was. On a
 * phone: the screen takes the full width and the menu is a native `<details>`
 * bar above it, closed until tapped — a sidebar sixty units wide on a phone
 * left the screen seventy pixels. Two renderings of one list of links, chosen
 * by CSS, because this interface has no client bundle to toggle anything with
 * and a server cannot know the width of the screen that asked.
 *
 * The sidebar lives in each shell's `layout.tsx` and the phone menu in its
 * `template.tsx`. A layout persists across navigations, so a `<details>` in
 * it would stay open after choosing a screen; a template is remounted on
 * every navigation, so the menu closes by arriving somewhere. The links are
 * defined once, in `staff-nav.tsx` and `portal-nav.tsx`, and both render them.
 *
 * `min-w-0` on the screen is what lets a wide table shrink to its scroll box
 * rather than push the whole page sideways.
 */
export function Shell({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <nav className="hidden w-60 shrink-0 border-e border-neutral-200 bg-white p-4 md:block dark:border-neutral-800 dark:bg-neutral-900">
        {sidebar}
      </nav>
      <main className="min-w-0 flex-1 p-4 md:p-8">{children}</main>
    </div>
  );
}

/** The application name and who is signed in, at the top of the sidebar. */
export function ShellIdentity({
  who,
  detail,
}: {
  who: string;
  detail?: string | null | undefined;
}) {
  return (
    <>
      <div className="mb-1 text-lg font-semibold tracking-tight">ארגמן</div>
      <div className="mb-5 text-xs text-neutral-500 dark:text-neutral-400">{who}</div>
      {detail == null ? null : <div className="mb-5 text-sm">{detail}</div>}
    </>
  );
}

/**
 * The menu on a phone.
 *
 * A `<details>` with no `open` attribute: closed as delivered, opened by the
 * browser on a tap, and closed again by the next navigation remounting it
 * (see `Shell`). The bar reads "menu", the application name and the person
 * signed in, so a closed menu still says whose screen this is.
 */
export function MobileMenu({ who, children }: { who: string; children: ReactNode }) {
  return (
    <details className="mb-4 rounded-lg border border-neutral-200 bg-white md:hidden dark:border-neutral-800 dark:bg-neutral-900">
      <summary className="cursor-pointer px-3 py-2 text-sm">
        <span className="font-medium">תפריט</span>
        <span className="text-neutral-500 dark:text-neutral-400"> · ארגמן · {who}</span>
      </summary>
      <div className="border-t border-neutral-200 p-3 dark:border-neutral-800">{children}</div>
    </details>
  );
}

/** The two ways of leaving, at the bottom of a menu. */
export function SignOutForms() {
  return (
    <div className="mt-6 border-t border-neutral-200 pt-4 dark:border-neutral-800">
      <form action={signOut}>
        <button
          type="submit"
          className="w-full rounded-md px-3 py-1.5 text-start text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
        >
          יציאה
        </button>
      </form>
      <form action={signOutEverywhere}>
        <button
          type="submit"
          className="w-full rounded-md px-3 py-1.5 text-start text-xs text-neutral-500 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
        >
          יציאה מכל המכשירים
        </button>
      </form>
    </div>
  );
}

/** One link in a menu. */
export const MENU_LINK_CLASS =
  'block rounded-md px-3 py-1.5 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800';
