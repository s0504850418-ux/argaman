import { useState } from 'react';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  Button,
  Card,
  Chip,
  ErrorPanel,
  Field,
  Loading,
  Note,
  SectionTitle,
  useSession,
} from '@argaman/mobile-core';
import type { AsyncState } from '@argaman/mobile-core';

import type { ActionState } from '@/lib/staff';

/**
 * The few pieces the owner's screens repeat: a loaded-or-not wrapper, a form
 * card with its submit and its outcome, a picker for a long list, and the
 * refusal shown to the office where a screen is the owner's alone.
 */

/** Renders one of loading, failed-with-retry, or the content. Never nothing. */
export function Loaded<T>({
  state,
  notFound,
  children,
}: {
  state: AsyncState<T>;
  notFound: string;
  children: (data: T) => ReactNode;
}) {
  if (state.loading) return <Loading />;
  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? notFound}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }
  return <>{children(state.data)}</>;
}

/**
 * The owner's screens, refused to everyone else in words.
 *
 * DECISIONS.md section 18 (amended 2026-09-23): the full surface is the
 * owner's; the office keeps the inbox and the web. The API refuses either
 * way; this keeps the office from a screen of refusals.
 */
export function OwnerOnly({ children }: { children: ReactNode }) {
  const { actor } = useSession();
  if (actor?.actor_type === 'employee' && actor.role === 'owner_admin') return <>{children}</>;
  return (
    <View style={styles.padded}>
      <Note>מסך זה פתוח להנהלה בלבד באפליקציה. המשרד עובד בממשק הניהול במחשב.</Note>
    </View>
  );
}

/** A form card: title, an optional explanation, the fields, the button, the outcome. */
export function FormCard({
  title,
  description,
  action,
  submitLabel,
  onSubmit,
  disabled = false,
  tone = 'primary',
  children,
}: {
  title: string;
  description?: string;
  action: ActionState;
  submitLabel: string;
  onSubmit: () => void;
  disabled?: boolean;
  tone?: 'primary' | 'secondary' | 'danger';
  children?: ReactNode;
}) {
  return (
    <Card>
      <Text style={styles.formTitle}>{title}</Text>
      {description === undefined ? null : <Text style={styles.hint}>{description}</Text>}
      {children}
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
      {action.done === null ? null : <Text style={styles.done}>{action.done}</Text>}
      <Button
        label={action.busy ? 'שולח…' : submitLabel}
        onPress={onSubmit}
        disabled={disabled || action.busy}
        tone={tone}
      />
    </Card>
  );
}

export interface PickerOption {
  value: string;
  label: string;
}

/**
 * One choice from a list that may be long.
 *
 * A row of chips is fine for five statuses and useless for two hundred sites,
 * so past a handful the list is filtered by a text field first. The chosen
 * option is always shown, filtered or not.
 */
export function Picker({
  label,
  options,
  value,
  onChange,
  emptyLabel,
  disabled = false,
}: {
  label: string;
  options: readonly PickerOption[];
  value: string | null;
  onChange: (next: string | null) => void;
  /** Offered as a chip meaning "none" when given. */
  emptyLabel?: string;
  disabled?: boolean;
}) {
  const [filter, setFilter] = useState('');
  const needle = filter.trim();
  const shown = (
    needle === '' ? options : options.filter((option) => option.label.includes(needle))
  ).slice(0, 30);
  const chosen = options.find((option) => option.value === value);

  return (
    <View style={styles.picker}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {options.length > 8 ? (
        <Field label="חיפוש" value={filter} onChangeText={setFilter} editable={!disabled} />
      ) : null}
      <View style={styles.chips}>
        {emptyLabel === undefined ? null : (
          <Chip
            label={emptyLabel}
            active={value === null}
            disabled={disabled}
            onPress={() => onChange(null)}
          />
        )}
        {chosen !== undefined && !shown.some((option) => option.value === chosen.value) ? (
          <Chip label={chosen.label} active disabled={disabled} onPress={() => undefined} />
        ) : null}
        {shown.map((option) => (
          <Chip
            key={option.value}
            label={option.label}
            active={option.value === value}
            disabled={disabled}
            onPress={() => onChange(option.value)}
          />
        ))}
      </View>
      {shown.length < options.length ? (
        <Text style={styles.hint}>
          מוצגות {String(shown.length)} מתוך {String(options.length)}. צמצמו בחיפוש.
        </Text>
      ) : null}
    </View>
  );
}

/** A horizontal row of filter chips. */
export function FilterRow({ children }: { children: ReactNode }) {
  return <View style={styles.chips}>{children}</View>;
}

/** The paged-list pieces live in mobile-core, beside the other screen states. */
export { LoadMore, PagedList } from '@argaman/mobile-core';

/**
 * One headline number, as the web's `Stat`: a label, the number, a line
 * under it, and the screen it opens. `danger` is for the one tile that must
 * be seen before anything else — an open emergency — and for nothing that is
 * merely large.
 */
export function Tile({
  label,
  value,
  hint,
  onPress,
  danger = false,
}: {
  label: string;
  value: string;
  hint?: string;
  onPress?: () => void;
  danger?: boolean;
}) {
  const body = (
    <>
      <Text style={styles.tileLabel}>{label}</Text>
      <Text style={[styles.tileValue, danger ? styles.tileValueDanger : null]}>{value}</Text>
      {hint === undefined ? null : <Text style={styles.hint}>{hint}</Text>}
    </>
  );
  const surface = [styles.tile, danger ? styles.tileDanger : null];
  if (onPress === undefined) return <View style={surface}>{body}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [...surface, pressed ? styles.tilePressed : null]}
    >
      {body}
    </Pressable>
  );
}

/** Tiles two abreast, wrapping; the web's three-column grid on a phone. */
export function TileRow({ children }: { children: ReactNode }) {
  return <View style={styles.tiles}>{children}</View>;
}

/** A heading with a one-line explanation under it. */
export function Heading({ title, description }: { title: string; description?: string }) {
  return (
    <View>
      <SectionTitle>{title}</SectionTitle>
      {description === undefined ? null : <Text style={styles.hint}>{description}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  padded: { flex: 1, padding: 16, gap: 10 },
  formTitle: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  done: { fontSize: 14, textAlign: 'right', color: '#166534' },
  picker: { gap: 6 },
  fieldLabel: { fontSize: 14, textAlign: 'right', opacity: 0.7 },
  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  tiles: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 10 },
  tile: {
    flexBasis: '47%',
    flexGrow: 1,
    gap: 4,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e9e5ef',
    backgroundColor: '#ffffff',
  },
  tileDanger: { borderColor: '#fca5a5', backgroundColor: '#fef2f2' },
  tilePressed: { opacity: 0.75 },
  tileLabel: { fontSize: 13, textAlign: 'right', opacity: 0.7 },
  tileValue: { fontSize: 22, fontWeight: '700', textAlign: 'right' },
  tileValueDanger: { color: '#b91c1c' },
});
