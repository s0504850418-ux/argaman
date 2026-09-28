import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createPlanTemplate, listPlanTemplates, updatePlanTemplate } from '@argaman/api-client';
import type { PlanTemplate } from '@argaman/api-client';
import { SOS_HOURLY_RATE_OPTIONS } from '@argaman/shared-types';
import {
  Badge,
  Button,
  Chip,
  Empty,
  Field,
  Note,
  Row,
  formatAmount,
  formatMoney,
  normaliseAmount,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { FilterRow, FormCard, Loaded, OwnerOnly } from '@/components/staff-ui';
import { useAction } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The plan catalog, as the web's `/plan-templates` (DECISIONS.md §29).
 *
 * The packages the business sells. A site's plan is filled in from one on the
 * site's plan screen; editing one here changes the next plan made from it and
 * never one already agreed, because a site plan is a snapshot. A package is
 * retired rather than deleted: the plans made from it still name it. The list
 * is closed and has no cursor, so it is read whole.
 */

const SOS_HINT = `התעריפים בשימוש: ${SOS_HOURLY_RATE_OPTIONS.map((rate) => formatAmount(rate)).join(' · ')}. ריק = קריאת חירום במסלול לא תחויב.`;

export default function StaffPlanTemplatesScreen() {
  return (
    <OwnerOnly>
      <PlanTemplates />
    </OwnerOnly>
  );
}

function PlanTemplates() {
  const { api } = useSession();
  const load = useCallback(() => listPlanTemplates(api), [api]);
  const state = useAsync(load, [api]);
  const [adding, setAdding] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>המסלולים שהעסק מוכר. כל המחירים לפני מע״מ.</Text>

      {/* Opens at the top of the screen (owner instruction, part F). */}
      <Button
        label={adding ? 'ביטול' : 'מסלול חדש'}
        tone={adding ? 'secondary' : 'primary'}
        onPress={() => setAdding((value) => !value)}
      />
      {adding ? (
        <TemplateCard
          onSaved={() => {
            setAdding(false);
            state.reload();
          }}
        />
      ) : null}

      <Loaded state={state} notFound="המחירון לא נטען.">
        {(templates) => (
          <>
            {templates.length === 0 ? (
              <Empty label="לא הוגדרו מסלולים." />
            ) : (
              templates.map((template) => (
                <TemplateCard key={template.id} template={template} onSaved={state.reload} />
              ))
            )}

            <Note>
              מסלול של סניף נבחר מהמחירון במסך המסלול של הסניף. שינוי כאן חל על המסלולים שייבחרו
              מעכשיו — מסלול שכבר נקבע לסניף, והחיובים שיצאו ממנו, נשארים כפי שסוכמו.
            </Note>
          </>
        )}
      </Loaded>
    </ScrollView>
  );
}

/** One package to edit, or — with no template — the form for a new one. */
function TemplateCard({ template, onSaved }: { template?: PlanTemplate; onSaved: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [name, setName] = useState(template?.name ?? '');
  const [visits, setVisits] = useState(
    template === undefined ? '' : String(template.visits_per_month),
  );
  const [hours, setHours] = useState(template?.hours_per_visit ?? '');
  const [price, setPrice] = useState(formatAmount(template?.monthly_price));
  const [sosRate, setSosRate] = useState(formatAmount(template?.sos_hourly_rate));
  const [isActive, setIsActive] = useState(template?.is_active ?? true);

  const canSubmit = name.trim() !== '' && visits !== '' && hours !== '' && price !== '';

  const submit = () => {
    const terms = {
      name: name.trim(),
      visits_per_month: Number(visits),
      hours_per_visit: hours.trim(),
      monthly_price: normaliseAmount(price),
      sos_hourly_rate: sosRate.trim() === '' ? null : normaliseAmount(sosRate),
    };
    action.run(async () => {
      if (template === undefined) {
        await createPlanTemplate(api, terms);
        setName('');
        setVisits('');
        setHours('');
        setPrice('');
        setSosRate('');
      } else {
        await updatePlanTemplate(api, template.id, { ...terms, is_active: isActive });
      }
      onSaved();
    }, 'המחירון נשמר.');
  };

  return (
    <FormCard
      title={template?.name ?? 'הוספת מסלול למחירון'}
      action={action}
      submitLabel={template === undefined ? 'הוספה' : 'שמירה'}
      onSubmit={submit}
      disabled={!canSubmit}
    >
      {template === undefined ? null : (
        <>
          <Badge label={template.is_active ? 'פעיל' : 'הושבת'} />
          <Row label="מחיר חודשי" value={formatMoney(template.monthly_price)} />
          <Row
            label="דמי קריאת חירום"
            value={
              template.sos_hourly_rate === null ? 'לא הוגדר' : formatMoney(template.sos_hourly_rate)
            }
          />
        </>
      )}
      <Field label="שם המסלול" value={name} onChangeText={setName} editable={!action.busy} />
      <Field
        label="ביקורים בחודש (2 = כל שבועיים, 4 = שבועי)"
        value={visits}
        onChangeText={setVisits}
        keyboardType="number-pad"
        editable={!action.busy}
      />
      <Field
        label="שעות לביקור (למשל 2.00)"
        value={hours}
        onChangeText={setHours}
        keyboardType="decimal-pad"
        editable={!action.busy}
      />
      <Field
        label="מחיר חודשי, לפני מע״מ (למשל 2,400)"
        value={price}
        onChangeText={setPrice}
        keyboardType="decimal-pad"
        editable={!action.busy}
      />
      <Field
        label="דמי קריאת חירום"
        value={sosRate}
        onChangeText={setSosRate}
        keyboardType="decimal-pad"
        editable={!action.busy}
      />
      <Text style={styles.hint}>{SOS_HINT}</Text>
      {template === undefined ? null : (
        <FilterRow>
          <Chip
            label="פעיל — מוצע לסניפים"
            active={isActive}
            disabled={action.busy}
            onPress={() => setIsActive((value) => !value)}
          />
        </FilterRow>
      )}
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
