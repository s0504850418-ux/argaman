import Link from 'next/link';
import type { ReactNode } from 'react';
import { ChevronDown, ChevronLeft, Search } from 'lucide-react';

import { RowLink, buttonClass } from './ui';

/**
 * The round-2c vocabulary of the Admin interface: the same language as the
 * app's entity screens — search with an icon and no heading, one "סינון"
 * button wearing its active count, navigation rows that explain themselves,
 * folded sections, and the business ← site heading levels — drawn for a
 * desktop, with no client bundle. The disclosure element (`<details>`) is
 * the browser's own open/close, so everything here stays a server component.
 *
 * "דומה, לא זהה": on a wide screen a list may still be a compact table and
 * a filter panel may sit beside it, but the pieces and the wording are the
 * app's.
 */

/**
 * The one search box a screen carries (principle 6): a GET form whose only
 * control is the query — an icon, a placeholder, no "חיפוש" heading and no
 * button. Enter submits.
 */
export function SearchForm({
  action,
  name = 'q',
  defaultValue = '',
  placeholder = 'חיפוש',
  hidden,
}: {
  /** The page's own path — the form narrows the page it is on. */
  action: string;
  name?: string;
  defaultValue?: string;
  placeholder?: string;
  /** Query values the page must keep while the search changes (a tab, say). */
  hidden?: Readonly<Record<string, string>>;
}) {
  return (
    <form action={action} method="get" role="search" className="relative max-w-md">
      {Object.entries(hidden ?? {}).map(([key, value]) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}
      <Search
        aria-hidden="true"
        size={18}
        className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-placeholder"
      />
      <input
        type="search"
        name={name}
        defaultValue={defaultValue}
        placeholder={placeholder}
        aria-label={placeholder}
        className="min-h-field w-full rounded-md border-[1.5px] border-sand bg-white ps-10 pe-3.5 text-sm text-body placeholder:text-placeholder outline-none focus:border-blue focus:ring-3 focus:ring-sky"
      />
    </form>
  );
}

/**
 * The one "סינון" control of a list page (principle 6): a disclosure that
 * shows the count of filters currently narrowing the list, and opens to a
 * panel of closed fields with "הצגת התוצאות" and — when anything is active —
 * "ניקוי המסננים". A GET form, so the filtered list is a URL.
 */
export function FilterPanel({
  action,
  activeCount,
  clearHref,
  hidden,
  children,
  open = false,
}: {
  /** The page's own path. */
  action: string;
  activeCount: number;
  /** The page with every filter dropped; the clear link shows when any is active. */
  clearHref: string;
  /** Query values the panel must carry through (a tab, a search term). */
  hidden?: Readonly<Record<string, string>>;
  children: ReactNode;
  open?: boolean;
}) {
  return (
    <details className="group rounded-lg border border-line bg-white" open={open}>
      <summary className="flex min-h-btn-md cursor-pointer list-none items-center gap-2 px-4 font-heading text-sm font-bold text-blue-deep [&::-webkit-details-marker]:hidden">
        סינון
        {activeCount > 0 ? (
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-pill bg-sky px-1.5 font-heading text-xs font-bold text-blue-deep">
            {activeCount}
          </span>
        ) : null}
        <ChevronDown
          aria-hidden="true"
          size={16}
          className="ms-auto text-placeholder transition-transform group-open:rotate-180"
        />
      </summary>
      <form action={action} method="get" className="space-y-3 border-t border-line p-4">
        {Object.entries(hidden ?? {}).map(([key, value]) => (
          <input key={key} type="hidden" name={key} value={value} />
        ))}
        {children}
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button type="submit" className={buttonClass('primary', 'sm')}>
            הצגת התוצאות
          </button>
          {activeCount > 0 ? <RowLink href={clearHref} label="ניקוי המסננים" /> : null}
        </div>
      </form>
    </details>
  );
}

/**
 * One navigation row of an entity page (principle 7): the destination in
 * bold, one explanation sentence beneath, and the chevron that promises a
 * screen. The explanation is required — a row that cannot say what is
 * behind it is not ready to be offered. `danger` is red on the error tint
 * and must be the LAST row of its list.
 */
export function NavRow({
  href,
  title,
  explanation,
  danger = false,
}: {
  href: string;
  title: string;
  explanation: string;
  danger?: boolean;
}) {
  return (
    <Link
      href={href}
      className={
        danger
          ? 'flex min-h-[52px] items-center justify-between gap-3 rounded-md border border-err-border bg-err-bg px-3.5 py-2 hover:bg-white'
          : 'flex min-h-[52px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-2 hover:bg-base'
      }
    >
      <span className="min-w-0">
        <span
          className={
            danger
              ? 'block font-heading text-sm font-bold text-err-text'
              : 'block font-heading text-sm font-bold text-ink'
          }
        >
          {title}
        </span>
        <span
          className={danger ? 'block text-xs text-err-text/80' : 'block text-xs text-placeholder'}
        >
          {explanation}
        </span>
      </span>
      <ChevronLeft
        aria-hidden="true"
        size={18}
        className={danger ? 'shrink-0 text-err-text' : 'shrink-0 text-placeholder'}
      />
    </Link>
  );
}

/** The rows of an entity page, spaced as the app spaces them. */
export function NavRows({ children }: { children: ReactNode }) {
  return <div className="space-y-2">{children}</div>;
}

/**
 * A section that keeps its contents folded until asked (the event journal,
 * the completed items): the summary carries its own count — "יומן אירועים
 * (12)" — so the folded row still says how much it holds.
 */
export function CollapsedSection({
  summary,
  children,
  open = false,
}: {
  summary: string;
  children: ReactNode;
  open?: boolean;
}) {
  return (
    <details className="group rounded-md border border-line bg-white" open={open}>
      <summary className="flex min-h-[52px] cursor-pointer list-none items-center justify-between gap-3 px-3.5 font-heading text-sm font-bold text-ink [&::-webkit-details-marker]:hidden">
        {summary}
        <ChevronDown
          aria-hidden="true"
          size={18}
          className="shrink-0 text-placeholder transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="border-t border-line px-3.5 py-2">{children}</div>
    </details>
  );
}

/**
 * The heading levels of a nested list (principle 9): the business, then the
 * site. The shaping comes from `groupRowsBySite` (client-core), the same
 * function the app uses, so the two surfaces group identically.
 */
export function GroupHeading({ title, level }: { title: string; level: 'business' | 'site' }) {
  if (level === 'business') {
    return <h3 className="pt-3 pb-1 font-heading text-base font-bold text-ink">{title}</h3>;
  }
  return <h4 className="pt-1.5 text-sm font-semibold text-muted">{title}</h4>;
}
