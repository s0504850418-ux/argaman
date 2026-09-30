import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createChecklistTemplate, listChecklistTemplates } from '@argaman/api-client';
import {
  BottomSheet,
  Button,
  Empty,
  ErrorPanel,
  Field,
  ListRow,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { hebrewCount } from '@argaman/shared-types';

import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { parseChecklistItems } from '@/lib/checklist-templates';
import { useAction } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Preventive maintenance checklists, as the web's `/checklists`, in the
 * round-2c language: compact rows, each opening the list's own edit screen;
 * a new list opens from the top action into one sheet.
 *
 * A template is retired rather than deleted, because a visit that used it
 * still points at it. The technician assigned to the visit fills the list
 * in; what the owner sees is the filled form, on the visit.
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
  const router = useRouter();
  const load = useCallback(() => listChecklistTemplates(api), [api]);
  const state = useAsync(load, [api]);
  const [adding, setAdding] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>רשימות התחזוקה המונעת שהטכנאים ממלאים בביקור.</Text>
      {/* The "מי ממלא" block, as the one line it needed. */}
      <Text style={styles.hint}>
        ממלא אותן הטכנאי המשובץ לביקור, באפליקציית הטכנאי; המשרד רואה את מה שמולא במסך הביקור.
      </Text>

      {/* The new list opens from the top of the screen (owner instruction, part F). */}
      <Button label="רשימה חדשה" onPress={() => setAdding(true)} />
      {adding ? (
        <CreateTemplateSheet
          onClose={() => setAdding(false)}
          onCreated={() => {
            setAdding(false);
            state.reload();
          }}
        />
      ) : null}

      <Loaded state={state} notFound="בדיקות התחזוקה לא נטענו.">
        {(templates) =>
          templates.length === 0 ? (
            <Empty label="לא הוגדרו בדיקות תחזוקה." />
          ) : (
            templates.map((template) => (
              <ListRow
                key={template.id}
                title={template.name}
                badge={template.is_active ? 'פעילה' : 'הוצאה משימוש'}
                {...(template.is_active ? { badgeTone: 'done' as const } : {})}
                line2={hebrewCount(template.items.length, 'סעיף אחד', 'סעיפים')}
                onPress={() => router.push(`/staff/checklists/${template.id}`)}
              />
            ))
          )
        }
      </Loaded>
    </ScrollView>
  );
}

function CreateTemplateSheet({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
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
      onCreated();
    }, 'הרשימה נשמרה.');
  };

  return (
    <BottomSheet
      visible
      title="רשימה חדשה"
      explanation="רשימה שהוצאה משימוש נשארת על הביקורים שכבר השתמשו בה, ואינה נבחרת יותר לביקורים חדשים."
      submitLabel="יצירת הרשימה"
      cancelLabel="חזרה לרשימות"
      busy={action.busy}
      submitDisabled={!canSubmit}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field label="שם הרשימה" value={name} onChangeText={setName} editable={!action.busy} />
      <Field
        label="סעיפי הבדיקה"
        value={items}
        onChangeText={setItems}
        multiline
        editable={!action.busy}
      />
      <Text style={styles.hint}>
        סעיף אחד בכל שורה, בתבנית <Text style={styles.mono}>מזהה: תיאור</Text> — למשל{' '}
        <Text style={styles.mono}>filters: ניקוי מסננים</Text>. המזהה נשאר קבוע גם אם התיאור ישתנה,
        וכך תוצאה שנרשמה בעבר אינה מאבדת את הסעיף שלה. אין לחזור על אותו מזהה פעמיים.
      </Text>
      {items.trim() !== '' && parsed.error !== null ? (
        <Text style={styles.invalid}>{ITEMS_INVALID}</Text>
      ) : null}
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  mono: { fontFamily: 'monospace' },
  invalid: { fontSize: T.help, textAlign: 'right', color: palette.errText },
});
