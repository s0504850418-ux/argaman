import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ChevronDown, ChevronLeft, ChevronUp, Search } from 'lucide-react-native';

import { palette } from '@argaman/design-tokens';
import type { ChipTone } from '@argaman/design-tokens';

import { entityUiStyles } from './entity-ui-styles.ts';
import { Badge, Button, Card, Empty, useUi, useUiProfile } from './ui.tsx';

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
 * לתקלה" beside "ביטול התקלה", never a generic confirmation. Both labels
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
  /** Names the act ("שמירת השיבוץ", "ביטול התקלה") — never "אישור". */
  submitLabel: string;
  /** Names the way back ("חזרה לתקלה") — never "ביטול" alone beside a cancel act. */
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
  dot = false,
}: {
  title: string;
  badge?: string;
  badgeTone?: ChipTone;
  line2?: string;
  line3?: string;
  contextLines?: 1 | 2;
  onPress?: () => void;
  /**
   * A small red circle before the title (finding 8, 2026-10-01): an open
   * emergency rides this row's site. It vanishes when the call closes.
   */
  dot?: boolean;
}) {
  const s = useEntityUi();
  const body = (
    <>
      <View style={s.listRow.top}>
        {dot ? (
          <View
            accessibilityLabel="קריאת חירום פתוחה"
            style={{
              width: 10,
              height: 10,
              borderRadius: 5,
              backgroundColor: palette.errText,
            }}
          />
        ) : null}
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

// ---------------------------------------------------------------------------
// Round 2c (principles 2, 6, 8): the search box, the one filter button, the
// closed select, the collapsed row and the grouped list. Every list screen is
// assembled from these — an open row of choice chips or a bare "חיפוש"
// heading is the old style these replace.
// ---------------------------------------------------------------------------

/**
 * The one search box a screen carries (principle 6): an icon and a
 * placeholder, never a "חיפוש" heading above it and never a button beside
 * it — it filters as it is typed.
 */
export function SearchField({
  value,
  onChangeText,
  placeholder = 'חיפוש',
  accessibilityLabel = 'חיפוש',
  onSubmitEditing,
}: {
  value: string;
  onChangeText: (next: string) => void;
  placeholder?: string;
  accessibilityLabel?: string;
  /** For the rare search that navigates on submit (the drawer's); filtering-as-typed needs none. */
  onSubmitEditing?: () => void;
}) {
  const s = useEntityUi();
  const [focused, setFocused] = useState(false);
  return (
    <View style={[s.searchField.box, focused ? s.searchField.boxFocused : null]}>
      <Search color={palette.placeholder} size={18} />
      <TextInput
        style={s.searchField.input}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={palette.placeholder}
        accessibilityLabel={accessibilityLabel}
        autoCorrect={false}
        {...(onSubmitEditing === undefined ? {} : { onSubmitEditing })}
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
        }}
      />
    </View>
  );
}

/** The closed box every picker field shows: the chosen value, or the ask. */
export function PickerBox({
  label,
  shown,
  placeholder,
  error,
  editable,
  onOpen,
  onClear,
}: {
  label: string;
  shown: string | null;
  placeholder: string;
  error?: string | null | undefined;
  editable: boolean;
  onOpen: () => void;
  onClear?: (() => void) | undefined;
}) {
  const ui = useUi();
  return (
    <View style={ui['field']}>
      <Text style={ui['fieldLabel']}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={shown === null ? label : `${label}: ${shown}`}
        accessibilityState={{ disabled: !editable }}
        disabled={!editable}
        onPress={onOpen}
        style={[
          ui['input'],
          ui['pickerBox'],
          error == null || error === '' ? null : ui['inputError'],
          editable ? null : ui['dimmed'],
        ]}
      >
        <Text style={shown === null ? ui['pickerPlaceholder'] : ui['pickerValue']}>
          {shown ?? placeholder}
        </Text>
      </Pressable>
      {onClear !== undefined && shown !== null && editable ? (
        <Pressable accessibilityRole="button" onPress={onClear}>
          <Text style={ui['pickerClear']}>ניקוי</Text>
        </Pressable>
      ) : null}
      {error == null || error === '' ? null : <Text style={ui['fieldError']}>{error}</Text>}
    </View>
  );
}

export interface ClosedSelectOption {
  value: string;
  label: string;
  /** A second line under the option — an address, a balance. */
  detail?: string;
  /** Extra text the search matches beyond the label — a customer's name on a site. */
  search?: string;
}

export interface ClosedSelectGroup {
  label: string;
  options: readonly ClosedSelectOption[];
}

const CLOSED_SELECT_SEARCH_FROM = 9;

/**
 * A choice field that is closed by default (principle 2): the box shows what
 * is chosen, and tapping it opens a bottom sheet of options — searchable
 * when the list is long, grouped when the domain has a natural grouping
 * (sites under their customer, record kinds under their subject). Tapping an
 * option chooses it and closes the sheet. This is what replaces every open
 * row of choice chips.
 */
export function ClosedSelect({
  label,
  value,
  onChange,
  options,
  groups,
  placeholder = 'בחירה',
  searchable,
  disabled = false,
  error,
}: {
  label: string;
  value: string | null;
  onChange: (next: string) => void;
  options?: readonly ClosedSelectOption[];
  /** Instead of `options`, when the list groups naturally. */
  groups?: readonly ClosedSelectGroup[];
  placeholder?: string;
  /** Defaults to on when there are 9 options or more. */
  searchable?: boolean;
  disabled?: boolean;
  error?: string | null;
}) {
  const s = useEntityUi();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const allGroups: readonly ClosedSelectGroup[] = useMemo(
    () => groups ?? [{ label: '', options: options ?? [] }],
    [groups, options],
  );
  const total = allGroups.reduce((sum, group) => sum + group.options.length, 0);
  const withSearch = searchable ?? total >= CLOSED_SELECT_SEARCH_FROM;

  const trimmed = query.trim();
  const shownGroups = allGroups
    .map((group) => ({
      label: group.label,
      options:
        trimmed === ''
          ? group.options
          : group.options.filter(
              (option) =>
                option.label.includes(trimmed) ||
                option.search?.includes(trimmed) === true ||
                group.label.includes(trimmed),
            ),
    }))
    .filter((group) => group.options.length > 0);

  const chosen =
    value === null
      ? null
      : (allGroups.flatMap((group) => group.options).find((option) => option.value === value) ??
        null);

  const close = () => {
    setOpen(false);
    setQuery('');
  };

  return (
    <>
      <PickerBox
        label={label}
        shown={chosen === null ? value : chosen.label}
        placeholder={placeholder}
        error={error}
        editable={!disabled}
        onOpen={() => {
          setOpen(true);
        }}
      />
      <Modal visible={open} transparent animationType="slide" onRequestClose={close}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={s.sheet.root}
        >
          <Pressable accessibilityLabel="סגירה" style={s.sheet.backdrop} onPress={close} />
          <View style={s.sheet.card} accessibilityViewIsModal>
            <View style={s.sheet.handle} />
            <Text style={s.sheet.title} accessibilityRole="header">
              {label}
            </Text>
            {withSearch ? <SearchField value={query} onChangeText={setQuery} /> : null}
            <ScrollView style={s.closedSelect.list} keyboardShouldPersistTaps="handled">
              {shownGroups.length === 0 ? (
                <Empty label="אין תוצאות לחיפוש הזה." />
              ) : (
                shownGroups.map((group, groupIndex) => (
                  <View key={group.label === '' ? String(groupIndex) : group.label}>
                    {group.label === '' ? null : (
                      <Text style={s.closedSelect.groupHeader}>{group.label}</Text>
                    )}
                    {group.options.map((option) => {
                      const active = option.value === value;
                      return (
                        <Pressable
                          key={option.value}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: active }}
                          onPress={() => {
                            onChange(option.value);
                            close();
                          }}
                          style={[
                            s.closedSelect.option,
                            active ? s.closedSelect.optionActive : null,
                          ]}
                        >
                          <View>
                            <Text
                              style={[
                                s.closedSelect.optionText,
                                active ? s.closedSelect.optionTextActive : null,
                              ]}
                            >
                              {option.label}
                            </Text>
                            {option.detail === undefined ? null : (
                              <Text style={s.closedSelect.optionDetail}>{option.detail}</Text>
                            )}
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                ))
              )}
            </ScrollView>
            <Button label="סגירה" tone="secondary" onPress={close} />
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}

/**
 * A row that keeps its contents folded until asked (the event journal, the
 * completed items): "יומן אירועים (12)" with a chevron, opening in place to
 * a compact list. The count belongs in the title, so a folded row still says
 * how much it holds.
 */
export function CollapsedRow({
  title,
  children,
  initiallyOpen = false,
}: {
  title: string;
  children: ReactNode;
  initiallyOpen?: boolean;
}) {
  const s = useEntityUi();
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => {
          setOpen((current) => !current);
        }}
        style={({ pressed }) => [
          s.collapsedRow.header,
          open ? s.collapsedRow.headerOpen : null,
          pressed ? s.collapsedRow.pressed : null,
        ]}
      >
        <Text style={s.collapsedRow.title}>{title}</Text>
        {open ? (
          <ChevronUp color={palette.placeholder} size={18} />
        ) : (
          <ChevronDown color={palette.placeholder} size={18} />
        )}
      </Pressable>
      {open ? <View style={s.collapsedRow.body}>{children}</View> : null}
    </View>
  );
}

export interface ListGroupSection<T> {
  key: string;
  title: string;
  items: readonly T[];
}

export interface ListGroup<T> {
  key: string;
  /** "העסק", or "העסק · הסניף" for a business with one site (principle 9). */
  title: string;
  /** Site sections, for a business with several sites. */
  sections?: readonly ListGroupSection<T>[];
  /** The rows themselves, for a single-site business. */
  items?: readonly T[];
}

/**
 * The nested list of principle 9 — business, then site, then the rows —
 * with a single-site business flattened to one heading. The shaping is done
 * by `groupRowsBySite` (client-core), so the web and the app group the same
 * way.
 */
export function GroupedList<T>({
  groups,
  renderItem,
  empty,
}: {
  groups: readonly ListGroup<T>[];
  renderItem: (item: T) => ReactNode;
  empty: string;
}) {
  const s = useEntityUi();
  if (groups.length === 0) return <Empty label={empty} />;
  return (
    <View>
      {groups.map((group) => (
        <View key={group.key}>
          <Text style={s.groupedList.business} accessibilityRole="header">
            {group.title}
          </Text>
          {group.items === undefined ? null : group.items.map((item) => renderItem(item))}
          {group.sections === undefined
            ? null
            : group.sections.map((section) => (
                <View key={section.key}>
                  <Text style={s.groupedList.site} accessibilityRole="header">
                    {section.title}
                  </Text>
                  {section.items.map((item) => renderItem(item))}
                </View>
              ))}
        </View>
      ))}
    </View>
  );
}
