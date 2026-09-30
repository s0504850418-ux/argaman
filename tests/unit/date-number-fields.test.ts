import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * A date is picked and a number gets the digits keyboard, on every screen
 * (owner instruction, round 2a item 5, 2026-09-29: "a rule for the whole
 * system").
 *
 * On the phone a date is `DateField` (the native calendar), an hour is
 * `TimeField`, an amount or a count is `NumberField` (`decimal-pad` /
 * `number-pad`) — all from @argaman/mobile-core. On the web a date is
 * `DateField` (`type="date"`), an hour `TimeField` (`type="time"`), an amount
 * or a count `NumberField` (`inputmode`) — all from components/ui.tsx. The
 * free text box (`Field` / `TextInput` on the phone, `TextField` / a bare
 * `<input>` on the web) stays for text.
 *
 * This suite reads every screen and fails on a free text box whose name,
 * label or bound value says it holds a date, an hour, an amount or a count.
 * The owner named `date`, `amount`, `price`, `hours` and `count`; the word
 * lists below extend that to the names this codebase actually uses (from/to,
 * valid_from, period_start, rate, minutes, cost, visits, max_/min_, day,
 * percent, a trailing _limit …) and to the Hebrew labels.
 *
 * There is no allow-list. The boxes that look numeric but are not an amount —
 * the MFA code, a phone number, a search box — do not match the patterns,
 * and the self-test at the bottom keeps it that way.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

const WEB_ROOTS = ['apps/admin-web/src'];
const MOBILE_ROOTS = ['apps/mobile-app/app', 'apps/mobile-app/src', 'packages/mobile-core/src'];
/**
 * Where the phone's field components themselves are built from `TextInput`:
 * `NumberField` (ui.tsx) and, since round 2c, `DateField`/`TimeField` in the
 * app's own picker (date-picker.tsx).
 */
const MOBILE_FIELD_COMPONENTS = [
  'packages/mobile-core/src/ui.tsx',
  'packages/mobile-core/src/date-picker.tsx',
] as const;

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules') continue;
      yield* walk(full);
      continue;
    }
    if (entry.endsWith('.tsx')) yield full;
  }
}

function relative(file: string): string {
  return file.slice(repoRoot.length).replaceAll('\\', '/').replace(/^\//, '');
}

// ---------------------------------------------------------------------------
// Reading JSX: an element from `<Tag` to the end of its opening tag, however
// many lines it takes, with every attribute as written.
// ---------------------------------------------------------------------------

/** The index just past the `}` that closes the `{` at `open`. Skips strings. */
function pastBraces(text: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote !== null) {
      if (char === '\\') index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') quote = char;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return text.length;
}

/** The index of the `>` (or the `>` of `/>`) that ends the opening tag. */
function tagEnd(text: string, from: number): number {
  let index = from;
  while (index < text.length) {
    const char = text[index]!;
    if (char === '{') {
      index = pastBraces(text, index);
    } else if (char === '"' || char === "'") {
      const close = text.indexOf(char, index + 1);
      index = close === -1 ? text.length : close + 1;
    } else if (char === '>') {
      return index;
    } else {
      index += 1;
    }
  }
  return text.length;
}

interface JsxElement {
  tag: string;
  line: number;
  /** Attribute name to its value: a string literal's text, an expression's source, or 'true'. */
  attributes: Map<string, string>;
  source: string;
}

function attributesOf(text: string): Map<string, string> {
  const found = new Map<string, string>();
  let index = 0;
  while (index < text.length) {
    if (text[index] === '{') {
      // A spread: `{...(x ? {} : { maxLength })}`.
      index = pastBraces(text, index);
      continue;
    }
    const key = /^[A-Za-z][\w-]*/.exec(text.slice(index));
    if (key === null) {
      index += 1;
      continue;
    }
    index += key[0].length;
    if (text[index] !== '=') {
      found.set(key[0], 'true');
      continue;
    }
    index += 1;
    const open = text[index];
    if (open === '"' || open === "'") {
      const close = text.indexOf(open, index + 1);
      found.set(key[0], text.slice(index + 1, close));
      index = close + 1;
    } else if (open === '{') {
      const end = pastBraces(text, index);
      found.set(key[0], text.slice(index + 1, end - 1).trim());
      index = end;
    }
  }
  return found;
}

function elementsOf(text: string, tags: readonly string[]): JsxElement[] {
  const opening = new RegExp(`<(${tags.join('|')})(?=[\\s/>])`, 'g');
  return [...text.matchAll(opening)].map((match) => {
    const start = match.index + match[0].length;
    const end = tagEnd(text, start);
    const body = text.slice(start, end).replace(/\/$/, '');
    return {
      tag: match[1]!,
      line: text.slice(0, match.index).split('\n').length,
      attributes: attributesOf(body),
      source: text.slice(match.index, end + 1).replace(/\s+/g, ' '),
    };
  });
}

// ---------------------------------------------------------------------------
// What counts as a date, an hour, an amount or a count.
// ---------------------------------------------------------------------------

/** `valid_from`, `validFrom`, `day_${String(day)}_to` → its words, lower case. */
function wordsOf(text: string): string[] {
  return text
    .replace(/\$\{[^}]*\}/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase());
}

const DATE_WORDS = new Set([
  'date',
  'dates',
  'from',
  'to',
  'until',
  'since',
  'start',
  'end',
  'period',
  'valid',
  'at',
  'time',
  'day',
  'days',
  'month',
  'year',
  'due',
]);

const NUMBER_WORDS = new Set([
  'amount',
  'price',
  'cost',
  'rate',
  'fee',
  'hours',
  'hour',
  'minutes',
  'minute',
  'count',
  'visits',
  'percent',
  'total',
  'sum',
  'quota',
  'quantity',
  'qty',
  'max',
  'min',
]);

/** Only as the last word: `credit_limit` is an amount, `limit_note` ("עד 2 מ"ר") is text. */
const LAST_NUMBER_WORDS = new Set(['limit']);

function soundsLikeDateOrNumber(identifier: string): boolean {
  const words = wordsOf(identifier);
  return (
    words.some((word) => DATE_WORDS.has(word) || NUMBER_WORDS.has(word)) ||
    LAST_NUMBER_WORDS.has(words.at(-1) ?? '')
  );
}

/** The labels, and the formats the old free boxes spelled out for the typist. */
const HEBREW_DATE_OR_NUMBER =
  /תאריך|מועד|חודש|שעות|שעה|שעת|דקות|סכום|מחיר|תעריף|עלות|כמות|ביקורים|אחוז|YYYY|HH:MM/;

/**
 * A label that says it holds a date or a number. "שם …" is the name of a
 * thing and always text — "שם התעריף" names a catalog tier, it is not a rate.
 */
function labelSaysDateOrNumber(label: string): boolean {
  return !/^שם(\s|$)/.test(label.trim()) && HEBREW_DATE_OR_NUMBER.test(label);
}

// ---------------------------------------------------------------------------
// The rules.
// ---------------------------------------------------------------------------

interface Offence {
  file: string;
  line: number;
  why: string;
  source: string;
}

/** Input types that are not a free text box, so never an offence. */
const NOT_FREE_TEXT = new Set([
  'date',
  'time',
  'datetime-local',
  'hidden',
  'checkbox',
  'radio',
  'file',
]);

function staticText(value: string | undefined): string {
  if (value === undefined) return '';
  // A template literal name: `day_${String(day)}_to` reads as "day _to".
  return value.startsWith('`') ? value.slice(1, -1) : value;
}

function webOffences(text: string, file = '<inline>'): Offence[] {
  const offences: Offence[] = [];
  for (const element of elementsOf(text, WEB_TAGS)) {
    const name = staticText(element.attributes.get('name'));
    const label = element.attributes.get('label') ?? '';
    const type = element.attributes.get('type');
    const report = (why: string) => {
      offences.push({ file, line: element.line, why, source: element.source.slice(0, 160) });
    };

    if (element.tag === 'TextField') {
      if (type === 'date') report('TextField type="date": use DateField');
      else if (type === 'number') report('TextField type="number": use NumberField');
      else if (soundsLikeDateOrNumber(name) || labelSaysDateOrNumber(label)) {
        report(
          `TextField "${name}" holds a date or a number: use DateField, TimeField or NumberField`,
        );
      }
      continue;
    }

    // A bare <input>: a date or an hour is a date/time input; a number carries inputMode.
    if (type !== undefined && NOT_FREE_TEXT.has(type)) continue;
    if (element.attributes.has('inputMode')) continue;
    if (soundsLikeDateOrNumber(name) || type === 'number') {
      report(
        `<input name="${name}"> holds a date or a number: give it a date/time type or inputMode`,
      );
    }
  }
  return offences;
}

function mobileOffences(text: string, file = '<inline>'): Offence[] {
  const offences: Offence[] = [];
  for (const element of elementsOf(text, MOBILE_TAGS)) {
    const label = element.attributes.get('label') ?? '';
    const value = element.attributes.get('value') ?? '';
    const report = (why: string) => {
      offences.push({ file, line: element.line, why, source: element.source.slice(0, 160) });
    };

    if (element.tag === 'Field') {
      const keyboard = element.attributes.get('keyboardType') ?? '';
      if (/number-pad|decimal-pad/.test(keyboard)) {
        report('Field with a digits keyboard: use NumberField');
      } else if (labelSaysDateOrNumber(label) || soundsLikeDateOrNumber(value)) {
        report(
          `Field "${label}" holds a date or a number: use DateField, TimeField or NumberField`,
        );
      }
      continue;
    }

    // A raw TextInput outside the field components.
    const described = [
      element.attributes.get('testID') ?? '',
      element.attributes.get('accessibilityLabel') ?? '',
      element.attributes.get('placeholder') ?? '',
    ];
    if (
      soundsLikeDateOrNumber(value) ||
      described.some((text) => soundsLikeDateOrNumber(text) || labelSaysDateOrNumber(text))
    ) {
      report('TextInput holds a date or a number: use DateField, TimeField or NumberField');
    }
  }
  return offences;
}

const WEB_TAGS = ['TextField', 'input'] as const;
const MOBILE_TAGS = ['Field', 'TextInput'] as const;

function scan(
  roots: readonly string[],
  tags: readonly string[],
  rule: (text: string, file: string) => Offence[],
  skip: readonly string[] = [],
): { offences: Offence[]; files: number; elements: number } {
  const offences: Offence[] = [];
  let files = 0;
  let elements = 0;
  for (const root of roots) {
    for (const file of walk(join(repoRoot, root))) {
      const name = relative(file);
      if (skip.includes(name)) continue;
      const text = readFileSync(file, 'utf8');
      files += 1;
      elements += elementsOf(text, tags).length;
      offences.push(...rule(text, name));
    }
  }
  return { offences, files, elements };
}

function reportOf(offences: readonly Offence[]): string {
  return offences.map((o) => `${o.file}:${String(o.line)}  ${o.why}\n    ${o.source}`).join('\n');
}

describe('dates are picked and numbers get the digits keyboard (round 2a item 5)', () => {
  it('no web form takes a date, an hour, an amount or a count in a free text box', () => {
    const { offences, files, elements } = scan(WEB_ROOTS, WEB_TAGS, webOffences);
    // The walker really read the forms; an empty scan would pass by accident.
    expect(files).toBeGreaterThan(50);
    expect(elements).toBeGreaterThan(50);
    expect(offences, `\n${reportOf(offences)}\n`).toEqual([]);
  });

  it('no phone screen takes a date, an hour, an amount or a count in a free text box', () => {
    const { offences, files, elements } = scan(
      MOBILE_ROOTS,
      MOBILE_TAGS,
      mobileOffences,
      MOBILE_FIELD_COMPONENTS,
    );
    expect(files).toBeGreaterThan(50);
    expect(elements).toBeGreaterThan(50);
    expect(offences, `\n${reportOf(offences)}\n`).toEqual([]);
  });

  it('the field components are the ones the rule points to', () => {
    const web = readFileSync(join(repoRoot, 'apps/admin-web/src/components/ui.tsx'), 'utf8');
    for (const name of ['DateField', 'TimeField', 'NumberField']) {
      expect(web).toContain(`export function ${name}(`);
    }
    const mobileUi = readFileSync(join(repoRoot, MOBILE_FIELD_COMPONENTS[0]), 'utf8');
    expect(mobileUi).toContain('export function NumberField(');
    expect(mobileUi).toContain("keyboardType={kind === 'decimal' ? 'decimal-pad' : 'number-pad'}");
    // Round 2c: the date and hour come from the app's own sheet, never the
    // system dialog (tests/unit/app-date-picker.test.ts bans the module).
    const picker = readFileSync(join(repoRoot, MOBILE_FIELD_COMPONENTS[1]), 'utf8');
    for (const name of ['DateField', 'TimeField', 'DatePickerSheet', 'TimePickerSheet']) {
      expect(picker).toContain(`export function ${name}(`);
    }
    expect(picker).not.toContain('@react-native-community/datetimepicker');
  });

  it('keeps "24:00" choosable for a contract day, which no time picker can show', () => {
    // The API takes 24:00 as a closing hour (shared-validation/contract-terms.ts);
    // a clock stops at 23:59, so each form offers the end of the day on its own.
    const webFields = readFileSync(
      join(repoRoot, 'apps/admin-web/src/components/contract-terms-section.tsx'),
      'utf8',
    );
    expect(webFields).toContain('name={`day_${String(day)}_to_end`}');
    const webParser = readFileSync(
      join(repoRoot, 'apps/admin-web/src/lib/contract-terms-form.ts'),
      'utf8',
    );
    expect(webParser).toMatch(/_to_end`\) === '1'\s*\?\s*'24:00'/);
    const phone = readFileSync(
      join(repoRoot, 'apps/mobile-app/src/components/catalog-work.tsx'),
      'utf8',
    );
    expect(phone).toMatch(/label="עד סוף היום \(24:00\)"[\s\S]{0,200}close: '24:00'/);
  });
});

describe('the patterns themselves', () => {
  it('catch a free web box for a date, an amount, a count or an hour', () => {
    const bad = [
      '<TextField name="valid_from" label="בתוקף מתאריך" type="date" required />',
      '<TextField name="visits_per_month" label="ביקורים בחודש" type="number" />',
      `<TextField
        name="monthly_price"
        label="מחיר חודשי"
        hint={\`\${a > b ? 'x' : 'y'}\`}
      />`,
      '<TextField name="credit_limit" label="מגבלת אשראי (₪)" />',
      '<TextField name={`day_${String(day)}_to`} label="עד שעה" />',
      '<TextField name="note" label="סכום לתשלום" />',
      '<input name="amount" defaultValue={formatAmount(row.amount)} className={INPUT} />',
      '<input name="estimated_extra_minutes" type="number" />',
    ];
    for (const example of bad) {
      expect(webOffences(example), example).toHaveLength(1);
    }
  });

  it('pass the right web components, text, and the boxes that only look numeric', () => {
    const good = [
      '<DateField name="valid_from" label="בתוקף מתאריך" required />',
      '<NumberField name="amount" label="סכום" kind="decimal" required />',
      '<TimeField name={`day_${String(day)}_from`} label="משעה" />',
      '<input name="amount" inputMode="decimal" defaultValue="400" />',
      '<input type="hidden" name="month" value={month} />',
      '<input type="checkbox" name="day_0_to_end" value="1" />',
      '<input type="date" name="from" />',
      '<input name="code" type="text" inputMode="numeric" autoComplete="one-time-code" />',
      '<input name="q" type="search" placeholder="חיפוש" />',
      '<TextField name="limit_note" label="מגבלה" hint=\'למשל "עד 2 מ"ר". לא חובה.\' />',
      '<TextField name="change_reason" label="סיבת השינוי" />',
      '<TextField name="name" label="שם התעריף" required defaultValue={tier.name} />',
      '<TextField name="phone" label="טלפון" />',
    ];
    for (const example of good) {
      expect(webOffences(example), example).toEqual([]);
    }
  });

  it('catch a free phone box for a date, an amount, a count or an hour', () => {
    const bad = [
      '<Field label="תאריך (YYYY-MM-DD)" value={date} onChangeText={setDate} />',
      '<Field label="שעת היציאה (HH:MM)" value={time} onChangeText={setTime} />',
      `<Field
        label="הערה"
        value={validFrom}
        onChangeText={(next) => setValidFrom(next)}
      />`,
      '<Field label="משהו" value={x} onChangeText={setX} keyboardType="decimal-pad" />',
      '<Field label="תעריף קריאת חירום" value={rate} onChangeText={setRate} />',
      '<TextInput value={minutes} onChangeText={setMinutes} />',
      '<TextInput testID="visit-date" value={text} onChangeText={setText} />',
    ];
    for (const example of bad) {
      expect(mobileOffences(example), example).toHaveLength(1);
    }
  });

  it('pass the right phone components, text, and the boxes that only look numeric', () => {
    const good = [
      '<DateField label="תאריך" value={date} onChange={setDate} />',
      '<TimeField label="שעת היציאה" value={time} onChange={setTime} />',
      '<NumberField label="סכום" kind="decimal" value={amount} onChangeText={setAmount} />',
      '<Field label="הערה" value={note} onChangeText={setNote} multiline />',
      '<Field label="טלפון" value={phone} onChangeText={setPhone} />',
      '<Field label="שם התוספת" value={name} onChangeText={setName} />',
      '<Field label="חיפוש" value={draft} onChangeText={setDraft} onSubmitEditing={submit} />',
      `<TextInput
        testID="mfa-code"
        value={value}
        keyboardType={mode === 'code' ? 'number-pad' : 'default'}
        textContentType="oneTimeCode"
      />`,
      '<FieldGrid>',
    ];
    for (const example of good) {
      expect(mobileOffences(example), example).toEqual([]);
    }
  });
});
