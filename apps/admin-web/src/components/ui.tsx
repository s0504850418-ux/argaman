import Link from 'next/link';
import { Fragment } from 'react';
import type { ReactNode } from 'react';

import { ApiClientError } from '@argaman/api-client';
import { NEW_SERVICE_AREA, SERVICE_AREA_LABELS, serviceAreaChoices } from '@argaman/client-core';

import { telephoneHref } from '@/lib/crm';
import { ERROR_LABELS } from '@/lib/labels';

/**
 * The whole visual vocabulary of the Admin interface, in one file.
 *
 * Every screen is written in terms of these pieces and none of them writes a
 * Tailwind class of its own. That is the point: the Argaman design system has
 * not been decided yet, and when it is, this file changes and the twenty
 * screens that compose it do not. A screen that reached for its own colour
 * would be a screen that has to be rewritten twice.
 *
 * Everything here is a server component. Nothing holds state, nothing is
 * interactive beyond a link or a form submission, and no `use client`
 * directive appears anywhere in the interface — the session and the access
 * token stay on the server, which is the arrangement the app was built with
 * and not something to relax for a nicer widget.
 *
 * Right-to-left is structural rather than a stylesheet override: the document
 * carries `dir="rtl"` and every spacing utility here is logical (`ms-`, `me-`,
 * `border-e`, `text-start`), so nothing needs mirroring by hand.
 */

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
        <Link href={backHref} className="text-sm text-violet-700 dark:text-violet-400">
          {backLabel ?? 'חזרה'}
        </Link>
      )}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {actions}
      </div>
      {description !== undefined && (
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">{description}</p>
      )}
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
          {title !== undefined && <h2 className="text-sm font-semibold">{title}</h2>}
          {actions}
        </div>
      )}
      {description !== undefined && (
        <p className="mb-2 text-sm text-neutral-600 dark:text-neutral-400">{description}</p>
      )}
      {children}
    </section>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      {children}
    </div>
  );
}

export function CardGrid({ children }: { children: ReactNode }) {
  return <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div>;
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
  const body = (
    <>
      <div className="text-sm text-neutral-600 dark:text-neutral-400">{label}</div>
      <div
        className={`mt-1 text-2xl font-semibold tabular-nums ${tone === 'danger' ? 'text-red-700 dark:text-red-300' : ''}`}
      >
        {value}
      </div>
      {hint !== undefined && (
        <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-500">{hint}</div>
      )}
    </>
  );

  const surface =
    tone === 'danger'
      ? 'border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/40'
      : 'border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900';

  if (href === undefined) {
    return <div className={`rounded-lg border p-4 ${surface}`}>{body}</div>;
  }

  return (
    <Link
      href={href}
      className={`block rounded-lg border p-4 hover:border-violet-400 dark:hover:border-violet-700 ${surface}`}
    >
      {body}
    </Link>
  );
}

/** A grey bar where text will be. */
function Placeholder({ width }: { width: 'short' | 'long' }) {
  return (
    <div
      className={`h-4 animate-pulse rounded bg-neutral-200 dark:bg-neutral-800 ${
        width === 'short' ? 'w-24' : 'w-3/4'
      }`}
    />
  );
}

/**
 * What a screen looks like before its data has arrived.
 *
 * Rendered by each route group's `loading.tsx`, which Next shows inside the
 * shell while the page's reads are in flight — so the menu paints and can be
 * used before the API has answered, instead of a blank tab until it has. It
 * claims nothing about the screen to come beyond its shape.
 */
export function LoadingState() {
  return (
    <div role="status" aria-busy="true" aria-live="polite">
      <div className="mb-2 h-8 w-48 animate-pulse rounded-md bg-neutral-200 dark:bg-neutral-800" />
      <p className="text-sm text-neutral-500 dark:text-neutral-400">טוען…</p>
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
      <dt className="text-xs text-neutral-500 dark:text-neutral-400">{label}</dt>
      <dd className="mt-0.5 text-sm">{value}</dd>
    </div>
  );
}

export function FieldGrid({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">{children}</dl>;
}

export type Tone = 'neutral' | 'positive' | 'warning' | 'danger' | 'info';

const TONE_CLASSES: Readonly<Record<Tone, string>> = {
  neutral: 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300',
  positive: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  warning: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300',
  danger: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  info: 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300',
};

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  return (
    <span
      className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${TONE_CLASSES[tone]}`}
    >
      {label}
    </span>
  );
}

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
  in_progress: 'info',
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
  unpaid: 'warning',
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
}: {
  columns: readonly Column<T>[];
  rows: readonly T[];
  rowKey: (row: T) => string;
  empty: string;
}) {
  if (rows.length === 0) return <EmptyState label={empty} />;

  return (
    <div className="overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
      <table className="w-full border-collapse text-sm">
        <thead className="bg-neutral-50 dark:bg-neutral-900">
          <tr>
            {columns.map((column) => (
              <th key={column.header} className="p-2 text-start font-medium whitespace-nowrap">
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className="border-t border-neutral-100 bg-white hover:bg-neutral-50 dark:border-neutral-900 dark:bg-neutral-950 dark:hover:bg-neutral-900"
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
    <p className="rounded-lg border border-dashed border-neutral-300 p-6 text-center text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-400">
      {label}
    </p>
  );
}

export function RowLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="text-violet-700 hover:underline dark:text-violet-400">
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
        <li
          key={rowKey(row)}
          className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-sm font-medium">{title(row)}</span>
            {badge?.(row)}
          </div>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
            {lines.map((line) => (
              <Fragment key={line.header}>
                <dt className="text-neutral-500 dark:text-neutral-400">{line.header}</dt>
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
// Prose beside the content
// ---------------------------------------------------------------------------

/** A sentence beside the content: what this screen will not do, and who does it instead. */
export function Note({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-md bg-neutral-100 p-3 text-sm text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
      {children}
    </p>
  );
}

/** Navigation that reads as an action: a link dressed as the primary or the danger button. */
export function LinkButton({
  href,
  label,
  tone = 'primary',
}: {
  href: string;
  label: string;
  tone?: 'primary' | 'danger';
}) {
  return (
    <Link
      href={href}
      className={
        tone === 'danger'
          ? 'inline-block rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800'
          : 'inline-block rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900'
      }
    >
      {label}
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
          <img src={photo.url} alt={photo.label} className="h-28 w-28 rounded-md object-cover" />
          <figcaption className="mt-1 text-center text-xs text-neutral-500 dark:text-neutral-400">
            {photo.label}
          </figcaption>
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
              ? 'rounded-md bg-neutral-900 px-3 py-1 text-white dark:bg-neutral-100 dark:text-neutral-900'
              : 'rounded-md border border-neutral-300 px-3 py-1 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800'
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

const CONTROL_CLASS =
  'w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-800';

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
    <form
      action={action}
      className="space-y-3 rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900"
    >
      <h2 className="text-sm font-semibold">{title}</h2>
      {description !== undefined && (
        <p className="text-xs text-neutral-600 dark:text-neutral-400">{description}</p>
      )}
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
      <span className="mb-1 block">{label}</span>
      <input
        name={name}
        type={type}
        required={required}
        defaultValue={defaultValue}
        placeholder={placeholder}
        className={CONTROL_CLASS}
      />
      {hint !== undefined && (
        <span className="mt-1 block text-xs text-neutral-500 dark:text-neutral-400">{hint}</span>
      )}
    </label>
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
      <span className="mb-1 block">{label}</span>
      <textarea
        name={name}
        required={required}
        rows={rows}
        defaultValue={defaultValue}
        className={CONTROL_CLASS}
      />
    </label>
  );
}

export function SelectField({
  name,
  label,
  options,
  defaultValue,
  required = false,
}: {
  name: string;
  label: string;
  options: readonly { value: string; label: string }[];
  defaultValue?: string;
  required?: boolean;
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block">{label}</span>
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
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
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
}: {
  name: string;
  label?: string;
  /** From `GET /service-areas`; empty when it could not be read. */
  areas: readonly string[];
  /** The record's own area, preselected. */
  current?: string | null;
}) {
  const { options, selected } = serviceAreaChoices(areas, current);
  return (
    <div className="group space-y-3">
      <SelectField
        name={name}
        label={label}
        defaultValue={selected}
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
      <input type="checkbox" name={name} value={value} defaultChecked={defaultChecked} />
      <span>{label}</span>
    </label>
  );
}

export function HiddenField({ name, value }: { name: string; value: string }) {
  return <input type="hidden" name={name} value={value} />;
}

export function SubmitButton({
  label,
  tone = 'primary',
}: {
  label: string;
  tone?: 'primary' | 'danger';
}) {
  return (
    <button
      type="submit"
      className={
        tone === 'danger'
          ? 'rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-800'
          : 'rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900'
      }
    >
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
    <section className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm dark:border-red-900 dark:bg-red-950">
      <p className="font-medium text-red-800 dark:text-red-300">
        {apiError?.message ?? 'אירעה שגיאה בטעינת הנתונים.'}
      </p>
      {apiError?.requestId !== undefined && (
        <p className="mt-1 text-xs text-red-700 dark:text-red-400">
          מזהה בקשה: {apiError.requestId}
        </p>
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
    <p className="rounded-md bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
      {ERROR_LABELS[code] ?? 'הפעולה נכשלה.'}
    </p>
  );
}

/** Says a thing was done, after a redirect back to the same screen. */
export function FormSuccess({ message }: { message: string | undefined }) {
  if (message === undefined || message === '') return null;

  return (
    <p className="rounded-md bg-green-50 p-2 text-sm text-green-800 dark:bg-green-950 dark:text-green-300">
      {message}
    </p>
  );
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
    <section className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-900 dark:bg-amber-950">
      <p className="font-medium text-amber-900 dark:text-amber-200">{title}</p>
      <p className="mt-1 text-amber-800 dark:text-amber-300">{detail}</p>
    </section>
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
  const className =
    tone === 'primary'
      ? 'rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900'
      : tone === 'danger'
        ? 'rounded-md border border-red-300 px-3 py-1.5 text-sm font-medium text-red-800 hover:bg-red-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950'
        : 'rounded-md border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800';

  return (
    <form action={action} className="inline">
      {Object.entries(values ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <button type="submit" className={className}>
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
    <a
      href={href}
      className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
    >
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
export function PhoneLink({ phone }: { phone: string | null | undefined }) {
  if (phone == null || phone.trim() === '') return <>—</>;
  const href = telephoneHref(phone);
  if (href === null) return <>{phone}</>;
  return (
    <a href={href} dir="ltr" className="text-violet-700 hover:underline dark:text-violet-400">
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
      <span className="mb-1 block font-medium">{label}</span>
      <input
        type="datetime-local"
        name={name}
        defaultValue={defaultValue}
        className={CONTROL_CLASS}
      />
      {hint !== undefined && (
        <span className="mt-1 block text-xs text-neutral-500 dark:text-neutral-400">{hint}</span>
      )}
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
        <li
          key={entry.id}
          className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-sm font-medium">{entry.title}</span>
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              {entry.at}
              {entry.who == null ? '' : ` · ${entry.who}`}
            </span>
          </div>
          {entry.detail == null ? null : (
            <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400">{entry.detail}</p>
          )}
          {entry.body == null ? null : (
            <p className="mt-1 text-sm whitespace-pre-wrap">{entry.body}</p>
          )}
        </li>
      ))}
    </ol>
  );
}
