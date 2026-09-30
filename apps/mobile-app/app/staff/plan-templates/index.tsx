import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createPlanTemplate, listPlanTemplates } from '@argaman/api-client';
import {
  BottomSheet,
  Button,
  ClosedSelect,
  Empty,
  ErrorPanel,
  Field,
  FilterButton,
  FilterSheet,
  ListRow,
  Note,
  NumberField,
  formatMoney,
  normaliseAmount,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { hebrewCount } from '@argaman/shared-types';

import { SosRateSelect, sosRateValue, useSosRateChoice } from '@/components/sos-rate-select';
import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { useAction } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The plan catalog, as the web's `/plan-templates` (DECISIONS.md §29), in
 * the round-2c language: the active packages as compact rows, each opening
 * its own screen; the retired ones behind the one filter button; and one
 * synthetic row for the contracts written by hand.
 *
 * A site's plan is filled in from one on the site's plan screen; editing one
 * here changes the next plan made from it and never one already agreed,
 * because a site plan is a snapshot.
 */
export default function StaffPlanTemplatesScreen() {
  return (
    <OwnerOnly>
      <PlanTemplates />
    </OwnerOnly>
  );
}

/** "2,400 ₪ לחודש · 3 לקוחות" — the count only when the server sends it. */
function templateLine(monthlyPrice: string, linkedSiteCount: number | undefined): string {
  const price = `${formatMoney(monthlyPrice)} לחודש`;
  if (linkedSiteCount === undefined) return price;
  return `${price} · ${hebrewCount(linkedSiteCount, 'לקוח אחד', 'לקוחות')}`;
}

function PlanTemplates() {
  const { api } = useSession();
  const router = useRouter();
  const load = useCallback(() => listPlanTemplates(api), [api]);
  const state = useAsync(load, [api]);
  const [adding, setAdding] = useState(false);

  const [showDiscontinued, setShowDiscontinued] = useState(false);
  const [draftShow, setDraftShow] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>המסלולים שהעסק מוכר. כל המחירים לפני מע״מ.</Text>

      {/* Opens at the top of the screen (owner instruction, part F). */}
      <Button label="מסלול חדש" onPress={() => setAdding(true)} />
      {adding ? (
        <NewTemplateSheet
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            state.reload();
          }}
        />
      ) : null}

      <FilterButton activeCount={showDiscontinued ? 1 : 0} onPress={() => setFilterOpen(true)} />
      <FilterSheet
        visible={filterOpen}
        activeCount={showDiscontinued ? 1 : 0}
        onApply={() => {
          setShowDiscontinued(draftShow);
          setFilterOpen(false);
        }}
        onClear={() => {
          setDraftShow(false);
          setShowDiscontinued(false);
          setFilterOpen(false);
        }}
        onClose={() => setFilterOpen(false)}
      >
        <ClosedSelect
          label="מסלולים שהופסקו"
          value={draftShow ? 'show' : 'hide'}
          onChange={(next) => setDraftShow(next === 'show')}
          options={[
            { value: 'hide', label: 'הסתרה' },
            { value: 'show', label: 'הצגת מסלולים שהופסקו' },
          ]}
        />
      </FilterSheet>

      <Loaded state={state} notFound="המחירון לא נטען.">
        {(templates) => {
          const active = templates.filter((template) => template.is_active);
          const discontinued = templates.filter((template) => !template.is_active);
          return (
            <>
              {active.length === 0 ? (
                <Empty label="לא הוגדרו מסלולים." />
              ) : (
                active.map((template) => (
                  <ListRow
                    key={template.id}
                    title={template.name}
                    line2={templateLine(template.monthly_price, template.linked_site_count)}
                    onPress={() => router.push(`/staff/plan-templates/${template.id}`)}
                  />
                ))
              )}
              {/* The contracts written by hand, not from the catalog. */}
              <ListRow
                title="חוזים בהתאמה אישית"
                line2="סניפים שהמסלול שלהם נקבע בלי מסלול מהמחירון"
                onPress={() => router.push('/staff/plan-templates/custom/sites')}
              />

              {showDiscontinued
                ? discontinued.map((template) => (
                    <ListRow
                      key={template.id}
                      title={template.name}
                      badge="הופסק"
                      line2={templateLine(template.monthly_price, template.linked_site_count)}
                      onPress={() => router.push(`/staff/plan-templates/${template.id}`)}
                    />
                  ))
                : null}

              <Note>
                מסלול של סניף נבחר מהמחירון במסך המסלול של הסניף. שינוי כאן חל על המסלולים שייבחרו
                מעכשיו — מסלול שכבר נקבע לסניף, והחיובים שיצאו ממנו, נשארים כפי שסוכמו.
              </Note>
            </>
          );
        }}
      </Loaded>
    </ScrollView>
  );
}

/** A new package, in its sheet: name, terms, and the SOS fee as a closed choice. */
function NewTemplateSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [name, setName] = useState('');
  const [visits, setVisits] = useState('');
  const [hours, setHours] = useState('');
  const [price, setPrice] = useState('');
  const sosRate = useSosRateChoice(null);

  const canSubmit =
    name.trim() !== '' && visits !== '' && hours !== '' && price !== '' && sosRate.valid;

  const submit = () => {
    action.run(async () => {
      await createPlanTemplate(api, {
        name: name.trim(),
        visits_per_month: Number(visits),
        hours_per_visit: hours.trim(),
        monthly_price: normaliseAmount(price),
        sos_hourly_rate: sosRateValue(sosRate),
      });
      onSaved();
    }, 'המחירון נשמר.');
  };

  return (
    <BottomSheet
      visible
      title="מסלול חדש"
      explanation="נוסף למחירון ומוצע לסניפים מעכשיו; כל המחירים לפני מע״מ."
      submitLabel="שמירת המסלול"
      cancelLabel="חזרה למחירון"
      busy={action.busy}
      submitDisabled={!canSubmit}
      onSubmit={submit}
      onClose={onClose}
    >
      <ScrollView
        style={styles.sheetScroll}
        contentContainerStyle={styles.sheetScrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <Field label="שם המסלול" value={name} onChangeText={setName} editable={!action.busy} />
        <NumberField
          label="ביקורים בחודש (2 = כל שבועיים, 4 = שבועי)"
          kind="integer"
          value={visits}
          onChangeText={setVisits}
          editable={!action.busy}
        />
        <NumberField
          label="שעות לביקור (למשל 2.00)"
          kind="decimal"
          value={hours}
          onChangeText={setHours}
          editable={!action.busy}
        />
        <NumberField
          label="מחיר חודשי, לפני מע״מ (למשל 2,400)"
          kind="decimal"
          value={price}
          onChangeText={setPrice}
          editable={!action.busy}
        />
        <SosRateSelect choice={sosRate} disabled={action.busy} />
        {action.error === null ? null : (
          <ErrorPanel message={action.error} reference={action.reference} />
        )}
      </ScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  sheetScroll: { maxHeight: 420 },
  sheetScrollContent: { gap: 10 },
});
