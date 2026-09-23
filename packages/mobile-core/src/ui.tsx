import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { ReactNode } from 'react';

import type { PagedState } from './paging.ts';

/**
 * The handful of states every screen in both apps has to render.
 *
 * Not a design system — there is no theme, no tokens and no variants. It is
 * the four outcomes a remote read can have, written once so that no screen
 * quietly forgets one of them and shows a blank page when a request fails.
 *
 * Everything is right-aligned: the entire interface is Hebrew.
 */

export function Screen({ children }: { children: ReactNode }) {
  return <View style={styles.screen}>{children}</View>;
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <Text style={styles.sectionTitle}>{children}</Text>;
}

export function Loading({ label = 'טוען…' }: { label?: string }) {
  return (
    <View style={styles.centred}>
      <ActivityIndicator />
      <Text style={styles.muted}>{label}</Text>
    </View>
  );
}

export function Empty({ label }: { label: string }) {
  return (
    <View style={styles.centred}>
      <Text style={styles.muted}>{label}</Text>
    </View>
  );
}

/**
 * A failed read, with the request id and a way to try again.
 *
 * The reference is shown rather than hidden: it is what ties a technician's
 * "it did not work" to a specific line in the server log, and asking them to
 * reproduce the failure later is worse than showing eight characters now.
 */
export function ErrorPanel({
  message,
  reference,
  onRetry,
}: {
  message: string;
  reference?: string | null;
  onRetry?: (() => void) | undefined;
}) {
  return (
    <View style={styles.errorPanel}>
      <Text style={styles.errorText}>{message}</Text>
      {reference == null || reference === '' ? null : (
        <Text style={styles.reference}>מזהה תקלה: {reference.slice(0, 8)}</Text>
      )}
      {onRetry === undefined ? null : <Button label="נסו שוב" onPress={onRetry} tone="secondary" />}
    </View>
  );
}

export function Button({
  label,
  onPress,
  disabled = false,
  tone = 'primary',
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: 'primary' | 'secondary' | 'danger';
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        TONE_STYLE[tone],
        disabled ? styles.buttonDisabled : null,
        pressed && !disabled ? styles.buttonPressed : null,
      ]}
    >
      <Text style={[styles.buttonLabel, tone === 'secondary' ? styles.buttonLabelDark : null]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** One labelled value in a detail view. */
export function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

/** A short status word, so a list can be scanned rather than read. */
export function Badge({ label }: { label: string }) {
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>{label}</Text>
    </View>
  );
}

/**
 * A sentence explaining something the screen is not going to do.
 *
 * Both apps have places where an action exists in the business but not for the
 * person holding the phone — a site employee cannot approve spend, a customer
 * cannot price an emergency. Saying so is better than an empty screen and far
 * better than a button that refuses.
 */
export function Note({ children }: { children: ReactNode }) {
  return <Text style={styles.note}>{children}</Text>;
}

/**
 * One selectable option: a status filter, a site, a priority.
 *
 * `radio` rather than `button` when it belongs to a group, so a screen reader
 * announces it as one choice among several rather than as an isolated control.
 */
export function Chip({
  label,
  active,
  onPress,
  disabled = false,
  role = 'radio',
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  disabled?: boolean;
  role?: 'radio' | 'button';
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={{ selected: active, disabled }}
      onPress={onPress}
      disabled={disabled}
      style={[styles.chip, active ? styles.chipActive : null, disabled ? styles.dimmed : null]}
    >
      <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>{label}</Text>
    </Pressable>
  );
}

/** A labelled text input, single line or multiline. */
export function Field({
  label,
  value,
  onChangeText,
  editable = true,
  multiline = false,
  maxLength,
  placeholder,
  keyboardType,
  onSubmitEditing,
}: {
  label: string;
  value: string;
  onChangeText: (next: string) => void;
  editable?: boolean;
  multiline?: boolean;
  maxLength?: number;
  placeholder?: string;
  keyboardType?: 'default' | 'email-address' | 'number-pad' | 'decimal-pad';
  onSubmitEditing?: () => void;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        style={[styles.input, multiline ? styles.inputMultiline : null]}
        value={value}
        onChangeText={onChangeText}
        editable={editable}
        multiline={multiline}
        {...(maxLength === undefined ? {} : { maxLength })}
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(keyboardType === undefined ? {} : { keyboardType })}
        {...(onSubmitEditing === undefined ? {} : { onSubmitEditing })}
      />
    </View>
  );
}

/**
 * The next page of a paged list, on request.
 *
 * Nothing while the first page loads or failed; nothing when the server said
 * the list ended; otherwise the button, with how many rows are on screen so
 * the person knows the list goes on. A failed later page keeps the rows
 * already read and says what happened under them.
 */
export function LoadMore<T>({ state }: { state: PagedState<T> }) {
  if (state.loading || state.error !== null) return null;
  if (!state.hasMore && state.moreError === null) return null;
  return (
    <View style={styles.loadMore}>
      {state.moreError === null ? null : <ErrorPanel message={state.moreError} />}
      {state.hasMore ? (
        <Button
          label={state.loadingMore ? 'טוען…' : `טעינת עוד (מוצגים ${String(state.items.length)})`}
          tone="secondary"
          onPress={state.loadMore}
          disabled={state.loadingMore}
        />
      ) : null}
    </View>
  );
}

/**
 * A paged list on screen: loading, a failure with retry, the empty sentence,
 * or every row read so far followed by the "more" button.
 */
export function PagedList<T>({
  state,
  empty,
  notLoaded,
  children,
}: {
  state: PagedState<T>;
  /** The sentence for a list with nothing in it. */
  empty: string;
  /** The sentence for a first page that failed without a message. */
  notLoaded: string;
  children: (items: T[]) => ReactNode;
}) {
  if (state.loading) return <Loading />;
  if (state.error !== null) {
    return (
      <ErrorPanel
        message={state.error === '' ? notLoaded : state.error}
        reference={state.errorReference}
        onRetry={state.reload}
      />
    );
  }
  if (state.items.length === 0) return <Empty label={empty} />;
  return (
    <>
      {children(state.items)}
      <LoadMore state={state} />
    </>
  );
}

export function Card({ children, onPress }: { children: ReactNode; onPress?: () => void }) {
  if (onPress === undefined) return <View style={styles.card}>{children}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed ? styles.cardPressed : null]}
    >
      {children}
    </Pressable>
  );
}

const TONE_STYLE = StyleSheet.create({
  primary: { backgroundColor: '#4c1d95' },
  secondary: { backgroundColor: '#ede9fe' },
  danger: { backgroundColor: '#b91c1c' },
});

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, gap: 12, backgroundColor: '#faf9fb' },
  sectionTitle: { fontSize: 17, fontWeight: '600', textAlign: 'right', marginTop: 8 },
  centred: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24 },
  muted: { fontSize: 15, textAlign: 'center', opacity: 0.6 },
  errorPanel: {
    gap: 8,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#fca5a5',
    backgroundColor: '#fef2f2',
  },
  errorText: { fontSize: 15, textAlign: 'right', color: '#7f1d1d' },
  reference: { fontSize: 12, textAlign: 'right', color: '#7f1d1d', opacity: 0.7 },
  button: { paddingVertical: 12, paddingHorizontal: 16, borderRadius: 8, alignItems: 'center' },
  buttonPressed: { opacity: 0.8 },
  buttonDisabled: { opacity: 0.45 },
  buttonLabel: { fontSize: 15, fontWeight: '600', color: '#ffffff' },
  buttonLabelDark: { color: '#4c1d95' },
  row: {
    flexDirection: 'row-reverse',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 4,
  },
  rowLabel: { fontSize: 14, opacity: 0.6, textAlign: 'right' },
  rowValue: { fontSize: 15, textAlign: 'left', flexShrink: 1 },
  badge: {
    alignSelf: 'flex-end',
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderRadius: 999,
    backgroundColor: '#ede9fe',
  },
  badgeText: { fontSize: 12, color: '#4c1d95', fontWeight: '600' },
  card: {
    gap: 6,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e9e5ef',
    backgroundColor: '#ffffff',
  },
  cardPressed: { opacity: 0.75 },
  loadMore: { gap: 8, marginTop: 4 },
  note: { fontSize: 14, textAlign: 'right', opacity: 0.7, lineHeight: 21 },
  dimmed: { opacity: 0.45 },
  chip: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#d8d3e0',
    backgroundColor: '#ffffff',
  },
  chipActive: { borderColor: '#4c1d95', backgroundColor: '#ede9fe' },
  chipText: { fontSize: 14, textAlign: 'right', color: '#3f3a4a' },
  chipTextActive: { color: '#4c1d95', fontWeight: '600' },
  field: { gap: 4 },
  fieldLabel: { fontSize: 14, textAlign: 'right', opacity: 0.7 },
  input: {
    borderWidth: 1,
    borderColor: '#d8d3e0',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    textAlign: 'right',
    backgroundColor: '#ffffff',
  },
  inputMultiline: { minHeight: 96, textAlignVertical: 'top' },
});
