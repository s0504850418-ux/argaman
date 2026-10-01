import Link from 'next/link';
import type { ReactNode } from 'react';

import { signOut, signOutEverywhere } from '@/lib/session-actions';

/**
 * The frame around every staff and portal screen, in the approved design
 * language: a white sidebar 232px wide on a desk with the logo at its head,
 * the screen on warm cream beside it, and below `md` a full-width screen
 * with the menu as a native `<details>` bar above it.
 *
 * The whole frame lives in each shell's `template.tsx`, which Next remounts
 * on every navigation. That is what closes the phone menu after choosing a
 * screen, and — since the menu marks the screen the person is on — what
 * keeps the mark on the right item; a layout is kept across navigations and
 * would freeze both. The links are defined once, in `staff-nav.tsx` and
 * `portal-nav.tsx`, and both renderings share them.
 *
 * `min-w-0` on the screen is what lets a wide table shrink to its scroll box
 * rather than push the whole page sideways.
 */
export function Shell({
  sidebar,
  topbar,
  children,
}: {
  sidebar: ReactNode;
  /** The sticky greeting bar above the screen, from `md` up. */
  topbar?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <nav className="hidden w-58 shrink-0 flex-col border-e border-line bg-white p-4 md:flex">
        {sidebar}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        {topbar}
        <main className="min-w-0 flex-1 p-4 md:p-8">{children}</main>
      </div>
    </div>
  );
}

/** The brand at the top of the sidebar, and who is signed in under it. */
export function ShellIdentity({
  who,
  detail,
}: {
  who: string;
  detail?: string | null | undefined;
}) {
  return (
    <>
      <div className="mb-1 flex items-center gap-2.5 px-1">
        <img src="/argaman-logo.png" alt="ארגמן" className="h-10 w-auto" />
        <span className="flex flex-col">
          <span className="font-heading text-lg font-extrabold tracking-tight text-ink">ארגמן</span>
          <span className="text-xs text-placeholder">ניהול אחזקה</span>
        </span>
      </div>
      <div className="mb-5 px-1 text-xs text-muted">{who}</div>
      {detail == null ? null : <div className="mb-5 px-1 text-sm">{detail}</div>}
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
    <details className="mb-4 rounded-lg border border-line bg-white md:hidden">
      <summary className="cursor-pointer px-3 py-2.5 text-sm">
        <span className="font-heading font-bold text-ink">תפריט</span>
        <span className="text-muted"> · ארגמן · {who}</span>
      </summary>
      <div className="border-t border-line p-3">{children}</div>
    </details>
  );
}

/**
 * The two ways of leaving, at the bottom of a menu — each explained in one
 * line (finding 13, fix run 2026-10-01), so "מכל המכשירים" is understood
 * before it is pressed. The actions themselves are unchanged.
 */
export function SignOutForms() {
  return (
    <div className="mt-6 border-t border-line pt-4">
      <form action={signOut}>
        <button
          type="submit"
          className="w-full rounded-md px-3 py-1.5 text-start text-sm text-body hover:bg-base"
        >
          יציאה
        </button>
      </form>
      <p className="px-3 pb-1 text-xs text-placeholder">יציאה — מהמכשיר הזה בלבד.</p>
      <form action={signOutEverywhere}>
        <button
          type="submit"
          className="w-full rounded-md px-3 py-1.5 text-start text-xs text-muted hover:bg-base"
        >
          יציאה מכל המכשירים
        </button>
      </form>
      <p className="px-3 text-xs text-placeholder">
        יציאה מכל המכשירים — ניתוק החשבון מכל מכשיר אחר שמחובר אליו, למשל אם הטלפון אבד.
      </p>
    </div>
  );
}

/**
 * The person at the bottom of the sidebar (OwnerHome.html): an initial in a
 * warm circle, the name, the role.
 */
export function SidebarUser({ name, role, href }: { name: string; role: string; href?: string }) {
  const body = (
    <>
      <span
        aria-hidden="true"
        className="flex h-9 w-9 items-center justify-center rounded-pill bg-surface font-heading font-bold text-blue-deep"
      >
        {name.trim().charAt(0) || 'א'}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-heading text-detail font-bold text-ink">{name}</span>
        <span className="truncate text-xs text-placeholder">{role}</span>
      </span>
    </>
  );
  // "פרופיל" (finding 13): the person at the foot opens their own profile.
  if (href !== undefined) {
    return (
      <Link
        href={href}
        className="mt-6 flex items-center gap-2.5 border-t border-line px-1 pt-3.5 hover:opacity-80"
      >
        {body}
      </Link>
    );
  }
  return (
    <div className="mt-6 flex items-center gap-2.5 border-t border-line px-1 pt-3.5">{body}</div>
  );
}

/**
 * The sticky bar above the screen (OwnerHome.html): a greeting and the day
 * on one side, search and quick actions on the other. Each shell fills it;
 * screens keep their own `PageHeader` for the title and the primary act.
 */
export function TopBar({ children }: { children: ReactNode }) {
  return (
    <header className="sticky top-0 z-10 hidden min-h-16 items-center justify-between gap-4 border-b border-sand bg-base/95 px-8 py-2.5 backdrop-blur-sm md:flex">
      {children}
    </header>
  );
}

/** One link in a menu. */
export const MENU_LINK_CLASS = 'block rounded-md px-3 py-1.5 text-sm text-body hover:bg-base';

/** The same link, marked as the screen being rendered. */
export const MENU_LINK_ACTIVE_CLASS =
  'block rounded-md px-3 py-1.5 text-sm bg-sky font-heading font-bold text-blue-deep';
