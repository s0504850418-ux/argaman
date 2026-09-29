import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  createChecklistTemplate,
  listChecklistTemplates,
  updateChecklistTemplate,
} from '@argaman/api-client';
import type { ChecklistTemplate } from '@argaman/api-client';
import {
  Badge,
  Button,
  Chip,
  Empty,
  Field,
  Note,
  Row,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { FilterRow, FormCard, Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { parseChecklistItems } from '@/lib/checklist-templates';
import { optional, useAction } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Preventive maintenance checklists, as the web's `/checklists`.
 *
 * The office writes them and the technician fills them in — the API authorises
 * recording a result as the technician assigned to the visit, so there is no
 * way to fill one in from here and no pretence of one. What the owner sees is
 * the filled form, on the visit.
 *
 * A template is retired rather than deleted, because a visit that used it
 * still points at it. Retiring keeps the history readable and stops the
 * template being chosen again. The list is closed and has no cursor, so it is
 * read whole.
 */

/** The web's `ERROR_LABELS.VALIDATION_FAILED`, shown before anything is sent. */
const ITEMS_INVALID = 'אחד השדות אינו תקין.';

export default function StaffChecklistsScreen() {
  return (
    <OwnerOnly>
      <Checklists />
    </OwnerOnly>
  );
}

function Checklists() {
  const { api } = useSession();
  const load = useCallback(() => listChecklistTemplates(api), [api]);
  const state = useAsync(load, [api]);
  const [adding, setAdding] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>רשימות התחזוקה המונעת שהטכנאים ממלאים בביקור.</Text>

      {/* The new list opens from the top of the screen (owner instruction, part F). */}
      <Button
        label={adding ? 'ביטול' : 'רשימה חדשה'}
        tone={adding ? 'secondary' : 'primary'}
        onPress={() => setAdding((value) => !value)}
      />
      {adding ? (
        <CreateTemplateCard
          onCreated={() => {
            setAdding(false);
            state.reload();
          }}
        />
      ) : null}

      <Loaded state={state} notFound="בדיקות התחזוקה לא נטענו.">
        {(templates) => (
          <>
            {templates.length === 0 ? (
              <Empty label="לא הוגדרו בדיקות תחזוקה." />
            ) : (
              templates.map((template) => (
                <TemplateCard key={template.id} template={template} onSaved={state.reload} />
              ))
            )}

            <Heading title="מי ממלא" />
            <Note>
              מילוי בדיקות התחזוקה מתבצע באפליקציית הטכנאי, על ידי הטכנאי המשובץ לביקור — הוא זה
              שעמד מול הציוד. המשרד רואה את הבדיקות שמולאו במסך הביקור. ביקור נסגר גם אם הבדיקות לא
              מולאו עד הסוף.
            </Note>
          </>
        )}
      </Loaded>
    </ScrollView>
  );
}

/**
 * One template, with the web's per-row update: the name and whether it is
 * still offered. The items are not edited after creation on the web, so they
 * are not edited here.
 */
function TemplateCard({ template, onSaved }: { template: ChecklistTemplate; onSaved: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [name, setName] = useState(template.name);
  const [isActive, setIsActive] = useState(template.is_active);

  const submit = () => {
    action.run(async () => {
      await updateChecklistTemplate(api, template.id, {
        name: optional(name),
        is_active: isActive,
      });
      onSaved();
    }, 'הרשימה נשמרה.');
  };

  return (
    <FormCard title={template.name} action={action} submitLabel="שמירת הרשימה" onSubmit={submit}>
      <Badge label={template.is_active ? 'פעילה' : 'הוצאה משימוש'} />
      <Row label="פריטים" value={String(template.items.length)} />
      <Row label="מה נבדק" value={template.items.map((item) => item.label).join(' · ')} />
      <Row label="נוצרה" value={formatInstant(template.created_at)} />
      <Field label="שם" value={name} onChangeText={setName} editable={!action.busy} />
      <FilterRow>
        <Chip
          label="פעילה"
          active={isActive}
          disabled={action.busy}
          onPress={() => setIsActive((value) => !value)}
        />
      </FilterRow>
    </FormCard>
  );
}

function CreateTemplateCard({ onCreated }: { onCreated: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [name, setName] = useState('');
  const [items, setItems] = useState('');

  // Parsed as typed, so the refusal the web gives after submitting is shown
  // here before anything is sent, in the same words.
  const parsed = parseChecklistItems(items);
  const canSubmit = name.trim() !== '' && parsed.error === null;

  const submit = () => {
    action.run(async () => {
      await createChecklistTemplate(api, { name: name.trim(), items: parsed.items });
      setName('');
      setItems('');
      onCreated();
    }, 'הרשימה נשמרה.');
  };

  return (
    <FormCard
      title="הגדרת בדיקות תחזוקה"
      description="רשימה שהוצאה משימוש נשארת על הביקורים שכבר השתמשו בה, ואינה נבחרת יותר לביקורים חדשים."
      action={action}
      submitLabel="יצירת רשימה"
      onSubmit={submit}
      disabled={!canSubmit}
    >
      <Field label="שם הרשימה" value={name} onChangeText={setName} editable={!action.busy} />
      <Field
        label="פריטי הבדיקה"
        value={items}
        onChangeText={setItems}
        multiline
        editable={!action.busy}
      />
      <Text style={styles.hint}>
        פריט אחד בכל שורה, בתבנית <Text style={styles.mono}>מזהה: תיאור</Text> — למשל{' '}
        <Text style={styles.mono}>filters: ניקוי מסננים</Text>. המזהה נשאר קבוע גם אם התיאור ישתנה,
        וכך תוצאה שנרשמה בעבר אינה מאבדת את הפריט שלה. אין לחזור על אותו מזהה פעמיים.
      </Text>
      {items.trim() !== '' && parsed.error !== null ? (
        <Text style={styles.invalid}>{ITEMS_INVALID}</Text>
      ) : null}
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  mono: { fontFamily: 'monospace' },
  invalid: { fontSize: T.help, textAlign: 'right', color: palette.errText },
});
