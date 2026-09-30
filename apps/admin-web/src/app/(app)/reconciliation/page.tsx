import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { listOfflineReconciliation, resolveOfflineReconciliation } from '@argaman/api-client';
import type { OfflineReconciliationItem } from '@argaman/api-client';
import { OFFLINE_RECONCILIATION_STATUSES } from '@argaman/shared-types';
import type { OfflineReconciliationStatus } from '@argaman/shared-types';

import {
  CancelLink,
  Card,
  EmptyState,
  ErrorPanel,
  Field,
  FieldGrid,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  StatusBadge,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
import { FilterPanel, NavRow, NavRows } from '@/components/entity-ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant, orDash } from '@/lib/format';
import { runAction, textField, withDone, withError } from '@/lib/forms';
import {
  OFFLINE_RECONCILIATION_STATUS_LABELS,
  describeOfflineItem,
  offlineItemHref,
} from '@/lib/offline-reconciliation';

export const dynamic = 'force-dynamic';

/**
 * Offline work nobody could send (OFFLINE_SYNC_SPEC.md §7), in the round-2c
 * list language: compact rows, and one item opened at a time (`?item=…`) with
 * its facts, its last error, and the two acts — go to the screen where it can
 * be applied by hand, and record here what was done.
 *
 * A technician's phone held changes that never reached the server, and the
 * person they belonged to can no longer send them — the account was disabled,
 * or the phone passed to somebody else. The app handed them here instead of
 * deleting them. Nothing on this screen applies anything: the office opens the
 * ticket or the visit, does what still makes sense there, and records here
 * what it did. The queue itself is untouched by this screen's arrangement.
 *
 * The Hebrew naming of each item ("שינוי סטטוס ביקור ל־בביצוע") lives in this
 * application's own lib/offline-reconciliation.ts — the same wording the
 * phone's copy uses, kept locally so neither surface imports the other.
 */

const BACK = '/reconciliation';

function isStatus(value: string | undefined): value is OfflineReconciliationStatus {
  return (
    value !== undefined && (OFFLINE_RECONCILIATION_STATUSES as readonly string[]).includes(value)
  );
}

function listHref(status: OfflineReconciliationStatus, item?: string, resolve?: boolean): string {
  const query = new URLSearchParams();
  if (status !== 'pending') query.set('status', status);
  if (item !== undefined) query.set('item', item);
  if (resolve === true) query.set('resolve', '1');
  const text = query.toString();
  return text === '' ? BACK : `${BACK}?${text}`;
}

async function resolve(formData: FormData) {
  'use server';

  const id = textField(formData, 'item_id');
  const back = textField(formData, 'back');
  const outcome = textField(formData, 'outcome');
  const note = textField(formData, 'note');

  // The server refuses a mark without documentation; the form says so too,
  // and this keeps the refusal readable when the browser was bypassed.
  if ((outcome !== 'applied_manually' && outcome !== 'dismissed') || note === '' || id === '') {
    redirect(withError(back === '' ? BACK : back, 'RECONCILIATION_NOTE_REQUIRED'));
  }

  const failure = await runAction(async () => {
    await resolveOfflineReconciliation(serverApiClient(), id, { outcome, note });
  });

  revalidatePath(BACK);
  if (failure !== null) redirect(withError(back === '' ? BACK : back, failure));
  redirect(withDone(BACK));
}

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    item?: string;
    resolve?: string;
    error?: string;
    done?: string;
  }>;
}) {
  const params = await searchParams;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin', 'office_staff'])) {
    return (
      <>
        <PageHeader title="עבודה שממתינה לשליחה" />
        <Card>
          <p className="text-sm text-muted">המסך פתוח למשרד ולהנהלה בלבד.</p>
        </Card>
      </>
    );
  }

  const status = isStatus(params.status) ? params.status : 'pending';
  const resolving = params.resolve === '1';

  let items: OfflineReconciliationItem[];
  try {
    items = (await listOfflineReconciliation(serverApiClient(), { status, limit: 100 })).items;
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }

  const opened =
    params.item === undefined ? undefined : items.find((item) => item.id === params.item);

  return (
    <>
      <PageHeader
        title="עבודה שממתינה לשליחה"
        description="שינויים שנשארו בטלפון של טכנאי שכבר לא יכול לשלוח אותם. הם לא הוחלו אוטומטית: יש לבדוק, לבצע במסך הרלוונטי אם זה עדיין נכון, ולתעד."
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'הטיפול נרשם.' : undefined} />

      <div className="mb-4">
        <FilterPanel action={BACK} activeCount={status === 'pending' ? 0 : 1} clearHref={BACK}>
          <div className="max-w-md">
            <SelectField
              name="status"
              label="סטטוס"
              defaultValue={status}
              options={OFFLINE_RECONCILIATION_STATUSES.map((value) => ({
                value,
                label: OFFLINE_RECONCILIATION_STATUS_LABELS[value],
              }))}
            />
          </div>
        </FilterPanel>
      </div>

      {/* The opened item: the facts, the error, and the two acts. */}
      {opened !== undefined && (
        <Section title="הפריט שנבחר">
          <Card>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">{describeOfflineItem(opened)}</p>
              <StatusBadge
                status={opened.status}
                label={OFFLINE_RECONCILIATION_STATUS_LABELS[opened.status]}
              />
            </div>
            <FieldGrid>
              <Field label="של" value={orDash(opened.original_employee_name)} />
              <Field label="נעשה במכשיר" value={formatInstant(opened.client_timestamp)} />
              <Field label="הועבר על ידי" value={opened.submitted_by_name} />
              <Field label="מתי הועבר" value={formatInstant(opened.created_at)} />
              {opened.resolution_note !== null && (
                <Field label="תיעוד הטיפול" value={opened.resolution_note} />
              )}
            </FieldGrid>

            {opened.last_error !== null && (
              <p className="mt-3 rounded-md border border-err-border bg-err-bg p-2 text-sm text-err-text">
                השגיאה האחרונה במכשיר: {opened.last_error}
              </p>
            )}

            {!resolving && (
              <div className="mt-3">
                <NavRows>
                  {offlineItemHref(opened) !== null && (
                    <NavRow
                      href={offlineItemHref(opened) ?? BACK}
                      title="מעבר למסך"
                      explanation="הקריאה או הביקור שהשינוי שייך אליהם — שם מבצעים אותו אם הוא עדיין נכון."
                    />
                  )}
                  {opened.status === 'pending' && (
                    <NavRow
                      href={listHref(status, opened.id, true)}
                      title="רישום טיפול"
                      explanation="מה נעשה בפועל, עם תיעוד חובה. הפריט יורד מרשימת הממתינים."
                    />
                  )}
                </NavRows>
              </div>
            )}

            {resolving && opened.status === 'pending' && (
              <div className="mt-3">
                <FormCard title="רישום טיפול" action={resolve}>
                  <HiddenField name="item_id" value={opened.id} />
                  <HiddenField name="back" value={listHref(status, opened.id, true)} />
                  <SelectField
                    name="outcome"
                    label="מה נעשה"
                    required
                    options={[
                      { value: 'applied_manually', label: 'בוצע ידנית במסך הרלוונטי' },
                      { value: 'dismissed', label: 'לא רלוונטי עוד — נסגר ללא החלה' },
                    ]}
                  />
                  <TextAreaField name="note" label="תיעוד (חובה)" required rows={2} />
                  <SubmitButton label="רישום" />
                </FormCard>
                <CancelLink href={listHref(status, opened.id)} />
              </div>
            )}
          </Card>
          <p className="mt-2 text-sm">
            <RowLink href={listHref(status)} label="חזרה לרשימה" />
          </p>
        </Section>
      )}

      {items.length === 0 ? (
        <EmptyState label="אין פריטים במצב הזה." />
      ) : (
        <ul className="space-y-1">
          {items.map((item) => (
            <li key={item.id} className="rounded-md border border-line bg-white px-3.5 py-2">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <RowLink href={listHref(status, item.id)} label={describeOfflineItem(item)} />
                <StatusBadge
                  status={item.status}
                  label={OFFLINE_RECONCILIATION_STATUS_LABELS[item.status]}
                />
              </div>
              <p className="mt-0.5 text-xs text-muted">
                של {orDash(item.original_employee_name)} · הועבר על ידי {item.submitted_by_name} ·{' '}
                {formatInstant(item.created_at)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
