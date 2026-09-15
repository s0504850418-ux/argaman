import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { listOfflineReconciliation, resolveOfflineReconciliation } from '@argaman/api-client';
import type { OfflineReconciliationItem } from '@argaman/api-client';
import { OFFLINE_RECONCILIATION_STATUSES } from '@argaman/shared-types';
import type { OfflineReconciliationStatus } from '@argaman/shared-types';

import {
  Card,
  ErrorPanel,
  Field,
  FieldGrid,
  FilterTabs,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  PageHeader,
  RowLink,
  SelectField,
  StatusBadge,
  SubmitButton,
  TextAreaField,
} from '@/components/ui';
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
 * Offline work nobody could send (OFFLINE_SYNC_SPEC.md §7).
 *
 * A technician's phone held changes that never reached the server, and the
 * person they belonged to can no longer send them — the account was disabled,
 * or the phone passed to somebody else. The app handed them here instead of
 * deleting them. Nothing on this screen applies anything: the office opens the
 * ticket or the visit, does what still makes sense there, and records here
 * what it did.
 */

const BACK = '/reconciliation';

function isStatus(value: string | undefined): value is OfflineReconciliationStatus {
  return (
    value !== undefined && (OFFLINE_RECONCILIATION_STATUSES as readonly string[]).includes(value)
  );
}

async function resolve(formData: FormData) {
  'use server';

  const id = textField(formData, 'item_id');
  const outcome = textField(formData, 'outcome');
  const note = textField(formData, 'note');

  if ((outcome !== 'applied_manually' && outcome !== 'dismissed') || note === '' || id === '') {
    redirect(withError(BACK, 'RECONCILIATION_NOTE_REQUIRED'));
  }

  const failure = await runAction(async () => {
    await resolveOfflineReconciliation(serverApiClient(), id, { outcome, note });
  });

  revalidatePath(BACK);
  if (failure !== null) redirect(withError(BACK, failure));
  redirect(withDone(BACK));
}

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; error?: string; done?: string }>;
}) {
  const params = await searchParams;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin', 'office_staff'])) {
    return (
      <>
        <PageHeader title="עבודה שלא סונכרנה" />
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            המסך פתוח למשרד ולהנהלה בלבד.
          </p>
        </Card>
      </>
    );
  }

  const status = isStatus(params.status) ? params.status : 'pending';

  let items: OfflineReconciliationItem[];
  try {
    items = (await listOfflineReconciliation(serverApiClient(), { status, limit: 100 })).items;
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }

  return (
    <>
      <PageHeader
        title="עבודה שלא סונכרנה"
        description="שינויים שנשארו בטלפון של טכנאי שכבר לא יכול לשלוח אותם. הם לא הוחלו אוטומטית: יש לבדוק, לבצע במסך הרלוונטי אם זה עדיין נכון, ולתעד."
      />

      <FilterTabs
        options={OFFLINE_RECONCILIATION_STATUSES.map((value) => ({
          href: `${BACK}?status=${value}`,
          label: OFFLINE_RECONCILIATION_STATUS_LABELS[value],
          active: value === status,
        }))}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'הטיפול נרשם.' : undefined} />

      {items.length === 0 ? (
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">אין פריטים במצב הזה.</p>
        </Card>
      ) : null}

      <div className="grid gap-3">
        {items.map((item) => {
          const href = offlineItemHref(item);
          return (
            <Card key={item.id}>
              <div className="mb-3 flex items-center justify-between gap-2">
                <p className="text-sm font-medium">{describeOfflineItem(item)}</p>
                <StatusBadge
                  status={item.status}
                  label={OFFLINE_RECONCILIATION_STATUS_LABELS[item.status]}
                />
              </div>
              <FieldGrid>
                <Field label="של" value={orDash(item.original_employee_name)} />
                <Field label="נעשה במכשיר" value={formatInstant(item.client_timestamp)} />
                <Field label="הועבר על ידי" value={item.submitted_by_name} />
                <Field label="הועבר" value={formatInstant(item.created_at)} />
                <Field label="שגיאה אחרונה במכשיר" value={orDash(item.last_error)} />
                <Field
                  label="פתיחה"
                  value={href === null ? orDash(null) : <RowLink href={href} label="מעבר למסך" />}
                />
                {item.resolution_note !== null && (
                  <Field label="תיעוד הטיפול" value={item.resolution_note} />
                )}
              </FieldGrid>

              {item.status === 'pending' && (
                <div className="mt-3">
                  <FormCard title="רישום טיפול" action={resolve}>
                    <HiddenField name="item_id" value={item.id} />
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
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </>
  );
}
