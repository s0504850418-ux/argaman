import Link from 'next/link';
import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { Eye } from 'lucide-react';

import { ApiClientError } from '@argaman/api-client';
import { NEW_SERVICE_AREA, SERVICE_AREA_LABELS, serviceAreaChoices } from '@argaman/client-core';

import { telephoneHref } from '@/lib/crm';
import { ERROR_LABELS } from '@/lib/labels';

/**
 * The whole visual vocabulary of the Admin interface, in one file.
 *
 * Every screen is written in terms of these pieces and none of them writes a
 * Tailwind class of its own. Since 2026-09-28 the pieces themselves are
 * written in terms of @argaman/design-tokens (the owner-approved design
 * language: warm cream + blue, Heebo for headings and numbers, Assistant for
 * text) — the colour names below (base, sand, line, sky, mint, gold, err…)
 * are that package's theme.css, and a raw hex anywhere in this application
 * fails tests/unit/design-hardcoded-styles.test.ts.
 *
 * Everything here is a server component. Nothing holds React state and no
 * `use client` directive appears anywhere in the interface — the session and
 * the access token stay on the server. The one interactive affordance a
 * design rule demands — the show/hide eye on every password field — is a
 * small plain script, not a client component (see PasswordField).
 *
 * Right-to-left is structural rather than a stylesheet override: the document
 * carries `dir="rtl"` and every spacing utility here is logical (`ms-`, `me-`,
 * `border-e`, `text-start`), so nothing needs mirroring by hand.
 */

// ---------------------------------------------------------------------------
// Buttons — one vocabulary for everything that looks like an action
// ---------------------------------------------------------------------------

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const BUTTON_VARIANT_CLASS: Readonly<Record<ButtonVariant, string>> = {
  primary: 'bg-gradient-button text-white shadow-button',
  secondary: 'border-[1.5px] border-sand bg-white text-blue-deep hover:bg-base',
  ghost: 'bg-transparent text-blue-deep hover:bg-sky/50',
  danger: 'border-[1.5px] border-err-border bg-err-bg text-err-text hover:bg-white',
};

const BUTTON_SIZE_CLASS: Readonly<Record<ButtonSize, string>> = {
  sm: 'min-h-btn-sm px-3 text-xs',
  md: 'min-h-btn-md px-4 text-sm',
  lg: 'min-h-btn-lg px-5 text-label',
};

/** The classes every button-shaped control shares. */
export function buttonClass(variant: ButtonVariant = 'primary', size: ButtonSize = 'md'): string {
  return `inline-flex items-center justify-center gap-2 rounded-md font-heading font-bold outline-none focus-visible:ring-3 focus-visible:ring-sky ${BUTTON_VARIANT_CLASS[variant]} ${BUTTON_SIZE_CLASS[size]}`;
}

// ---------------------------------------------------------------------------
// Page structure
// ---------------------------------------------------------------------------

export function PageHeader({
  title,
  description,
  backHref,
  backLabel,
  actions,
}: {
  title: string;
  description?: string;
  backHref?: string;
  backLabel?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="mb-6">
      {backHref !== undefined && (
        <Link
          href={backHref}
          className="inline-flex items-center gap-1 font-heading text-sm font-bold text-blue-deep hover:text-blue"
        >
          <svg
            aria-hidden="true"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="rtl:-scale-x-100"
          >
            <path d="M15 18l-6-6 6-6" />
          </svg>
          {backLabel ?? 'חזרה'}
        </Link>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-heading text-2xl font-extrabold tracking-tight text-ink">{title}</h1>
        {actions}
      </div>
      {description !== undefined && <p className="mt-1 text-sm text-muted">{description}</p>}
    </header>
  );
}

export function Section({
  title,
  description,
  children,
  actions,
}: {
  title?: string;
  description?: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="mt-6">
      {(title !== undefined || actions !== undefined) && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          {title !== undefined && (
            <h2 className="font-heading text-sm font-bold text-ink">{title}</h2>
          )}
          {actions}
        </div>
      )}
      {description !== undefined && <p className="mb-2 text-sm text-muted">{description}</p>}
      {children}
    </section>
  );
}

/**
 * A heading with the one action that belongs beside it — "ביקורים אחרונים"
 * and "כל ההיסטוריה" on one line, as every reference screen draws them.
 */
export function SectionHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <h3 className="font-heading text-label font-bold text-ink">{title}</h3>
      {action}
    </div>
  );
}

/**
 * A surface. `variant="accent"` carries the 4px blue top bar of the
 * emphasised reference card; `variant="dark"` is the deep-blue gradient
 * surface for the one number a screen leads with.
 */
export function Card({
  children,
  variant = 'plain',
}: {
  children: ReactNode;
  variant?: 'plain' | 'accent' | 'dark';
}) {
  if (variant === 'dark') {
    return (
      <div className="rounded-lg bg-gradient-dark p-4 text-white [&_h1]:text-white [&_h2]:text-white [&_h3]:text-white">
        {children}
      </div>
    );
  }
  return (
    <div
      className={`rounded-lg border border-line bg-white p-4 ${
        variant === 'accent' ? 'border-t-4 border-t-blue' : ''
      }`}
    >
      {children}
    </div>
  );
}

export function CardGrid({ children }: { children: ReactNode }) {
  return <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div>;
}

/** Four KPI cards in a row on a desk, stacking on a phone. */
export function KpiRow({ children }: { children: ReactNode }) {
  return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{children}</div>;
}

/**
 * One headline number. The dashboard is made of these.
 *
 * `tone="danger"` is for the one tile that must be seen before anything else
 * on the screen — an open emergency — and for nothing that is merely large.
 */
export function Stat({
  label,
  value,
  hint,
  href,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  hint?: string;
  href?: string;
  tone?: 'neutral' | 'danger';
}) {
  return (
    <KpiCard
      label={label}
      value={value}
      tone={tone}
      {...(hint === undefined ? {} : { hint })}
      {...(href === undefined ? {} : { href })}
    />
  );
}

/**
 * The full KPI card of the reference dashboard: label, the big Heebo number,
 * a helper line, an optional chip beside the label and an optional progress
 * bar under the number.
 */
export function KpiCard({
  label,
  value,
  hint,
  href,
  tone = 'neutral',
  chip,
  progress,
}: {
  label: string;
  value: string;
  hint?: string;
  href?: string;
  tone?: 'neutral' | 'danger';
  /** A small chip beside the label, e.g. "9 הושלמו". */
  chip?: ReactNode;
  /** 0..1 fills the bar under the number. */
  progress?: number;
}) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-detail text-muted">{label}</span>
        {chip}
      </div>
      <div
        className={`mt-1 font-heading text-kpi font-extrabold tabular-nums ${
          tone === 'danger' ? 'text-err' : 'text-ink'
        }`}
      >
        {value}
      </div>
      {progress !== undefined && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-pill bg-tint">
          <div
            className="h-full rounded-pill bg-blue"
            style={{ width: `${String(Math.round(Math.min(1, Math.max(0, progress)) * 100))}%` }}
          />
        </div>
      )}
      {hint !== undefined && <div className="mt-1 text-xs text-placeholder">{hint}</div>}
    </>
  );

  const surface =
    tone === 'danger' ? 'border-line border-t-4 border-t-err bg-white' : 'border-line bg-white';

  if (href === undefined) {
    return <div className={`rounded-lg border p-4 ${surface}`}>{body}</div>;
  }

  return (
    <Link
      href={href}
      className={`block rounded-lg border p-4 transition-shadow hover:shadow-card-hover ${surface}`}
    >
      {body}
    </Link>
  );
}

/** A grey bar where text will be. */
function Placeholder({ width }: { width: 'short' | 'long' }) {
  return (
    <div
      className={`h-4 animate-pulse rounded-sm bg-tint ${width === 'short' ? 'w-24' : 'w-3/4'}`}
    />
  );
}

/**
 * What a screen looks like before its data has arrived.
 *
 * Rendered by each route group's `loading.tsx`, which Next shows inside the
 * shell while the page's reads are in flight. The logo stands where the
 * content will be — the owner's rule that a long "thinking" state shows the
 * brand, not a generic spinner.
 */
export function LoadingState() {
  return (
    <div role="status" aria-busy="true" aria-live="polite">
      <div className="mb-3 flex items-center gap-3">
        <img src="/argaman-logo.png" alt="" aria-hidden="true" className="h-10 w-auto opacity-80" />
        <p className="text-sm text-muted">טוען…</p>
      </div>
      <Section>
        <CardGrid>
          {['a', 'b', 'c'].map((key) => (
            <Card key={key}>
              <Placeholder width="short" />
              <div className="mt-3">
                <Placeholder width="long" />
              </div>
            </Card>
          ))}
        </CardGrid>
      </Section>
      <Section>
        <Card>
          <div className="space-y-3">
            <Placeholder width="long" />
            <Placeholder width="long" />
            <Placeholder width="short" />
          </div>
        </Card>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

export function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 text-sm">{value}</dd>
    </div>
  );
}

export function FieldGrid({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">{children}</dl>;
}

export type Tone = 'neutral' | 'positive' | 'warning' | 'danger' | 'info' | 'inverse';

/**
 * The six chip looks of the design language (Main.html "סטטוסים"):
 * planned (sky), in-progress (gold on tint), done (mint), SOS (err),
 * awaiting-payment (filled blue-deep) and cancelled (outline).
 */
const TONE_CLASSES: Readonly<Record<Tone, string>> = {
  neutral: 'border-[1.5px] border-sand bg-white text-muted',
  positive: 'bg-mint text-success-text',
  warning: 'border border-gold bg-tint text-warn-text',
  danger: 'border border-err-border bg-err-bg text-err-text',
  info: 'bg-sky text-blue-deep',
  inverse: 'bg-blue-deep text-white',
};

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  return (
    <span
      className={`inline-block rounded-pill px-2.5 py-0.5 font-heading text-xs font-bold ${TONE_CLASSES[tone]}`}
    >
      {label}
    </span>
  );
}

/** The design language's name for the same thing; `Badge` stays for old call sites. */
export const StatusChip = Badge;

/**
 * The tone a status is shown in.
 *
 * Gathered here so one idea of "this needs attention" runs through every
 * screen: a ticket waiting, an overage waiting and a delivery that failed all
 * look the same amount of urgent wherever they appear.
 */
const STATUS_TONES: Readonly<Record<string, Tone>> = {
  open: 'warning',
  pending: 'warning',
  pending_customer_approval: 'warning',
  pending_manual_approval: 'warning',
  uploaded: 'warning',
  validated: 'info',
  previewed: 'info',
  confirmed: 'info',
  assigned_to_visit: 'info',
  scheduled: 'info',
  in_progress: 'warning',
  claimed: 'info',
  en_route: 'info',
  escalated: 'danger',
  sos: 'danger',
  high: 'warning',
  failed: 'danger',
  rejected: 'danger',
  declined: 'danger',
  cancelled: 'neutral',
  incomplete: 'danger',
  unpaid: 'inverse',
  disabled: 'neutral',
  frozen: 'neutral',
  done: 'positive',
  completed: 'positive',
  resolved: 'positive',
  closed_without_service: 'warning',
  approved: 'positive',
  accepted: 'positive',
  management_reviewed: 'positive',
  paid: 'positive',
  imported: 'positive',
  active: 'positive',
  delivered: 'positive',
  sent: 'info',
  pass: 'positive',
  fail: 'danger',
  not_applicable: 'neutral',
};

export function StatusBadge({ status, label }: { status: string; label: string }) {
  return <Badge label={label} tone={STATUS_TONES[status] ?? 'neutral'} />;
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  /** Right-aligned numerals for money and counts, so columns line up. */
  numeric?: boolean;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  empty,
  rowTone,
}: {
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  empty: string;
  /** `'sos'` paints the row err-bg — the one row that must be seen first. */
  rowTone?: (row: T) => 'sos' | undefined;
}) {
  if (rows.length === 0) return <EmptyState label={empty} />;

  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-white">
      <table className="w-full border-collapse text-sm">
        <thead className="bg-base">
          <tr>
            {columns.map((column) => (
              <th
                key={column.header}
                className="border-b border-line p-2 text-start font-heading text-xs font-bold whitespace-nowrap text-muted"
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={
                rowTone?.(row) === 'sos'
                  ? 'border-t border-tint bg-err-bg'
                  : 'border-t border-tint bg-white hover:bg-base'
              }
            >
              {columns.map((column) => (
                <td
                  key={column.header}
                  className={column.numeric === true ? 'p-2 tabular-nums' : 'p-2'}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function EmptyState({ label }: { label: string }) {
  return (
    <p className="rounded-lg border border-dashed border-sand bg-white/60 p-6 text-center text-sm text-muted">
      {label}
    </p>
  );
}

export function RowLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="font-semibold text-blue-deep hover:text-blue hover:underline">
      {label}
    </Link>
  );
}

/**
 * Closing a form that a page's top button opened (`?new=1`): back to the
 * list, nothing saved. Under the form, as on the staff list's invitation
 * (owner instructions 7ה and part F).
 */
export function CancelLink({ href }: { href: string }) {
  return (
    <p className="mt-2 text-sm">
      <RowLink href={href} label="ביטול" />
    </p>
  );
}

/**
 * The same rows as a table, one card each, for a phone.
 *
 * A six-column table on a phone is a horizontal scroll with the link off the
 * edge of it. This shows each row as a short card: its heading (the link),
 * its status, and the three or four fields worth a phone's width — the same
 * `Column` definitions the table uses, so the two never say different things
 * about a row.
 */
export function StackedList<T>({
  rows,
  rowKey,
  title,
  lines,
  badge,
  empty,
}: {
  rows: readonly T[];
  rowKey: (row: T) => string;
  /** The row's heading, usually its link. */
  title: (row: T) => ReactNode;
  /** The few fields shown under the heading. */
  lines: readonly Column<T>[];
  /** The status, shown beside the heading. */
  badge?: (row: T) => ReactNode;
  empty: string;
}) {
  if (rows.length === 0) return <EmptyState label={empty} />;

  return (
    <ul className="space-y-2">
      {rows.map((row) => (
        <li key={rowKey(row)} className="rounded-lg border border-line bg-white p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-heading text-sm font-bold text-ink">{title(row)}</span>
            {badge?.(row)}
          </div>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
            {lines.map((line) => (
              <Fragment key={line.header}>
                <dt className="text-muted">{line.header}</dt>
                <dd className={line.numeric === true ? 'tabular-nums' : undefined}>
                  {line.cell(row)}
                </dd>
              </Fragment>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

/**
 * Cards on a phone, a table from `md` up.
 *
 * Both are rendered and CSS shows one of them, because this interface has no
 * client bundle to measure a viewport with — and a server cannot know the
 * width of the screen that asked. The rows are small enough that sending
 * them twice costs less than a wrong guess.
 */
export function ResponsiveList({ stacked, table }: { stacked: ReactNode; table: ReactNode }) {
  return (
    <>
      <div className="md:hidden">{stacked}</div>
      <div className="hidden md:block">{table}</div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

export interface TabOption {
  href: string;
  label: string;
  active: boolean;
}

/**
 * The blue-underline tabs of the customer card (CustomerCard.html): links,
 * because every screen here is a URL and the active tab is the page.
 */
export function TabBar({ options }: { options: readonly TabOption[] }) {
  return (
    <nav className="mb-4 flex flex-wrap gap-1 border-b border-line">
      {options.map((option) => (
        <Link
          key={option.href}
          href={option.href}
          aria-current={option.active ? 'page' : undefined}
          className={
            option.active
              ? 'min-h-btn-md border-b-[3px] border-b-blue px-4 pt-2 font-heading text-sm font-bold text-ink'
              : 'min-h-btn-md border-b-[3px] border-b-transparent px-4 pt-2 font-heading text-sm text-muted hover:text-ink'
          }
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Prose beside the content
// ---------------------------------------------------------------------------

/** A sentence beside the content: what this screen will not do, and who does it instead. */
export function Note({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-md border border-line bg-surface/60 p-3 text-sm text-body">{children}</p>
  );
}

/** Navigation that reads as an action: a link dressed as a button. */
export function LinkButton({
  href,
  label,
  tone = 'primary',
  size = 'md',
}: {
  href: string;
  label: string;
  tone?: 'primary' | 'danger' | 'secondary' | 'ghost';
  size?: ButtonSize;
}) {
  return (
    <Link href={href} className={buttonClass(tone === 'primary' ? 'primary' : tone, size)}>
      {label}
    </Link>
  );
}

/**
 * An icon-only control, always with its name for the screen reader — the
 * bell, the search, the add. 42px, the office profile's icon target.
 */
export function IconLink({
  href,
  label,
  children,
}: {
  href: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-label={label}
      title={label}
      className="inline-flex size-icon-btn items-center justify-center rounded-md border-[1.5px] border-sand bg-white text-blue-deep hover:bg-base"
    >
      {children}
    </Link>
  );
}

/**
 * The technician's photographs, from signed links that expire in minutes.
 *
 * A plain `img` rather than Next's image component on purpose: the source is
 * a short-lived signed URL on the object store, and an optimiser that fetched
 * and cached it would keep a copy past the permission that issued it.
 */
export function PhotoGrid({
  photos,
}: {
  photos: readonly { id: string; url: string; label: string }[];
}) {
  return (
    <div className="flex flex-wrap gap-3">
      {photos.map((photo) => (
        <figure key={photo.id} className="w-28">
          <img
            src={photo.url}
            alt={photo.label}
            className="h-28 w-28 rounded-md border border-line object-cover"
          />
          <figcaption className="mt-1 text-center text-xs text-muted">{photo.label}</figcaption>
        </figure>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export interface FilterOption {
  href: string;
  label: string;
  active: boolean;
}

export function FilterTabs({ options }: { options: readonly FilterOption[] }) {
  return (
    <nav className="mb-4 flex flex-wrap gap-2 text-sm">
      {options.map((option) => (
        <Link
          key={option.href}
          href={option.href}
          className={
            option.active
              ? 'rounded-sm bg-sky px-3 py-1 font-heading font-bold text-blue-deep'
              : 'rounded-sm border-[1.5px] border-sand bg-white px-3 py-1 text-body hover:bg-base'
          }
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

/**
 * Every text control in the system (owner rule 5ב): white ground, 1.5px sand
 * border, body-colour text at full contrast, placeholder in its own colour —
 * never the text's — and on focus a blue border with a 3px sky ring.
 */
const CONTROL_CLASS =
  'w-full min-h-field rounded-md border-[1.5px] border-sand bg-white px-3.5 text-sm text-body placeholder:text-placeholder outline-none focus:border-blue focus:ring-3 focus:ring-sky aria-invalid:border-err';

const LABEL_CLASS = 'mb-1 block font-heading text-sm font-bold text-ink';

export function FormCard({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action: (formData: FormData) => Promise<void>;
  children: ReactNode;
}) {
  return (
    <form action={action} className="space-y-3 rounded-lg border border-line bg-white p-4">
      <h2 className="font-heading text-sm font-bold text-ink">{title}</h2>
      {description !== undefined && <p className="text-xs text-muted">{description}</p>}
      {children}
    </form>
  );
}

export function TextField({
  name,
  label,
  type = 'text',
  required = false,
  defaultValue,
  placeholder,
  hint,
}: {
  name: string;
  label: string;
  type?: 'text' | 'date' | 'number' | 'email' | 'search';
  required?: boolean;
  defaultValue?: string;
  placeholder?: string;
  hint?: string;
}) {
  return (
    <label className="block text-sm">
      <span className={LABEL_CLASS}>{label}</span>
      <input
        name={name}
        type={type}
        required={required}
        defaultValue={defaultValue}
        placeholder={placeholder}
        className={CONTROL_CLASS}
      />
      {hint !== undefined && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

/**
 * A password box with the show/hide eye every password field must carry
 * (owner rule 5ב): a 44px control with an aria-label, flipping the input
 * between password and text.
 *
 * The flip is a few lines of plain script delegated from the document — not
 * a client component, so the interface keeps its no-client-bundle
 * arrangement. Delivered once no matter how many password fields render.
 */
export function PasswordField({
  name,
  label,
  autoComplete,
  required = true,
  trailing,
  minLength,
  hint,
}: {
  name: string;
  label: string;
  autoComplete: 'current-password' | 'new-password';
  required?: boolean;
  minLength?: number;
  hint?: string;
  /** E.g. the "שכחתי סיסמה" link, on the label's other side. */
  trailing?: ReactNode;
}) {
  /*
   * The `<label>` wraps the label text and the input, and nothing else, so
   * its accessible name names the input alone: getByLabel('סיסמה') is the
   * password box, not a group holding a link and a button. The trailing link
   * and the eye sit OUTSIDE the label, absolutely positioned over the same
   * spots they always drew in — the link at the head's end, the eye inside
   * the control — inside the `[data-password-field]` wrapper the delegated
   * script keys on (`closest`, then `querySelector('input')`, both of which
   * still resolve).
   */
  return (
    <div className="block text-sm" data-password-field>
      <div className="relative">
        <label className="block">
          <span className="mb-1 block pe-28 font-heading text-sm font-bold text-ink">{label}</span>
          <input
            name={name}
            type="password"
            required={required}
            autoComplete={autoComplete}
            {...(minLength === undefined ? {} : { minLength })}
            className={`${CONTROL_CLASS} pe-12`}
          />
        </label>
        {trailing !== undefined && <span className="absolute end-0 top-0">{trailing}</span>}
        <button
          type="button"
          aria-label="הצג סיסמה"
          aria-pressed="false"
          data-password-toggle
          className="absolute end-1 bottom-0 inline-flex h-11 w-11 items-center justify-center rounded-md text-muted hover:text-blue-deep"
        >
          <Eye aria-hidden="true" size={20} />
        </button>
      </div>
      <script
        // Plain, dependency-free, and idempotent: the first field installs the
        // delegated listener, the rest see the flag and add nothing.
        dangerouslySetInnerHTML={{
          __html: `(function(){if(window.__argamanPasswordEye)return;window.__argamanPasswordEye=true;document.addEventListener('click',function(event){var toggle=event.target&&event.target.closest?event.target.closest('[data-password-toggle]'):null;if(!toggle)return;var field=toggle.closest('[data-password-field]');var input=field?field.querySelector('input'):null;if(!input)return;var reveal=input.type==='password';input.type=reveal?'text':'password';toggle.setAttribute('aria-label',reveal?'הסתר סיסמה':'הצג סיסמה');toggle.setAttribute('aria-pressed',reveal?'true':'false');});})();`,
        }}
      />
      {hint !== undefined && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </div>
  );
}

export function TextAreaField({
  name,
  label,
  required = false,
  rows = 3,
  defaultValue,
}: {
  name: string;
  label: string;
  required?: boolean;
  rows?: number;
  defaultValue?: string;
}) {
  return (
    <label className="block text-sm">
      <span className={LABEL_CLASS}>{label}</span>
      <textarea
        name={name}
        required={required}
        rows={rows}
        defaultValue={defaultValue}
        className={`${CONTROL_CLASS} py-2.5`}
      />
    </label>
  );
}

export function SelectField({
  name,
  label,
  options,
  groups,
  defaultValue,
  required = false,
}: {
  name: string;
  label: string;
  options?: readonly { value: string; label: string }[];
  /**
   * Grouped options (round 2c principle 2) — sites under their customer,
   * record kinds under their subject — rendered as `<optgroup>`s after any
   * flat `options` (the "all" choice usually leads).
   */
  groups?: readonly {
    label: string;
    options: readonly { value: string; label: string }[];
  }[];
  defaultValue?: string;
  required?: boolean;
}) {
  return (
    <label className="block text-sm">
      <span className={LABEL_CLASS}>{label}</span>
      {/*
       * Named by its label alone. Wrapped in the label and unnamed, a select
       * takes its selected option into its name ("סניף בחרו סניף"), so neither a
       * screen reader nor getByLabel('סניף', { exact: true }) finds it by label.
       */}
      <select
        name={name}
        aria-label={label}
        defaultValue={defaultValue}
        required={required}
        className={CONTROL_CLASS}
      >
        {(options ?? []).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        {(groups ?? []).map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

/**
 * "אזור שירות": one of the areas already in use, or a new one.
 *
 * Owner instruction, part E (2026-09-27): a list rather than a text box, so
 * the person sees "ירושלים" before typing "י-ם". Choosing "אזור חדש…" opens
 * the text field for a new area, in CSS alone — the wrapper `:has()` the
 * checked option — because nothing on this interface runs in the browser.
 * `new-area` in the class below is `NEW_SERVICE_AREA` (client-core), written
 * out because the stylesheet is generated from this file's text. The server
 * action reads both fields through `serviceAreaField` (lib/forms.ts), and the
 * API stores the spelling already in use.
 */
export function ServiceAreaField({
  name,
  label = 'אזור שירות',
  areas,
  current,
  required = false,
}: {
  name: string;
  label?: string;
  /** From `GET /service-areas`; empty when it could not be read. */
  areas: readonly string[];
  /** The record's own area, preselected. */
  current?: string | null;
  /** The browser refuses "ללא אזור" (the set-up wizard, round 2a item 9). */
  required?: boolean;
}) {
  const { options, selected } = serviceAreaChoices(areas, current);
  return (
    <div className="group space-y-3">
      <SelectField
        name={name}
        label={label}
        defaultValue={selected}
        required={required}
        options={[
          { value: '', label: SERVICE_AREA_LABELS.none },
          ...options.map((area) => ({ value: area, label: area })),
          { value: NEW_SERVICE_AREA, label: SERVICE_AREA_LABELS.new },
        ]}
      />
      <div className="hidden group-has-[option[value=new-area]:checked]:block">
        <TextField
          name={`${name}_new`}
          label={SERVICE_AREA_LABELS.typed}
          hint="רק לאזור שאינו ברשימה."
        />
      </div>
    </div>
  );
}

export function CheckboxField({
  name,
  value,
  label,
  defaultChecked = false,
}: {
  name: string;
  value: string;
  label: string;
  defaultChecked?: boolean;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        name={name}
        value={value}
        defaultChecked={defaultChecked}
        className="accent-blue"
      />
      <span>{label}</span>
    </label>
  );
}

export function HiddenField({ name, value }: { name: string; value: string }) {
  return <input type="hidden" name={name} value={value} />;
}

/*
 * Dates and numbers (owner instruction, round 2a item 5, 2026-09-29): a date
 * is chosen from the browser's calendar (`type="date"`, which submits
 * `YYYY-MM-DD`), and an amount or a count brings up the digits keyboard on
 * a phone (`inputmode`). tests/unit/date-number-fields.test.ts holds every
 * form to it.
 */

export function DateField({
  name,
  label,
  required = false,
  defaultValue,
  min,
  max,
  hint,
}: {
  name: string;
  label: string;
  required?: boolean;
  /** `YYYY-MM-DD`. */
  defaultValue?: string;
  min?: string;
  max?: string;
  hint?: string;
}) {
  return (
    <label className="block text-sm">
      <span className={LABEL_CLASS}>{label}</span>
      <input
        name={name}
        type="date"
        required={required}
        defaultValue={defaultValue}
        {...(min === undefined ? {} : { min })}
        {...(max === undefined ? {} : { max })}
        className={CONTROL_CLASS}
      />
      {hint !== undefined && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

/** An hour of the day from the browser's clock picker; submits `HH:MM`. */
export function TimeField({
  name,
  label,
  required = false,
  defaultValue,
  hint,
}: {
  name: string;
  label: string;
  required?: boolean;
  defaultValue?: string;
  hint?: string;
}) {
  return (
    <label className="block text-sm">
      <span className={LABEL_CLASS}>{label}</span>
      <input
        name={name}
        type="time"
        required={required}
        defaultValue={defaultValue}
        className={CONTROL_CLASS}
      />
      {hint !== undefined && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

/**
 * An amount (`kind="decimal"`) or a count (`kind="integer"`).
 *
 * An amount stays a text box with the decimal keyboard, not `type="number"`:
 * the forms prefill amounts as the screens show them ("2,400"), and
 * `normaliseAmount` reads the grouping back out (lib/forms.ts). A count is a
 * number box.
 */
export function NumberField({
  name,
  label,
  kind,
  required = false,
  defaultValue,
  placeholder,
  hint,
  min,
  max,
}: {
  name: string;
  label: string;
  kind: 'decimal' | 'integer';
  required?: boolean;
  defaultValue?: string;
  placeholder?: string;
  hint?: string;
  min?: number;
  max?: number;
}) {
  return (
    <label className="block text-sm">
      <span className={LABEL_CLASS}>{label}</span>
      <input
        name={name}
        type={kind === 'integer' ? 'number' : 'text'}
        inputMode={kind === 'integer' ? 'numeric' : 'decimal'}
        {...(kind === 'integer' ? { step: 1 } : {})}
        {...(min === undefined ? {} : { min })}
        {...(max === undefined ? {} : { max })}
        required={required}
        defaultValue={defaultValue}
        placeholder={placeholder}
        className={CONTROL_CLASS}
      />
      {hint !== undefined && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

/**
 * One choice of a few, shown whole — "מתי" on the ticket forms (round 2a
 * item 2). Plain radio buttons in a fieldset, so it submits with no script;
 * a `peer` class on each input lets a sibling note react to the choice in
 * CSS alone.
 */
export function RadioGroupField({
  name,
  legend,
  options,
  defaultValue,
  hint,
}: {
  name: string;
  legend: string;
  options: readonly { value: string; label: string; description?: string }[];
  defaultValue: string;
  hint?: string;
}) {
  return (
    <fieldset className="space-y-2 text-sm">
      <legend className={LABEL_CLASS}>{legend}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className="flex min-h-field cursor-pointer items-start gap-3 rounded-md border-[1.5px] border-sand bg-white px-3.5 py-2.5 has-[:checked]:border-blue has-[:checked]:bg-sky"
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            defaultChecked={option.value === defaultValue}
            required
            className="mt-1 accent-blue"
          />
          <span className="block">
            <span className="block font-heading font-bold text-ink">{option.label}</span>
            {option.description !== undefined && (
              <span className="block text-xs text-muted">{option.description}</span>
            )}
          </span>
        </label>
      ))}
      {hint !== undefined && <span className="block text-xs text-muted">{hint}</span>}
    </fieldset>
  );
}

export function SubmitButton({
  label,
  tone = 'primary',
  size = 'md',
}: {
  label: string;
  tone?: 'primary' | 'danger';
  size?: ButtonSize;
}) {
  return (
    <button type="submit" className={buttonClass(tone, size)}>
      {label}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Failure
// ---------------------------------------------------------------------------

/**
 * What the API said, rather than a generic apology.
 *
 * The messages the API returns are written to be shown to a person
 * (API_CONTRACTS.md §2), so they are shown. The request id goes with them,
 * because that is what turns a telephone call about "an error" into a line in
 * a server log.
 */
export function ErrorPanel({ error }: { error: unknown }) {
  const apiError = error instanceof ApiClientError ? error : null;

  return (
    <section className="rounded-lg border border-err-border bg-err-bg p-4 text-sm">
      <p className="font-heading font-bold text-err-text">
        {apiError?.message ?? 'אירעה שגיאה בטעינת הנתונים.'}
      </p>
      {apiError?.requestId !== undefined && (
        <p className="mt-1 text-xs text-err-text/80">מזהה בקשה: {apiError.requestId}</p>
      )}
    </section>
  );
}

/**
 * A refusal a form came back with.
 *
 * Forms report failure through the query string rather than through client
 * state, because the whole interface is server-rendered and a redirect is the
 * only thing a server action can hand back without turning the page into a
 * client component.
 */
export function FormError({ code }: { code: string | undefined }) {
  if (code === undefined || code === '') return null;

  return (
    <p className="rounded-md border border-err-border bg-err-bg p-2 text-sm text-err-text">
      {ERROR_LABELS[code] ?? 'הפעולה נכשלה.'}
    </p>
  );
}

/** Says a thing was done, after a redirect back to the same screen. */
export function FormSuccess({ message }: { message: string | undefined }) {
  if (message === undefined || message === '') return null;

  return <p className="rounded-md bg-mint p-2 text-sm text-success-text">{message}</p>;
}

/**
 * A note that an area is deliberately unbuilt, with the reason.
 *
 * Used where an endpoint exists but a business decision or a credential does
 * not — an empty screen with no explanation reads as a bug, and the office
 * should be able to see that somebody knows.
 */
export function BlockedNotice({ title, detail }: { title: string; detail: string }) {
  return (
    <section className="rounded-lg border border-gold bg-tint p-4 text-sm">
      <p className="font-heading font-bold text-warn-text">{title}</p>
      <p className="mt-1 text-warn-text/90">{detail}</p>
    </section>
  );
}

/**
 * The connectivity strip of the design language. On the web the network is
 * assumed; the strip exists for parity with the phone and for the offline
 * reconciliation screens that talk about queued work.
 */
export function OfflineBanner({
  state,
  pending = 0,
}: {
  state: 'offline' | 'syncing';
  pending?: number;
}) {
  if (state === 'syncing') {
    return (
      <p className="rounded-md bg-sky px-3.5 py-2 font-heading text-detail font-bold text-blue-deep">
        מסנכרן…
      </p>
    );
  }
  return (
    <p className="rounded-md border border-gold bg-tint px-3.5 py-2 font-heading text-detail font-bold text-warn-text">
      אופליין · {String(pending)} פעולות ממתינות
    </p>
  );
}

// ---------------------------------------------------------------------------
// Working quickly
//
// The CRM screens are operated between telephone calls, on a desktop and on a
// narrow browser, and the difference between a lead being followed up and
// forgotten is often how many taps it takes. These pieces exist so the common
// acts — move a stage, set a follow-up, write two lines — cost one submission
// rather than a form, a page and a confirmation.
//
// None of them is interactive in the React sense. They are plain forms with
// one button each, which is what lets a server-rendered interface with no
// client bundle still feel immediate.
// ---------------------------------------------------------------------------

/**
 * One act, one button.
 *
 * A whole form collapsed into a single control: the values ride as hidden
 * fields and the button is the only thing on screen. Several sit side by side
 * as a row of choices — the stages a lead can move to next, the three dates a
 * follow-up is usually set for.
 */
export function QuickAction({
  action,
  label,
  values,
  tone = 'secondary',
}: {
  action: (formData: FormData) => Promise<void>;
  label: string;
  values?: Readonly<Record<string, string>>;
  tone?: 'primary' | 'secondary' | 'danger';
}) {
  return (
    <form action={action} className="inline">
      {Object.entries(values ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <button type="submit" className={buttonClass(tone, 'sm')}>
        {label}
      </button>
    </form>
  );
}

/** A row of quick actions that wraps rather than overflowing a phone. */
export function ActionRow({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

/**
 * A form with no card around it.
 *
 * For the two-field things that belong beside an action row rather than in a
 * panel of their own: a note, a date, a reason.
 */
export function InlineForm({
  action,
  children,
}: {
  action: (formData: FormData) => Promise<void>;
  children: ReactNode;
}) {
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      {children}
    </form>
  );
}

/**
 * Telephoning or messaging the person, from the record.
 *
 * A plain anchor, because `tel:` and `https://wa.me/…` are what the operating
 * system already knows how to open — on a desk telephone integration, on a
 * mobile browser, in the WhatsApp desktop application. Anything cleverer would
 * need a client bundle to do something the browser does for free.
 *
 * Rendered as nothing at all when there is no number, rather than as a link
 * that opens a conversation with whoever owns the mangled one.
 */
export function ContactAction({ href, label }: { href: string | null; label: string }) {
  if (href === null) return null;

  return (
    <a href={href} className={buttonClass('secondary', 'sm')}>
      {label}
    </a>
  );
}

/**
 * A telephone number you can press (owner instruction 8, 2026-09-24).
 *
 * The business rings from private mobile phones, so a `tel:` link is the
 * whole integration: on a phone it dials, on a computer it hands the number to
 * whatever the computer uses. The number is shown as it was typed, left to
 * right; a value too short to be a number is shown as plain text.
 */
/**
 * A small red circle (finding 8, 2026-10-01): an open emergency rides the
 * thing beside it. It vanishes when the call closes.
 */
export function RedDot() {
  return (
    <span
      aria-label="קריאת חירום פתוחה"
      title="קריאת חירום פתוחה"
      className="inline-block h-2.5 w-2.5 shrink-0 rounded-pill bg-err-text"
    />
  );
}

export function PhoneLink({ phone }: { phone: string | null | undefined }) {
  if (phone == null || phone.trim() === '') return <>—</>;
  const href = telephoneHref(phone);
  if (href === null) return <>{phone}</>;
  return (
    <a
      href={href}
      dir="ltr"
      className="font-semibold text-blue-deep hover:text-blue hover:underline"
    >
      {phone}
    </a>
  );
}

export function DateTimeField({
  name,
  label,
  defaultValue,
  hint,
}: {
  name: string;
  label: string;
  defaultValue?: string;
  hint?: string;
}) {
  return (
    <label className="block text-sm">
      <span className={LABEL_CLASS}>{label}</span>
      <input
        type="datetime-local"
        name={name}
        defaultValue={defaultValue}
        className={CONTROL_CLASS}
      />
      {hint !== undefined && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export interface TimelineEntry {
  id: string;
  title: string;
  detail?: string | null;
  body?: string | null;
  at: string;
  who?: string | null;
}

/**
 * What happened, newest first.
 *
 * The CRM's own history, and deliberately not the audit log: this is what
 * somebody reads before picking up the telephone, so it is phrased as a
 * sequence of acts rather than as a table of field changes.
 */
export function Timeline({ entries }: { entries: readonly TimelineEntry[] }) {
  if (entries.length === 0) {
    return <EmptyState label="אין עדיין היסטוריה." />;
  }

  return (
    <ol className="space-y-2">
      {entries.map((entry) => (
        <li key={entry.id} className="rounded-lg border border-line bg-white p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-heading text-sm font-bold text-ink">{entry.title}</span>
            <span className="text-xs text-placeholder">
              {entry.at}
              {entry.who == null ? '' : ` · ${entry.who}`}
            </span>
          </div>
          {entry.detail == null ? null : <p className="mt-1 text-xs text-muted">{entry.detail}</p>}
          {entry.body == null ? null : (
            <p className="mt-1 text-sm whitespace-pre-wrap">{entry.body}</p>
          )}
        </li>
      ))}
    </ol>
  );
}
