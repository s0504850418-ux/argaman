import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Eye, EyeOff } from 'lucide-react-native';

import { fieldProfile, palette } from '@argaman/design-tokens';
import type { ChipTone, DensityProfile } from '@argaman/design-tokens';

import type { PagedState } from './paging.ts';
import { chipLook, uiStyles } from './ui-styles.ts';

/**
 * The shared visual vocabulary of the one mobile application, in the
 * approved design language (@argaman/design-tokens): warm cream + blue,
 * Heebo for headings, buttons and labels, Assistant for text.
 *
 * Every piece reads its sizes from the density profile in context — the
 * field profile's large targets for every staff role, the portal profile
 * for a customer (roles.ts `profileFor`) — so one component renders both
 * surfaces without either writing a size of its own. A colour or a type
 * size written outside the tokens package fails
 * tests/unit/design-hardcoded-styles.test.ts.
 *
 * Everything is right-aligned: the entire interface is Hebrew.
 */

const UiProfileContext = createContext<DensityProfile>(fieldProfile);

/** The root wraps the navigator; screens below render at this density. */
export function UiProfileProvider({
  profile,
  children,
}: {
  profile: DensityProfile;
  children: ReactNode;
}) {
  return <UiProfileContext.Provider value={profile}>{children}</UiProfileContext.Provider>;
}

export function useUiProfile(): DensityProfile {
  return useContext(UiProfileContext);
}

/** The computed styles for the profile in context, built once per profile. */
export function useUi() {
  const profile = useUiProfile();
  return useMemo(() => StyleSheet.create(flatten(uiStyles(profile))), [profile]);
}

/*
 * StyleSheet.create wants a flat map; uiStyles is nested for the test's
 * readability. The flattening joins the path with '_', so `button.md`
 * becomes `button_md`.
 */
type FlatStyles = Record<string, object>;
function flatten(styles: object, prefix = ''): FlatStyles {
  const out: FlatStyles = {};
  for (const [key, value] of Object.entries(styles) as [string, unknown][]) {
    const name = prefix === '' ? key : `${prefix}_${key}`;
    if (typeof value === 'object' && value !== null && !isLeafStyle(value)) {
      Object.assign(out, flatten(value, name));
    } else {
      out[name] = value as object;
    }
  }
  return out;
}
function isLeafStyle(value: object): boolean {
  return Object.values(value).some((inner) => typeof inner !== 'object' || inner === null);
}

export function Screen({ children }: { children: ReactNode }) {
  const ui = useUi();
  return <View style={ui['screen']}>{children}</View>;
}

export function SectionTitle({ children }: { children: ReactNode }) {
  const ui = useUi();
  return <Text style={ui['sectionTitle']}>{children}</Text>;
}

export function Loading({ label = 'טוען…' }: { label?: string }) {
  const ui = useUi();
  return (
    <View style={ui['centred']}>
      <ActivityIndicator color={palette.blue} />
      <Text style={ui['muted']}>{label}</Text>
    </View>
  );
}

export function Empty({ label }: { label: string }) {
  const ui = useUi();
  return (
    <View style={ui['centred']}>
      <Text style={ui['muted']}>{label}</Text>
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
  const ui = useUi();
  return (
    <View style={ui['errorPanel']}>
      <Text style={ui['errorText']}>{message}</Text>
      {reference == null || reference === '' ? null : (
        <Text style={ui['reference']}>מזהה תקלה: {reference.slice(0, 8)}</Text>
      )}
      {onRetry === undefined ? null : <Button label="נסו שוב" onPress={onRetry} tone="secondary" />}
    </View>
  );
}

export type ButtonTone = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export function Button({
  label,
  onPress,
  disabled = false,
  tone = 'primary',
  size = 'md',
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: ButtonTone;
  size?: ButtonSize;
}) {
  const ui = useUi();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        ui[`button_${size}`],
        ui[`buttonTone_${tone}`],
        disabled ? ui['buttonDisabled'] : null,
        pressed && !disabled ? ui['buttonPressed'] : null,
      ]}
    >
      <Text style={[ui[`buttonLabel_${size}`], ui[`buttonLabelTone_${tone}`]]}>{label}</Text>
    </Pressable>
  );
}

/** One labelled value in a detail view. */
export function Row({ label, value }: { label: string; value: ReactNode }) {
  const ui = useUi();
  return (
    <View style={ui['row']}>
      <Text style={ui['rowLabel']}>{label}</Text>
      <Text style={ui['rowValue']}>{value}</Text>
    </View>
  );
}

/**
 * A short status word, so a list can be scanned rather than read.
 *
 * The six looks are the design language's (Main.html "סטטוסים"); the default
 * is the planned/sky look every existing call site had.
 */
export function Badge({ label, tone = 'planned' }: { label: string; tone?: ChipTone }) {
  const ui = useUi();
  const look = chipLook(tone);
  return (
    <View style={[ui['badge'], look.badge]}>
      <Text style={[ui['badgeText'], look.text]}>{label}</Text>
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
  const ui = useUi();
  return <Text style={ui['note']}>{children}</Text>;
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
  const ui = useUi();
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={{ selected: active, disabled }}
      onPress={onPress}
      disabled={disabled}
      style={[ui['chip'], active ? ui['chipActive'] : null, disabled ? ui['dimmed'] : null]}
    >
      <Text style={[ui['chipText'], active ? ui['chipTextActive'] : null]}>{label}</Text>
    </Pressable>
  );
}

/**
 * A labelled text input, single line or multiline.
 *
 * The one hard rule of every field in the system (owner instruction 5ב):
 * white ground, sand border, the typed text always at full contrast, the
 * placeholder in its own colour, and on focus a blue border.
 */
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
  error,
  testID,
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
  /** Shown under the box, with the err border. */
  error?: string | null;
  /** A stable handle for the device E2E flows (Maestro) — never styling. */
  testID?: string;
}) {
  const ui = useUi();
  const [focused, setFocused] = useState(false);
  return (
    <View style={ui['field']}>
      <Text style={ui['fieldLabel']}>{label}</Text>
      <TextInput
        style={[
          ui['input'],
          multiline ? ui['inputMultiline'] : null,
          focused ? ui['inputFocused'] : null,
          error == null || error === '' ? null : ui['inputError'],
        ]}
        value={value}
        onChangeText={onChangeText}
        editable={editable}
        multiline={multiline}
        placeholderTextColor={palette.placeholder}
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
        }}
        {...(maxLength === undefined ? {} : { maxLength })}
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(keyboardType === undefined ? {} : { keyboardType })}
        {...(onSubmitEditing === undefined ? {} : { onSubmitEditing })}
        {...(testID === undefined ? {} : { testID })}
      />
      {error == null || error === '' ? null : <Text style={ui['fieldError']}>{error}</Text>}
    </View>
  );
}

/**
 * A password box with the show/hide eye every password field must carry
 * (owner instruction 5ב): a 44px target with its name for the screen
 * reader, flipping the entry between hidden and shown.
 */
export function PasswordField({
  label,
  value,
  onChangeText,
  editable = true,
  onSubmitEditing,
  testID,
}: {
  label: string;
  value: string;
  onChangeText: (next: string) => void;
  editable?: boolean;
  onSubmitEditing?: () => void;
  /** A stable handle for the device E2E flows (Maestro) — never styling. */
  testID?: string;
}) {
  const ui = useUi();
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(false);
  return (
    <View style={ui['field']}>
      <Text style={ui['fieldLabel']}>{label}</Text>
      <View>
        <TextInput
          style={[ui['input'], focused ? ui['inputFocused'] : null]}
          value={value}
          onChangeText={onChangeText}
          editable={editable}
          secureTextEntry={!shown}
          autoCapitalize="none"
          autoCorrect={false}
          placeholderTextColor={palette.placeholder}
          onFocus={() => {
            setFocused(true);
          }}
          onBlur={() => {
            setFocused(false);
          }}
          {...(onSubmitEditing === undefined ? {} : { onSubmitEditing })}
          {...(testID === undefined ? {} : { testID })}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={shown ? 'הסתר סיסמה' : 'הצג סיסמה'}
          onPress={() => {
            setShown((current) => !current);
          }}
          style={ui['eyeButton']}
        >
          {shown ? (
            <EyeOff color={palette.muted} size={20} />
          ) : (
            <Eye color={palette.muted} size={20} />
          )}
        </Pressable>
      </View>
    </View>
  );
}

/*
 * Dates and numbers (owner instruction, round 2a item 5, 2026-09-29): a date
 * is never typed. Every date field opens a calendar and every amount or
 * count opens the digits keyboard. Since round 2c the calendar is the app's
 * own sheet — `DateField` and `TimeField` live in date-picker.tsx, exported
 * from the same package index — and the wire stays `YYYY-MM-DD` / `HH:MM`.
 * tests/unit/date-number-fields.test.ts holds every screen to it.
 */

/**
 * An amount or a count: the digits keyboard, never the letters.
 *
 * `kind="decimal"` for money and hours (a decimal point on the keyboard),
 * `kind="integer"` for visits, minutes and counts.
 */
export function NumberField({
  label,
  value,
  onChangeText,
  kind,
  editable = true,
  maxLength,
  placeholder,
  error,
}: {
  label: string;
  value: string;
  onChangeText: (next: string) => void;
  kind: 'decimal' | 'integer';
  editable?: boolean;
  maxLength?: number;
  placeholder?: string;
  error?: string | null;
}) {
  return (
    <Field
      label={label}
      value={value}
      onChangeText={onChangeText}
      editable={editable}
      keyboardType={kind === 'decimal' ? 'decimal-pad' : 'number-pad'}
      {...(maxLength === undefined ? {} : { maxLength })}
      {...(placeholder === undefined ? {} : { placeholder })}
      {...(error === undefined ? {} : { error })}
    />
  );
}

/**
 * A question before an act that cannot be taken back lightly — disabling an
 * employee, archiving a customer, sending a request. The app's own window,
 * in the app's language and type, never the system's Alert.alert (owner
 * instruction, round 2a). `children` carries what the act needs, such as a
 * reason field.
 */
export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel,
  cancelLabel = 'חזרה',
  tone = 'primary',
  busy = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  children,
}: {
  visible: boolean;
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  busy?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const ui = useUi();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={ui['dialogRoot']}>
        <Pressable
          accessibilityLabel="סגירה"
          style={ui['dialogBackdrop']}
          onPress={busy ? undefined : onCancel}
        />
        <View style={ui['dialogCard']} accessibilityViewIsModal>
          <Text style={ui['dialogTitle']} accessibilityRole="header">
            {title}
          </Text>
          {message === undefined ? null : <Text style={ui['note']}>{message}</Text>}
          {children}
          <View style={ui['dialogActions']}>
            <Button
              label={busy ? 'שולח…' : confirmLabel}
              tone={tone}
              onPress={onConfirm}
              disabled={busy || confirmDisabled}
            />
            <Button label={cancelLabel} tone="secondary" onPress={onCancel} disabled={busy} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

/**
 * "נשמר ✓" (round 2b item 3א): the quiet acknowledgement, beside the control
 * that acted, that a save actually reached the server. Shown only after a
 * successful online round-trip — a change that was merely queued shows the
 * queued notice instead — and it leaves by itself after about two seconds.
 */
export const SAVED_FLASH_TEXT = 'נשמר ✓';

/** How long the acknowledgement stays before it fades away. */
export const SAVED_FLASH_VISIBLE_MS = 2000;

/**
 * Owns the flash's timing so screens share one behaviour and a test can read
 * `visible` as plain state instead of racing a timer: `flash()` shows it and
 * schedules the fade; unmounting cancels the pending hide.
 */
export function useSavedFlash(visibleForMs: number = SAVED_FLASH_VISIBLE_MS): {
  visible: boolean;
  flash: () => void;
} {
  const [visible, setVisible] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const flash = useCallback(() => {
    setVisible(true);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setVisible(false);
    }, visibleForMs);
  }, [visibleForMs]);

  return { visible, flash };
}

/** The acknowledgement itself: nothing at all until `visible`. */
export function SavedFlash({ visible }: { visible: boolean }) {
  const ui = useUi();
  if (!visible) return null;
  return <Text style={ui['savedFlash']}>{SAVED_FLASH_TEXT}</Text>;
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
  const ui = useUi();
  if (state.loading || state.error !== null) return null;
  if (!state.hasMore && state.moreError === null) return null;
  return (
    <View style={ui['loadMore']}>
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

/**
 * A surface. `variant="accent"` carries the 4px blue top bar of the
 * emphasised reference card; `variant="dark"` is the deep-blue surface for
 * the one number a screen leads with; `emphasis` adds the raised shadow.
 */
export function Card({
  children,
  onPress,
  variant = 'plain',
  emphasis = false,
}: {
  children: ReactNode;
  onPress?: () => void;
  variant?: 'plain' | 'accent' | 'dark';
  emphasis?: boolean;
}) {
  const ui = useUi();
  const surface = [
    variant === 'dark' ? ui['cardDark'] : ui['card'],
    variant === 'accent' ? ui['cardAccent'] : null,
    emphasis ? ui['cardEmphasis'] : null,
  ];
  if (onPress === undefined) return <View style={surface}>{children}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [...surface, pressed ? ui['cardPressed'] : null]}
    >
      {children}
    </Pressable>
  );
}
