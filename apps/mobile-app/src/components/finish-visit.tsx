import { useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Button, ErrorPanel, displayMessage, newClientChangeId } from '@argaman/mobile-core';
import { hebrewCount } from '@argaman/shared-types';

import { useOffline } from '@/lib/offline';
import type { AppSyncReport } from '@/lib/offline';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;

/** One repair item still unmarked when the technician asked to finish. */
export interface OpenFinishItem {
  id: string;
  title: string;
  version: number;
}

/**
 * "סיום הביקור" with items still unmarked (round 2c part ד.4).
 *
 * Finishing never dead-ends and no item is left unexplained: instead of a
 * disabled button, one screen lists every open item with a required short
 * "למה לא הושלם?" beside it, and its own "סיום הביקור" at the end marks each
 * one 'לא הושלם' with its reason — the existing offline-capable status change
 * — and then queues the finish itself. The rule has not moved: the server
 * still requires every item terminal, the checklist still never blocks, and
 * an incomplete item still goes to the office to decide.
 *
 * Everything here rides the ordinary queue, so the whole flow works with no
 * signal exactly as with one.
 */
export function FinishOpenItems({
  visible,
  visitId,
  visitVersion,
  items,
  onClose,
  onFinished,
}: {
  visible: boolean;
  visitId: string;
  visitVersion: number;
  items: readonly OpenFinishItem[];
  onClose: () => void;
  /** Called after the incompletes and the finish were queued and a send was attempted. */
  onFinished: (report: AppSyncReport | null) => void;
}) {
  const { engine, syncNow, refresh } = useOffline();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reasonOf = (id: string) => (reasons[id] ?? '').trim();
  const everyExplained = items.every((item) => reasonOf(item.id).length > 0);

  const submit = () => {
    if (busy || engine === null || !everyExplained) return;
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        // Each unmarked item becomes 'לא הושלם' with its reason — the same
        // queued change its own screen makes — and only then the finish, so
        // the server receives them in the order the rule needs.
        for (const item of items) {
          await engine.queueChange({
            entity: 'ticket',
            entityId: item.id,
            operation: {
              kind: 'ticket_status',
              status: 'incomplete',
              incomplete_reason: reasonOf(item.id),
              note: null,
            },
            localBaseVersion: item.version,
            clientChangeId: newClientChangeId(),
          });
        }
        await engine.queueChange({
          entity: 'visit',
          entityId: visitId,
          operation: { kind: 'visit_status', status: 'completed' },
          localBaseVersion: visitVersion,
          clientChangeId: newClientChangeId(),
        });
        const report = await syncNow();
        await refresh();
        setReasons({});
        onFinished(report);
      } catch (thrown: unknown) {
        setError(displayMessage(thrown));
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={busy ? () => undefined : onClose}
    >
      <ScrollView style={styles.root} contentContainerStyle={styles.content}>
        <Text style={styles.title} accessibilityRole="header">
          סיום הביקור
        </Text>
        <Text style={styles.explanation}>
          {`${items.length === 1 ? 'פריט אחד עדיין לא סומן' : `${hebrewCount(items.length, 'פריט אחד', 'פריטים')} עדיין לא סומנו`}. כתבו ליד כל אחד למה לא הושלם — הוא יסומן ׳לא הושלם׳ עם הסיבה, והמשרד יחליט מה הלאה.`}
        </Text>

        {error === null ? null : <ErrorPanel message={error} />}

        {items.map((item) => (
          <View key={item.id} style={styles.item}>
            <Text style={styles.itemTitle}>{item.title}</Text>
            <TextInput
              style={styles.input}
              value={reasons[item.id] ?? ''}
              onChangeText={(next) => {
                setReasons((current) => ({ ...current, [item.id]: next }));
              }}
              placeholder="למה לא הושלם?"
              placeholderTextColor={palette.placeholder}
              editable={!busy}
              maxLength={2000}
            />
          </View>
        ))}

        <Button
          label={busy ? 'מעדכן…' : 'סיום הביקור'}
          size="lg"
          onPress={submit}
          disabled={busy || !everyExplained}
        />
        <Button label="חזרה לביקור" tone="secondary" onPress={onClose} disabled={busy} />
      </ScrollView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.base },
  content: { padding: 16, gap: 12, paddingBottom: 32 },
  title: { fontSize: T.screenTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  explanation: { fontSize: T.help, textAlign: 'right', opacity: 0.8, lineHeight: 19 },
  item: { gap: 6 },
  itemTitle: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  input: {
    borderWidth: 1,
    borderColor: palette.sand,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: T.body,
    textAlign: 'right',
    minHeight: 56,
    textAlignVertical: 'top',
    backgroundColor: palette.white,
  },
});
