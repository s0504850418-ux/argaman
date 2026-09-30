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
  MaintenanceSurcharge,
  SosTriggerReason,
} from '@argaman/api-client';
import { maintenanceTierSummary } from '@argaman/client-core';
import { hebrewCount } from '@argaman/shared-types';

import { NavRow, NavRows, SearchForm } from '@/components/entity-ui';
import {
  Badge,
  CancelLink,
  CheckboxField,
  Card,
  DataTable,
  ErrorPanel,
  Field,
  FieldGrid,
  FilterTabs,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  Note,
  NumberField,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  SubmitButton,
  TextField,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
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
 * Round 2c gives it the entity shape: three tier rows, each opening its own
 * screen (`?tier=<id>`) with the tier's facts, the items it includes — with
 * the one search box, the included/not-included filter, "בחירת הכול" /
 * "ניקוי", and a checkbox per item — and "עריכת התעריף" as a step. The
 * surcharges and the emergency reasons are rows whose editing happens in
 * steps (`?surcharge=`, `?reason=`), not open forms.
 *
 * Every member of staff reads it; management edits it (routes/maintenance-
 * catalog.ts). The three tiers are edited, never added. Items, surcharges and
 * reasons are added and retired, never deleted.
 *
 * The three tiers each worth one hour is the catalog's deliberate shape
 * (§36), not a repetition to tidy: heavier work, fewer items, same hour.
 *
 * Stage 1: a reference list. Nothing is charged from it, and it does not yet
 * take hours off a site's monthly quota — that is a money rule the owner has
 * still to approve, and the note on the screen says so.
 */

const PATH = '/maintenance-catalog';

function tierHref(tierId: string, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams({ tier: tierId });
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  return `${PATH}?${query.toString()}`;
}

/** `reopen` is the form a refusal returns to, so the reason is read beside it. */
function finish(failure: string | null, reopen: string = PATH, done: string = PATH): never {
  revalidatePath(PATH);
  if (failure !== null) redirect(withError(reopen, failure));
  redirect(withDone(done));
}

/** A limit field: empty means "not limited". */
function limitField(formData: FormData, name: string): number | null {
  const value = textField(formData, name);
  return value === '' ? null : Number(value);
}

async function saveTier(formData: FormData) {
  'use server';
  const tierId = textField(formData, 'tier_id');
  finish(
    await runAction(async () => {
      await updateMaintenanceTier(serverApiClient(), tierId, {
        name: textField(formData, 'name'),
        max_items: limitField(formData, 'max_items'),
        max_repairs_per_item: limitField(formData, 'max_repairs_per_item'),
        quota_hours: textField(formData, 'quota_hours'),
        is_active: booleanField(formData, 'is_active'),
      });
    }),
    tierHref(tierId, { edit: '1' }),
    tierHref(tierId),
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
  const backTier = textField(formData, 'back_tier');
  finish(
    await runAction(async () => {
      await updateMaintenanceItem(serverApiClient(), textField(formData, 'item_id'), {
        tier_id: textField(formData, 'tier_id'),
        name: textField(formData, 'name'),
        limit_note: optionalTextField(formData, 'limit_note'),
        is_active: booleanField(formData, 'is_active'),
      });
    }),
    tierHref(backTier, { item: textField(formData, 'item_id') }),
    tierHref(backTier),
  );
}

/**
 * "שמירת הכלול בתעריף": the checked boxes of the items ON SCREEN. Only the
 * items the form showed (`visible`) are compared and written — a search or a
 * filter must never silently retire the rows it hid — and only the ones that
 * actually changed reach the API.
 */
async function saveIncluded(formData: FormData) {
  'use server';
  const tierId = textField(formData, 'tier_id');
  const visible = textField(formData, 'visible')
    .split(',')
    .filter((id) => id !== '');
  finish(
    await runAction(async () => {
      const client = serverApiClient();
      const catalog = await getMaintenanceCatalog(client);
      const items = catalog.tiers.find((tier) => tier.id === tierId)?.items ?? [];
      for (const id of visible) {
        const item = items.find((candidate) => candidate.id === id);
        if (item === undefined) continue;
        const desired = formData.get(`include_${id}`) !== null;
        if (desired === item.is_active) continue;
        await updateMaintenanceItem(client, id, { is_active: desired });
      }
    }),
    tierHref(tierId),
    tierHref(tierId),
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
    `${PATH}?surcharge=new`,
  );
}

async function saveSurcharge(formData: FormData) {
  'use server';
  const surchargeId = textField(formData, 'surcharge_id');
  finish(
    await runAction(async () => {
      await updateMaintenanceSurcharge(serverApiClient(), surchargeId, {
        name: textField(formData, 'name'),
        amount: moneyField(formData, 'amount'),
        is_active: booleanField(formData, 'is_active'),
      });
    }),
    `${PATH}?surcharge=${surchargeId}`,
  );
}

async function addReason(formData: FormData) {
  'use server';
  finish(
    await runAction(async () => {
      await createSosTriggerReason(serverApiClient(), { name: textField(formData, 'name') });
    }),
    `${PATH}?reason=new`,
  );
}

async function saveReason(formData: FormData) {
  'use server';
  const reasonId = textField(formData, 'reason_id');
  finish(
    await runAction(async () => {
      await updateSosTriggerReason(serverApiClient(), reasonId, {
        name: textField(formData, 'name'),
        is_active: booleanField(formData, 'is_active'),
      });
    }),
    `${PATH}?reason=${reasonId}`,
  );
}

function ActiveBadge({ active }: { active: boolean }) {
  return active ? <Badge label="פעיל" tone="positive" /> : <Badge label="הושבת" tone="neutral" />;
}

export default async function MaintenanceCatalogPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    done?: string;
    new?: string;
    tier?: string;
    edit?: string;
    item?: string;
    q?: string;
    included?: string;
    select?: string;
    surcharge?: string;
    reason?: string;
  }>;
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
  const openedTier =
    params.tier === undefined
      ? null
      : (catalog.tiers.find((tier) => tier.id === params.tier) ?? null);

  // ------------------------------------------------------------ tier detail
  if (openedTier !== null) {
    const editingTier = mayEdit && params.edit === '1';
    const editingItem = mayEdit
      ? (openedTier.items.find((item) => item.id === params.item) ?? null)
      : null;
    const query = (params.q ?? '').trim();
    const included = params.included === '1' ? true : params.included === '0' ? false : undefined;
    const shown = openedTier.items.filter(
      (item) =>
        (query === '' || item.name.includes(query) || item.limit_note?.includes(query) === true) &&
        (included === undefined || item.is_active === included),
    );
    // "בחירת הכול" / "ניקוי" preset every checkbox on screen; the person
    // still reviews and submits — nothing is written by a link.
    const preset = params.select === 'all' ? true : params.select === 'none' ? false : undefined;
    const keep: Record<string, string> = {
      ...(query === '' ? {} : { q: query }),
      ...(included === undefined ? {} : { included: params.included ?? '' }),
    };
    const filterTabs: FilterOption[] = [
      {
        href: tierHref(openedTier.id, query === '' ? {} : { q: query }),
        label: 'הכול',
        active: included === undefined,
      },
      {
        href: tierHref(openedTier.id, { ...keep, included: '1' }),
        label: 'כלולים',
        active: included === true,
      },
      {
        href: tierHref(openedTier.id, { ...keep, included: '0' }),
        label: 'לא כלולים',
        active: included === false,
      },
    ];

    return (
      <>
        <PageHeader
          title={openedTier.name}
          description={maintenanceTierSummary(openedTier)}
          backHref={PATH}
          backLabel="חזרה למחירון האחזקה"
        />

        <FormError code={params.error} />
        <FormSuccess message={params.done === '1' ? 'המחירון נשמר.' : undefined} />

        <Card>
          <FieldGrid>
            <Field
              label="מספר פריטים מרבי"
              value={openedTier.max_items === null ? 'ללא הגבלה' : String(openedTier.max_items)}
            />
            <Field
              label="תיקונים מרביים מכל פריט"
              value={
                openedTier.max_repairs_per_item === null
                  ? 'ללא הגבלה נפרדת'
                  : String(openedTier.max_repairs_per_item)
              }
            />
            <Field label="שעות מהמסלול החודשי" value={openedTier.quota_hours} />
            <Field label="מצב" value={<ActiveBadge active={openedTier.is_active} />} />
          </FieldGrid>
        </Card>

        {editingTier ? (
          <Section title="עריכת התעריף">
            <FormCard
              title={`הגדרות ${openedTier.name}`}
              description="השינוי חל על השימוש בתעריף מעכשיו; מה שכבר נרשם בביקורים אינו משתנה."
              action={saveTier}
            >
              <HiddenField name="tier_id" value={openedTier.id} />
              <TextField
                name="name"
                label="שם התעריף"
                required
                defaultValue={openedTier.name}
                hint="השם שהצוות רואה בכל מסך."
              />
              <NumberField
                name="max_items"
                label="מספר פריטים מרבי"
                kind="integer"
                defaultValue={openedTier.max_items === null ? '' : String(openedTier.max_items)}
                hint="כמה פריטים שונים נכנסים בשימוש אחד. ריק = ללא הגבלה."
              />
              <NumberField
                name="max_repairs_per_item"
                label="תיקונים מרביים מכל פריט"
                kind="integer"
                defaultValue={
                  openedTier.max_repairs_per_item === null
                    ? ''
                    : String(openedTier.max_repairs_per_item)
                }
                hint="כמה תיקונים מאותו פריט. ריק = ללא הגבלה נפרדת."
              />
              <NumberField
                name="quota_hours"
                label="שעות מהמסלול החודשי"
                kind="decimal"
                required
                defaultValue={openedTier.quota_hours}
                hint="כמה שעות שווה שימוש אחד בתעריף, למשל 1.00."
              />
              <CheckboxField
                name="is_active"
                value="1"
                label="פעיל"
                defaultChecked={openedTier.is_active}
              />
              <SubmitButton label="שמירת התעריף" />
            </FormCard>
            <CancelLink href={tierHref(openedTier.id)} />
          </Section>
        ) : editingItem !== null ? (
          <Section title={`עריכת פריט — ${editingItem.name}`}>
            <FormCard
              title="הפריט"
              description="שם, מגבלה, לאיזה תעריף הוא שייך והאם הוא כלול. פריט שהושבת אינו נמחק."
              action={saveItem}
            >
              <HiddenField name="item_id" value={editingItem.id} />
              <HiddenField name="back_tier" value={openedTier.id} />
              <TextField name="name" label="שם הפריט" required defaultValue={editingItem.name} />
              <TextField
                name="limit_note"
                label="מגבלה"
                defaultValue={editingItem.limit_note ?? ''}
                hint='למשל "עד 2 מ"ר". לא חובה.'
              />
              <SelectField
                name="tier_id"
                label="תעריף"
                defaultValue={openedTier.id}
                options={tierOptions}
              />
              <CheckboxField
                name="is_active"
                value="1"
                label="כלול בתעריף"
                defaultChecked={editingItem.is_active}
              />
              <SubmitButton label="שמירת הפריט" />
            </FormCard>
            <CancelLink href={tierHref(openedTier.id)} />
          </Section>
        ) : (
          <>
            <Section
              title={`פריטים בתעריף · ${hebrewCount(openedTier.items.length, 'פריט אחד', 'פריטים')}`}
            >
              <div className="mb-3 space-y-3">
                <SearchForm
                  action={PATH}
                  defaultValue={query}
                  placeholder="חיפוש פריט"
                  hidden={{
                    tier: openedTier.id,
                    ...(included === undefined ? {} : { included: params.included ?? '' }),
                  }}
                />
                <FilterTabs options={filterTabs} />
                {mayEdit && shown.length > 0 && (
                  <p className="flex flex-wrap gap-x-3 text-sm">
                    <RowLink
                      href={tierHref(openedTier.id, { ...keep, select: 'all' })}
                      label="בחירת הכול"
                    />
                    <RowLink
                      href={tierHref(openedTier.id, { ...keep, select: 'none' })}
                      label="ניקוי"
                    />
                  </p>
                )}
              </div>

              {shown.length === 0 ? (
                <Note>אין פריטים שעונים על החיפוש או הסינון.</Note>
              ) : mayEdit ? (
                <FormCard
                  title="הפריטים הכלולים בתעריף"
                  description="סימון פריט מכליל אותו בתעריף; הסרת הסימון משביתה אותו בלי למחוק. נשמרים רק הפריטים שמוצגים כרגע."
                  action={saveIncluded}
                >
                  <HiddenField name="tier_id" value={openedTier.id} />
                  <HiddenField name="visible" value={shown.map((item) => item.id).join(',')} />
                  <ul className="space-y-1.5">
                    {shown.map((item) => (
                      <li
                        key={item.id}
                        className="flex flex-wrap items-center gap-3 rounded-md border border-line bg-white px-3 py-2"
                      >
                        <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            name={`include_${item.id}`}
                            value="1"
                            defaultChecked={preset ?? item.is_active}
                            className="accent-blue"
                          />
                          <span className="min-w-0">
                            <span className="block font-heading text-sm font-bold text-ink">
                              {item.name}
                            </span>
                            {item.limit_note !== null && item.limit_note !== '' && (
                              <span className="block text-xs text-muted">{item.limit_note}</span>
                            )}
                          </span>
                        </label>
                        {!item.is_active && <ActiveBadge active={false} />}
                        <RowLink href={tierHref(openedTier.id, { item: item.id })} label="עריכה" />
                      </li>
                    ))}
                  </ul>
                  <SubmitButton label="שמירת הכלול בתעריף" />
                </FormCard>
              ) : (
                <ul className="space-y-1.5">
                  {shown.map((item) => (
                    <li
                      key={item.id}
                      className="flex flex-wrap items-center gap-3 rounded-md border border-line bg-white px-3 py-2"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-heading text-sm font-bold text-ink">
                          {item.name}
                        </span>
                        {item.limit_note !== null && item.limit_note !== '' && (
                          <span className="block text-xs text-muted">{item.limit_note}</span>
                        )}
                      </span>
                      <ActiveBadge active={item.is_active} />
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {mayEdit && (
              <Section title="עוד פעולות">
                <NavRows>
                  <NavRow
                    href={tierHref(openedTier.id, { edit: '1' })}
                    title="עריכת התעריף"
                    explanation="שם, מגבלות הפריטים והשעות מהמסלול החודשי."
                  />
                </NavRows>
              </Section>
            )}
          </>
        )}
      </>
    );
  }

  // ------------------------------------------------------------- main list
  const editingSurcharge =
    mayEdit && params.surcharge !== undefined && params.surcharge !== 'new'
      ? (catalog.surcharges.find((row) => row.id === params.surcharge) ?? null)
      : null;
  const addingSurcharge = mayEdit && params.surcharge === 'new';
  const editingReason =
    mayEdit && params.reason !== undefined && params.reason !== 'new'
      ? (catalog.sos_reasons.find((row) => row.id === params.reason) ?? null)
      : null;
  const addingReason = mayEdit && params.reason === 'new';

  const surchargeColumns: readonly Column<MaintenanceSurcharge>[] = [
    { header: 'תוספת', cell: (row) => row.name },
    { header: 'מחיר, לפני מע״מ', cell: (row) => formatMoney(row.amount), numeric: true },
    { header: 'מצב', cell: (row) => <ActiveBadge active={row.is_active} /> },
    ...(mayEdit
      ? [
          {
            header: 'עריכה',
            cell: (row: MaintenanceSurcharge) => (
              <RowLink href={`${PATH}?surcharge=${row.id}`} label="עריכה" />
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
              <RowLink href={`${PATH}?reason=${row.id}`} label="עריכה" />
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

      <Section title="התעריפים">
        <NavRows>
          {catalog.tiers.map((tier) => (
            <NavRow
              key={tier.id}
              href={tierHref(tier.id)}
              title={tier.name}
              explanation={`${maintenanceTierSummary(tier)}${tier.is_active ? '' : ' · הושבת'}`}
            />
          ))}
        </NavRows>
      </Section>

      {addingSurcharge && (
        <Section title="הוספת תוספת">
          <FormCard title="תוספת במחיר קבוע" action={addSurcharge}>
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
          <CancelLink href={PATH} />
        </Section>
      )}

      {editingSurcharge !== null && (
        <Section title={`עריכת תוספת — ${editingSurcharge.name}`}>
          <FormCard title="התוספת" action={saveSurcharge}>
            <HiddenField name="surcharge_id" value={editingSurcharge.id} />
            <TextField
              name="name"
              label="שם התוספת"
              required
              defaultValue={editingSurcharge.name}
            />
            <NumberField
              name="amount"
              label="מחיר, לפני מע״מ"
              kind="decimal"
              required
              defaultValue={formatAmount(editingSurcharge.amount)}
            />
            <CheckboxField
              name="is_active"
              value="1"
              label="פעיל"
              defaultChecked={editingSurcharge.is_active}
            />
            <SubmitButton label="שמירת התוספת" />
          </FormCard>
          <CancelLink href={PATH} />
        </Section>
      )}

      <Section title="תוספות במחיר קבוע">
        <DataTable
          columns={surchargeColumns}
          rows={catalog.surcharges}
          rowKey={(row) => row.id}
          empty="לא הוגדרו תוספות."
        />
        {mayEdit && !addingSurcharge && editingSurcharge === null && (
          <div className="mt-2">
            <RowLink href={`${PATH}?surcharge=new`} label="הוספת תוספת" />
          </div>
        )}
      </Section>

      {addingReason && (
        <Section title="הוספת עילה">
          <FormCard title="עילה לקריאת חירום" action={addReason}>
            <TextField name="name" label="עילה" required />
            <SubmitButton label="הוספה" />
          </FormCard>
          <CancelLink href={PATH} />
        </Section>
      )}

      {editingReason !== null && (
        <Section title={`עריכת עילה — ${editingReason.name}`}>
          <FormCard title="העילה" action={saveReason}>
            <HiddenField name="reason_id" value={editingReason.id} />
            <TextField name="name" label="עילה" required defaultValue={editingReason.name} />
            <CheckboxField
              name="is_active"
              value="1"
              label="פעיל"
              defaultChecked={editingReason.is_active}
            />
            <SubmitButton label="שמירת העילה" />
          </FormCard>
          <CancelLink href={PATH} />
        </Section>
      )}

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
        {mayEdit && !addingReason && editingReason === null && (
          <div className="mt-2">
            <RowLink href={`${PATH}?reason=new`} label="הוספת עילה" />
          </div>
        )}
      </Section>
    </>
  );
}
