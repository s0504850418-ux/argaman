import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  createMaintenanceItem,
  createMaintenanceSurcharge,
  createSosTriggerReason,
  getMaintenanceCatalog,
  updateMaintenanceItem,
  updateMaintenanceSurcharge,
  updateMaintenanceTier,
  updateSosTriggerReason,
} from '@argaman/api-client';
import type {
  MaintenanceCatalog,
  MaintenanceItem,
  MaintenanceSurcharge,
  MaintenanceTier,
  SosTriggerReason,
} from '@argaman/api-client';
import { maintenanceTierSummary } from '@argaman/client-core';

import {
  Badge,
  CancelLink,
  CheckboxField,
  DataTable,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  Note,
  NumberField,
  PageHeader,
  Section,
  SelectField,
  SubmitButton,
  TextField,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatAmount, formatMoney } from '@/lib/format';
import {
  booleanField,
  moneyField,
  optionalTextField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * The maintenance catalog (DECISIONS.md §36): tiers A/B/C, the work each one
 * includes, fixed-price surcharges and the reasons an emergency call is opened.
 *
 * Every member of staff reads it; management edits it (routes/maintenance-
 * catalog.ts). The three tiers are edited, never added. Items, surcharges and
 * reasons are added and retired, never deleted.
 *
 * Stage 1: a reference list. Nothing is charged from it, and it does not yet
 * take hours off a site's monthly quota — that is a money rule the owner has
 * still to approve, and the note on the screen says so.
 */

const PATH = '/maintenance-catalog';

const INPUT = 'rounded-md border border-sand bg-white px-2 py-1.5 text-sm';

/** `reopen` is the form a refusal returns to, so the reason is read beside it. */
function finish(failure: string | null, reopen: string = PATH): never {
  revalidatePath(PATH);
  if (failure !== null) redirect(withError(reopen, failure));
  redirect(withDone(PATH));
}

/** A limit field: empty means "not limited". */
function limitField(formData: FormData, name: string): number | null {
  const value = textField(formData, name);
  return value === '' ? null : Number(value);
}

async function saveTier(formData: FormData) {
  'use server';
  finish(
    await runAction(async () => {
      await updateMaintenanceTier(serverApiClient(), textField(formData, 'tier_id'), {
        name: textField(formData, 'name'),
        max_items: limitField(formData, 'max_items'),
        max_repairs_per_item: limitField(formData, 'max_repairs_per_item'),
        quota_hours: textField(formData, 'quota_hours'),
        is_active: booleanField(formData, 'is_active'),
      });
    }),
  );
}

async function addItem(formData: FormData) {
  'use server';
  finish(
    await runAction(async () => {
      await createMaintenanceItem(serverApiClient(), {
        tier_id: textField(formData, 'tier_id'),
        name: textField(formData, 'name'),
        limit_note: optionalTextField(formData, 'limit_note'),
      });
    }),
    `${PATH}?new=1`,
  );
}

async function saveItem(formData: FormData) {
  'use server';
  finish(
    await runAction(async () => {
      await updateMaintenanceItem(serverApiClient(), textField(formData, 'item_id'), {
        tier_id: textField(formData, 'tier_id'),
        name: textField(formData, 'name'),
        limit_note: optionalTextField(formData, 'limit_note'),
        is_active: booleanField(formData, 'is_active'),
      });
    }),
  );
}

async function addSurcharge(formData: FormData) {
  'use server';
  finish(
    await runAction(async () => {
      await createMaintenanceSurcharge(serverApiClient(), {
        name: textField(formData, 'name'),
        amount: moneyField(formData, 'amount'),
      });
    }),
  );
}

async function saveSurcharge(formData: FormData) {
  'use server';
  finish(
    await runAction(async () => {
      await updateMaintenanceSurcharge(serverApiClient(), textField(formData, 'surcharge_id'), {
        name: textField(formData, 'name'),
        amount: moneyField(formData, 'amount'),
        is_active: booleanField(formData, 'is_active'),
      });
    }),
  );
}

async function addReason(formData: FormData) {
  'use server';
  finish(
    await runAction(async () => {
      await createSosTriggerReason(serverApiClient(), { name: textField(formData, 'name') });
    }),
  );
}

async function saveReason(formData: FormData) {
  'use server';
  finish(
    await runAction(async () => {
      await updateSosTriggerReason(serverApiClient(), textField(formData, 'reason_id'), {
        name: textField(formData, 'name'),
        is_active: booleanField(formData, 'is_active'),
      });
    }),
  );
}

function ActiveBadge({ active }: { active: boolean }) {
  return active ? <Badge label="פעיל" tone="positive" /> : <Badge label="הושבת" tone="neutral" />;
}

function ActiveBox({ active }: { active: boolean }) {
  return (
    <label className="flex items-center gap-1 text-sm">
      <input type="checkbox" name="is_active" value="1" defaultChecked={active} />
      <span>פעיל</span>
    </label>
  );
}

export default async function MaintenanceCatalogPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; done?: string; new?: string }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const actor = await currentActor();
  const mayEdit = hasRole(actor, ['owner_admin']);

  let catalog: MaintenanceCatalog;
  try {
    catalog = await getMaintenanceCatalog(serverApiClient());
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const tierOptions = catalog.tiers.map((tier) => ({ value: tier.id, label: tier.name }));

  const itemColumns = (tier: MaintenanceTier): readonly Column<MaintenanceItem>[] => [
    { header: 'פריט', cell: (item) => item.name },
    { header: 'מגבלה', cell: (item) => item.limit_note ?? '—' },
    { header: 'מצב', cell: (item) => <ActiveBadge active={item.is_active} /> },
    ...(mayEdit
      ? [
          {
            header: 'עריכה',
            cell: (item: MaintenanceItem) => (
              <form action={saveItem} className="flex flex-wrap items-center gap-2">
                <HiddenField name="item_id" value={item.id} />
                <input name="name" defaultValue={item.name} className={INPUT} aria-label="שם" />
                <input
                  name="limit_note"
                  defaultValue={item.limit_note ?? ''}
                  placeholder="מגבלה"
                  className={`${INPUT} w-28`}
                  aria-label="מגבלה"
                />
                <select name="tier_id" defaultValue={tier.id} className={INPUT} aria-label="תעריף">
                  {tierOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <ActiveBox active={item.is_active} />
                <SubmitButton label="שמירת הפריט" />
              </form>
            ),
          },
        ]
      : []),
  ];

  const surchargeColumns: readonly Column<MaintenanceSurcharge>[] = [
    { header: 'תוספת', cell: (row) => row.name },
    { header: 'מחיר, לפני מע״מ', cell: (row) => formatMoney(row.amount), numeric: true },
    { header: 'מצב', cell: (row) => <ActiveBadge active={row.is_active} /> },
    ...(mayEdit
      ? [
          {
            header: 'עריכה',
            cell: (row: MaintenanceSurcharge) => (
              <form action={saveSurcharge} className="flex flex-wrap items-center gap-2">
                <HiddenField name="surcharge_id" value={row.id} />
                <input name="name" defaultValue={row.name} className={INPUT} aria-label="שם" />
                {/* The decimal keyboard on a phone (owner instruction, round 2a item 5, 2026-09-29). */}
                <input
                  name="amount"
                  inputMode="decimal"
                  defaultValue={formatAmount(row.amount)}
                  className={`${INPUT} w-24`}
                  aria-label="מחיר"
                />
                <ActiveBox active={row.is_active} />
                <SubmitButton label="שמירת התוספת" />
              </form>
            ),
          },
        ]
      : []),
  ];

  const reasonColumns: readonly Column<SosTriggerReason>[] = [
    { header: 'עילה', cell: (row) => row.name },
    { header: 'מצב', cell: (row) => <ActiveBadge active={row.is_active} /> },
    ...(mayEdit
      ? [
          {
            header: 'עריכה',
            cell: (row: SosTriggerReason) => (
              <form action={saveReason} className="flex flex-wrap items-center gap-2">
                <HiddenField name="reason_id" value={row.id} />
                <input name="name" defaultValue={row.name} className={INPUT} aria-label="שם" />
                <ActiveBox active={row.is_active} />
                <SubmitButton label="שמירת העילה" />
              </form>
            ),
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="מחירון אחזקה"
        description="כל תעריף שווה שעת עבודה אחת משעות המסלול החודשי. ההבדל הוא כמה מקבלים באותה שעה: עבודה כבדה יותר, פחות פריטים."
        {...(mayEdit && !adding
          ? { actions: <LinkButton href={`${PATH}?new=1`} label="פריט חדש" /> }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'המחירון נשמר.' : undefined} />

      {/* Opened from the button at the top (owner instruction, part F). */}
      {mayEdit && adding && (
        <Section title="פריט חדש">
          <FormCard title="הוספת פריט לתעריף" action={addItem}>
            <SelectField name="tier_id" label="תעריף" required options={tierOptions} />
            <TextField name="name" label="שם הפריט" required />
            <TextField name="limit_note" label="מגבלה" hint='למשל "עד 2 מ"ר". לא חובה.' />
            <SubmitButton label="הוספה" />
          </FormCard>
          <CancelLink href={PATH} />
        </Section>
      )}

      <Note>
        בשלב זה המחירון הוא רשימה לעיון: הטכנאי רואה בו מה נכלל, והמשרד יודע מה שייך לאיזה תעריף.
        המערכת עדיין לא מחייבת לפיו ולא מורידה שעות מהמסלול — זה ייבנה אחרי שיוחלט איך.
        {mayEdit ? '' : ' עריכת המחירון שמורה להנהלה.'}
      </Note>

      {catalog.tiers.map((tier) => (
        <Section key={tier.id} title={tier.name} description={maintenanceTierSummary(tier)}>
          {!tier.is_active && <Badge label="התעריף הושבת" tone="neutral" />}
          <DataTable
            columns={itemColumns(tier)}
            rows={tier.items}
            rowKey={(item) => item.id}
            empty="אין פריטים בתעריף הזה."
          />
          {mayEdit && (
            <FormCard title={`הגדרות ${tier.name}`} action={saveTier}>
              <HiddenField name="tier_id" value={tier.id} />
              <TextField name="name" label="שם התעריף" required defaultValue={tier.name} />
              <NumberField
                name="max_items"
                label="מספר פריטים מרבי"
                kind="integer"
                defaultValue={tier.max_items === null ? '' : String(tier.max_items)}
                hint="ריק = ללא הגבלה"
              />
              <NumberField
                name="max_repairs_per_item"
                label="תיקונים מרביים מכל פריט"
                kind="integer"
                defaultValue={
                  tier.max_repairs_per_item === null ? '' : String(tier.max_repairs_per_item)
                }
                hint="ריק = ללא הגבלה נפרדת"
              />
              <NumberField
                name="quota_hours"
                label="שעות מהמסלול החודשי (למשל 1.00)"
                kind="decimal"
                required
                defaultValue={tier.quota_hours}
                hint="למשל 1.00"
              />
              <CheckboxField
                name="is_active"
                value="1"
                label="פעיל"
                defaultChecked={tier.is_active}
              />
              <SubmitButton label="שמירת התעריף" />
            </FormCard>
          )}
        </Section>
      ))}

      <Section title="תוספות במחיר קבוע">
        <DataTable
          columns={surchargeColumns}
          rows={catalog.surcharges}
          rowKey={(row) => row.id}
          empty="לא הוגדרו תוספות."
        />
        {mayEdit && (
          <FormCard title="הוספת תוספת" action={addSurcharge}>
            <TextField name="name" label="שם התוספת" required />
            <NumberField
              name="amount"
              label="מחיר, לפני מע״מ"
              kind="decimal"
              required
              hint="למשל 400"
            />
            <SubmitButton label="הוספה" />
          </FormCard>
        )}
      </Section>

      <Section
        title="עילות לקריאת חירום"
        description="המצבים שבשבילם פותחים קריאת חירום. עד 3 שעות הגעה, שעת עבודה ראשונה כלולה, 07:00–21:00."
      >
        <DataTable
          columns={reasonColumns}
          rows={catalog.sos_reasons}
          rowKey={(row) => row.id}
          empty="לא הוגדרו עילות."
        />
        {mayEdit && (
          <FormCard title="הוספת עילה" action={addReason}>
            <TextField name="name" label="עילה" required />
            <SubmitButton label="הוספה" />
          </FormCard>
        )}
      </Section>
    </>
  );
}
