import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, Text, View } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';

import { palette } from '@argaman/design-tokens';
import type { ChipTone } from '@argaman/design-tokens';

import { entityUiStyles } from './entity-ui-styles.ts';
import { Badge, Button, Card, useUiProfile } from './ui.tsx';

/**
 * The entity-screen primitives (owner instruction, round 2b items 10א/10ב/10ה).
 *
 * A screen about one thing has exactly three ways to present something:
 * information is on the screen; a short action is a row under "עוד פעולות"
 * opening a `BottomSheet` with one form; a complex flow is its own screen,
 * linked as a row. These are the pieces the first two are built from.
 */

function useEntityUi() {
  const profile = useUiProfile();
  return useMemo(() => entityUiStyles(profile), [profile]);
}

/**
 * The one window a short action opens into: anchored to the bottom of the
 * screen, a grab handle, the action's name, ONE explanation sentence, the
 * action's fields, and two buttons that both say what they do — "חזרה
 * לקריאה" beside "ביטול הקריאה", never a generic confirmation. Both labels
 * are required for that reason. `danger` colours the title and the submit
 * for an act that needs a reason and leaves a mark.
 *
 * Never a sheet inside a sheet: whatever opens from here is a screen.
 */
export function BottomSheet({
  visible,
  title,
  explanation,
  submitLabel,
  cancelLabel,
  onSubmit,
  onClose,
  tone = 'primary',
  busy = false,
  submitDisabled = false,
  children,
}: {
  visible: boolean;
  title: string;
  /** One sentence: what happens, and what it costs. */
  explanation: string;
  /** Names the act ("שמירת השיבוץ", "ביטול הקריאה") — never "אישור". */
  submitLabel: string;
  /** Names the way back ("חזרה לקריאה") — never "ביטול" alone beside a cancel act. */
  cancelLabel: string;
  onSubmit: () => void;
  onClose: () => void;
  tone?: 'primary' | 'danger';
  busy?: boolean;
  submitDisabled?: boolean;
  children?: ReactNode;
}) {
  const s = useEntityUi();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={s.sheet.root}
      >
        <Pressable
          accessibilityLabel="סגירה"
          style={s.sheet.backdrop}
          onPress={busy ? undefined : onClose}
        />
        <View style={s.sheet.card} accessibilityViewIsModal>
          <View style={s.sheet.handle} />
          <Text
            style={[s.sheet.title, tone === 'danger' ? s.sheet.titleDanger : null]}
            accessibilityRole="header"
          >
            {title}
          </Text>
          <Text style={s.sheet.explanation}>{explanation}</Text>
          {children}
          <View style={s.sheet.actions}>
            <View style={s.sheet.action}>
              <Button label={cancelLabel} tone="secondary" onPress={onClose} disabled={busy} />
            </View>
            <View style={s.sheet.action}>
              <Button
                label={busy ? 'שולח…' : submitLabel}
                tone={tone}
                onPress={onSubmit}
                disabled={busy || submitDisabled}
              />
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/**
 * One action under "עוד פעולות": a 52px row that names the action in bold
 * and explains it in one sentence beneath, with the chevron that promises a
 * sheet or a screen. The explanation is required — a row that cannot say
 * what it costs is not ready to be offered. `danger` is red on the error
 * tint and must always be the LAST row of its list.
 */
export function ActionRow({
  title,
  explanation,
  onPress,
  danger = false,
  disabled = false,
}: {
  title: string;
  explanation: string;
  onPress: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  const s = useEntityUi();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        s.actionRow.row,
        danger ? s.actionRow.rowDanger : null,
        pressed && !disabled ? s.actionRow.pressed : null,
      ]}
    >
      <View style={s.actionRow.body}>
        <Text style={[s.actionRow.title, danger ? s.actionRow.titleDanger : null]}>{title}</Text>
        <Text style={[s.actionRow.explanation, danger ? s.actionRow.explanationDanger : null]}>
          {explanation}
        </Text>
      </View>
      <ChevronLeft color={danger ? palette.errText : palette.placeholder} size={18} />
    </Pressable>
  );
}

/**
 * The one card of facts an entity screen leads with: 3–5 key/value `Row`s
 * (the existing Row fits) and nothing else. Never a card inside a card.
 * `onPress` when the facts themselves open a screen (a site card, say).
 */
export function FactsCard({ children, onPress }: { children: ReactNode; onPress?: () => void }) {
  return <Card {...(onPress === undefined ? {} : { onPress })}>{children}</Card>;
}

/**
 * One row of a list (round 2b item 10ה): a fixed three-line shape —
 * [name — status] / [context] / [detail] — under a thin separator line,
 * not a detail card per item. A line whose data the list does not carry is
 * simply not passed; the row shows what exists. `contextLines` lets the one
 * list whose second line is the content itself (a notification's body) keep
 * two lines of it.
 */
export function ListRow({
  title,
  badge,
  badgeTone = 'planned',
  line2,
  line3,
  contextLines = 1,
  onPress,
}: {
  title: string;
  badge?: string;
  badgeTone?: ChipTone;
  line2?: string;
  line3?: string;
  contextLines?: 1 | 2;
  onPress?: () => void;
}) {
  const s = useEntityUi();
  const body = (
    <>
      <View style={s.listRow.top}>
        <Text style={s.listRow.title} numberOfLines={1}>
          {title}
        </Text>
        {badge === undefined ? null : <Badge label={badge} tone={badgeTone} />}
      </View>
      {line2 === undefined ? null : (
        <Text style={s.listRow.line} numberOfLines={contextLines}>
          {line2}
        </Text>
      )}
      {line3 === undefined ? null : (
        <Text style={s.listRow.line} numberOfLines={1}>
          {line3}
        </Text>
      )}
    </>
  );
  if (onPress === undefined) return <View style={s.listRow.row}>{body}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [s.listRow.row, pressed ? s.listRow.pressed : null]}
    >
      {body}
    </Pressable>
  );
}
