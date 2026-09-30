import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { createTicket, listChecklistTemplates, listVisitChecklists } from '@argaman/api-client';
import type {
  ChecklistInstance,
  ChecklistResultEntry,
  ChecklistTemplate,
} from '@argaman/api-client';
import {
  Button,
  CHECKLIST_RESULT_LABELS,
  CHECKLIST_UNCHECKED_LABEL,
  Card,
  Chip,
  ErrorPanel,
  Field,
  Loading,
  SavedFlash,
  SectionTitle,
  checklistEntityId,
  displayMessage,
  errorReference,
  formatInstant,
  formatInstantTime,
  mergeChecklistRows,
  newClientChangeId,
  openedTemplateIds,
  useAsync,
  useSavedFlash,
  useSession,
} from '@argaman/mobile-core';
import type { ChecklistEntry, ChecklistRowView } from '@argaman/mobile-core';
import { CHECKLIST_ITEM_RESULTS } from '@argaman/shared-types';
import type { ChecklistItemResult } from '@argaman/shared-types';
import { readThrough, recordKey } from '@argaman/offline-core';
import { useOffline } from '@/lib/offline';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/** One partial write: only the items touched, each with its note settled. */
type ChecklistWrite = Record<string, { result: ChecklistItemResult; note: string | null }>;

/**
 * What each touched item showed on the phone before the write — null for one
 * not yet checked. Kept with the queued entry so a version conflict can be
 * merged item by item where nobody else touched the item
 * (OFFLINE_SYNC_SPEC.md §5, `fieldMergeBase` in `@argaman/offline-core`).
 */
type ChecklistBase = Record<string, { result: ChecklistItemResult; note: string | null } | null>;

function baseOf(row: ChecklistRowView): ChecklistBase {
  return { [row.key]: row.result === null ? null : { result: row.result, note: row.note } };
}

/** Adding a defect to the repairs opens a ticket at the office immediately. */
const ADD_TO_REPAIRS_NEEDS_NETWORK = 'ההוספה לתיקונים דורשת רשת — הקריאה נפתחת במשרד מיד.';

/**
 * The checklists on one visit, filled in one item at a time.
 *
 * Every change is queued on its own as a partial write — only the item that
 * was touched — so a technician who marks six items and then loses the signal
 * has six items saved rather than none. What is shown is the server's record
 * with the unsent queue laid over it (`mergeChecklistRows`), the same way the
 * visit's status buttons are queued and shown.
 *
 * Round 2c part ד.8: a check alone suffices for a תקין section; only "נמצא
 * ליקוי" asks for documentation — a note, or the item added to the repairs
 * with one confirming tap ("להוסיף לתיקונים", the same network-required
 * create the visit's "+ הוספת פריט" uses — never automatic). Under a marked
 * item, when the server stamped it, a small line says who and when.
 *
 * Nothing here gates the visit: a checklist is a record of the work, not a
 * condition of closing it.
 *
 * Round 2d part 2: when a template belongs to a preventive-maintenance row
 * whose cycle reached this visit (`planRows`), completing its checklist also
 * records the row's cycle — the same queued action, carrying `planRowId` and
 * `dueDate`. And the defect documentation is now a clear gate (decision 7):
 * a "נמצא ליקוי" is not saved until it carries a note, or the item was
 * handed to the repairs — where photographs ride the ticket's existing
 * camera flow.
 */
export function VisitChecklists({
  visitId,
  siteId,
  planRows = [],
}: {
  visitId: string;
  siteId?: string;
  /** The due preventive-maintenance rows of this visit, template-backed ones. */
  planRows?: readonly { plan_row_id: string; template_id: string | null; due_date: string }[];
}) {
  const { api } = useSession();
  const { engine, changes, syncNow, refresh, store, online } = useOffline();

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionReference, setActionReference] = useState<string | null>(null);
  // Templates opened on this screen that no write has created yet.
  const [openedLocally, setOpenedLocally] = useState<string[]>([]);
  // Items already handed to the repairs from this screen, by template:item key.
  const [addedToRepairs, setAddedToRepairs] = useState<string[]>([]);
  const [addingKey, setAddingKey] = useState<string | null>(null);
  // "נשמר ✓" (round 2b item 3א) beside the item whose mark reached the server;
  // a queued mark shows " · ממתין לשליחה" on its row instead.
  const { visible: savedVisible, flash: savedFlash } = useSavedFlash();
  const [savedKey, setSavedKey] = useState<string | null>(null);

  /*
   * The templates and this visit's rows, from the server with a signal and
   * from the phone without one (owner instruction, round 2a item 0,
   * 2026-09-29): both are kept by every read and by the sync's prefetch. A
   * visit whose rows were never read with a signal starts from none — the
   * first write creates the row, exactly as on a visit nobody has opened a
   * list on, and a row the office created meanwhile is merged field by field
   * when it syncs (OFFLINE_SYNC_SPEC.md §5).
   */
  const load = useCallback(async () => {
    const now = () => new Date();
    const [templates, instances] = await Promise.all([
      readThrough({
        store,
        key: recordKey.checklistTemplates(),
        online,
        fetch: () => listChecklistTemplates(api),
        now,
      }),
      readThrough({
        store,
        key: recordKey.checklists(visitId),
        online,
        fetch: () => listVisitChecklists(api, visitId),
        fromDays: () => Promise.resolve([] as ChecklistInstance[]),
        now,
      }),
    ]);
    return [templates.data, instances.data] as const;
  }, [api, visitId, store, online]);
  const state = useAsync(load, [load]);
  const reload = state.reload;

  // This visit's unsent checklist writes, oldest first: the order they were
  // made in, which is the order the server will apply them in.
  const queuedForVisit = useMemo(
    () =>
      changes
        .filter((change) => change.entity === 'checklist')
        .filter((change) => change.entityId.startsWith(`${visitId}/`))
        .sort((a, b) => a.sequence - b.sequence),
    [changes, visitId],
  );

  // The plan row a template answers for on this visit (round 2d part 2).
  const planRowByTemplate = useMemo(
    () =>
      new Map(
        planRows
          .filter((row) => row.template_id !== null)
          .map((row) => [row.template_id!, row] as const),
      ),
    [planRows],
  );

  const queue = useCallback(
    async (
      template: ChecklistTemplate,
      instance: ChecklistInstance | undefined,
      results: ChecklistWrite,
      completed: boolean,
      baseResults: ChecklistBase,
    ) => {
      if (engine === null) return;
      setActionError(null);
      setActionReference(null);
      try {
        // Completing the checklist of a due plan row marks the row's cycle
        // too — the same queued action, nothing new (owner condition 10).
        const planRow = completed ? planRowByTemplate.get(template.id) : undefined;
        await engine.queueChange({
          entity: 'checklist',
          entityId: checklistEntityId(visitId, template.id),
          operation: {
            kind: 'checklist_results',
            templateId: template.id,
            results,
            completed,
            baseResults,
            ...(planRow === undefined
              ? {}
              : { planRowId: planRow.plan_row_id, dueDate: planRow.due_date }),
          },
          // Zero when the row does not exist yet: the first write creates it.
          localBaseVersion: instance?.version ?? 0,
          clientChangeId: newClientChangeId(),
        });
        await refresh();

        const report = await syncNow();
        if (report !== null && report.conflicted + report.rejected > 0) {
          setActionError('העדכון לא התקבל. פרטים ב׳עבודה שממתינה לשליחה׳.');
        } else if (report !== null && report.applied + report.alreadyApplied > 0) {
          // The mark is on the server: acknowledge it beside the item's chips.
          const touched = Object.keys(results)[0] ?? null;
          setSavedKey(touched === null ? null : `${template.id}:${touched}`);
          savedFlash();
        }
        reload();
      } catch (thrown: unknown) {
        setActionError(displayMessage(thrown));
        setActionReference(errorReference(thrown));
      }
    },
    [engine, visitId, refresh, syncNow, reload, savedFlash, planRowByTemplate],
  );

  /**
   * "להוסיף לתיקונים" (part ד.8): the defect becomes a repair item on this
   * visit, by the technician's own confirming tap — never automatically.
   * Network-required, like every ticket creation from the field.
   */
  const addToRepairs = useCallback(
    (template: ChecklistTemplate, row: ChecklistRowView) => {
      if (siteId === undefined || addingKey !== null) return;
      const key = `${template.id}:${row.key}`;
      setAddingKey(key);
      setActionError(null);
      createTicket(api, {
        site_id: siteId,
        visit_id: visitId,
        title: `ליקוי בתחזוקה מונעת: ${row.label}`,
        description: row.note ?? `נמצא ליקוי בבדיקה "${row.label}" (${template.name}).`,
        client_change_id: newClientChangeId(),
      })
        .then(() => {
          setAddedToRepairs((current) => [...current, key]);
        })
        .catch((thrown: unknown) => {
          setActionError(displayMessage(thrown));
          setActionReference(errorReference(thrown));
        })
        .finally(() => {
          setAddingKey(null);
        });
    },
    [api, siteId, visitId, addingKey],
  );

  if (state.loading) return <Loading label="טוען בדיקות תחזוקה…" />;
  if (state.error !== null || state.data === null) {
    return (
      <ErrorPanel
        message={state.error ?? 'בדיקות התחזוקה לא נטענו.'}
        reference={state.errorReference}
        onRetry={state.reload}
      />
    );
  }

  const [templates, instances] = state.data;
  const templateById = new Map(templates.map((template) => [template.id, template]));
  const instanceByTemplate = new Map(instances.map((instance) => [instance.template_id, instance]));

  const opened = openedTemplateIds({
    visitId,
    instanceTemplateIds: [
      ...instances.map((instance) => instance.template_id),
      // A due plan row's template needs no opening tap: the plan opened it
      // (decision 5). Its card is on screen the moment the visit is.
      ...[...planRowByTemplate.keys()],
      ...openedLocally,
    ],
    queuedEntityIds: queuedForVisit.map((change) => change.entityId),
  });
  const openedSet = new Set(opened);
  const available = templates.filter(
    (template) => template.is_active && !openedSet.has(template.id),
  );

  return (
    <View style={styles.section}>
      <SectionTitle>בדיקות תחזוקה</SectionTitle>

      {actionError === null ? null : (
        <ErrorPanel message={actionError} reference={actionReference} />
      )}

      {engine === null ? (
        <Text style={styles.hint}>בדיקות התחזוקה זמינות לאחר שהמאגר המקומי נפתח.</Text>
      ) : null}

      {available.length === 0 && opened.length === 0 ? (
        <Text style={styles.hint}>אין בדיקות תחזוקה פעילות.</Text>
      ) : null}

      {available.length === 0 ? null : (
        <View style={styles.picker}>
          {/* Decision 5: the plan decides what a visit asks for, and the
              ability to open an extra check stays — as its own row. */}
          <Text style={styles.hint}>בדיקה נוספת שאינה בתוכנית:</Text>
          <View style={styles.chips}>
            {available.map((template) => (
              <Chip
                key={template.id}
                label={template.name}
                active={false}
                role="button"
                disabled={engine === null}
                onPress={() => setOpenedLocally((current) => [...current, template.id])}
              />
            ))}
          </View>
        </View>
      )}

      {opened.map((templateId) => {
        const template = templateById.get(templateId);
        const instance = instanceByTemplate.get(templateId);
        if (template === undefined) {
          // An instance whose template is not in the list: readable by name,
          // and the items cannot be rendered without their labels.
          return (
            <Card key={templateId}>
              <Text style={styles.templateName}>{instance?.template_name ?? 'בדיקות תחזוקה'}</Text>
              <Text style={styles.hint}>פרטי התבנית אינם זמינים כרגע.</Text>
            </Card>
          );
        }
        return (
          <ChecklistCard
            key={templateId}
            template={template}
            instance={instance}
            queued={queuedForVisit
              .filter((change) => change.entityId === checklistEntityId(visitId, templateId))
              .map((change) =>
                change.operation.kind === 'checklist_results' ? change.operation.results : {},
              )}
            disabled={engine === null}
            savedItemKey={savedVisible ? savedKey : null}
            online={online}
            canAddToRepairs={siteId !== undefined}
            addedKeys={addedToRepairs}
            addingKey={addingKey}
            onAddToRepairs={(row) => {
              addToRepairs(template, row);
            }}
            onChange={(results, base) => void queue(template, instance, results, false, base)}
            onComplete={() => void queue(template, instance, {}, true, {})}
          />
        );
      })}
    </View>
  );
}

function ChecklistCard({
  template,
  instance,
  queued,
  disabled,
  savedItemKey,
  online,
  canAddToRepairs,
  addedKeys,
  addingKey,
  onAddToRepairs,
  onChange,
  onComplete,
}: {
  template: ChecklistTemplate;
  instance: ChecklistInstance | undefined;
  queued: readonly Readonly<Record<string, ChecklistEntry>>[];
  disabled: boolean;
  /** `<templateId>:<itemKey>` of the item whose save just landed, while the acknowledgement shows. */
  savedItemKey: string | null;
  online: boolean;
  canAddToRepairs: boolean;
  addedKeys: readonly string[];
  addingKey: string | null;
  onAddToRepairs: (row: ChecklistRowView) => void;
  onChange: (results: ChecklistWrite, base: ChecklistBase) => void;
  onComplete: () => void;
}) {
  const rows = mergeChecklistRows({
    // This visit's own copy; the template only for one not yet opened.
    items: instance?.items ?? template.items,
    serverResults: instance?.results ?? null,
    queued,
  });
  const everyItemChecked = rows.every((row) => row.result !== null);
  const completedAt = instance?.completed_at ?? null;

  return (
    <Card>
      <Text style={styles.templateName}>{template.name}</Text>
      {completedAt === null ? null : (
        <Text style={styles.hint}>הושלמה ב-{formatInstant(completedAt)}</Text>
      )}

      {rows.map((row) => {
        const rowKey = `${template.id}:${row.key}`;
        return (
          <ChecklistRow
            key={row.key}
            row={row}
            serverEntry={instance?.results[row.key]}
            disabled={disabled}
            savedNow={savedItemKey === rowKey}
            online={online}
            canAddToRepairs={canAddToRepairs}
            added={addedKeys.includes(rowKey)}
            adding={addingKey === rowKey}
            onAddToRepairs={() => {
              onAddToRepairs(row);
            }}
            onResult={(result) => onChange({ [row.key]: { result, note: row.note } }, baseOf(row))}
            onFail={(note) =>
              onChange(
                { [row.key]: { result: 'fail', note: note === '' ? null : note } },
                baseOf(row),
              )
            }
            onNote={(note) => {
              if (row.result === null) return;
              onChange(
                { [row.key]: { result: row.result, note: note === '' ? null : note } },
                baseOf(row),
              );
            }}
          />
        );
      })}

      {completedAt !== null || !everyItemChecked ? null : (
        <Button
          label="סימון הרשימה כהושלמה"
          tone="secondary"
          onPress={onComplete}
          disabled={disabled}
        />
      )}
    </Card>
  );
}

function ChecklistRow({
  row,
  serverEntry,
  disabled,
  savedNow,
  online,
  canAddToRepairs,
  added,
  adding,
  onAddToRepairs,
  onResult,
  onFail,
  onNote,
}: {
  row: ChecklistRowView;
  /** The server's own entry for the item, which may carry who marked it and when. */
  serverEntry: ChecklistResultEntry | undefined;
  disabled: boolean;
  /** True while this item's own save is being acknowledged ("נשמר ✓"). */
  savedNow: boolean;
  online: boolean;
  canAddToRepairs: boolean;
  added: boolean;
  adding: boolean;
  onAddToRepairs: () => void;
  onResult: (result: ChecklistItemResult) => void;
  /** Saves the item as a defect, with its documentation note (may be empty only after "נוסף לתיקונים"). */
  onFail: (note: string) => void;
  onNote: (note: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  /*
   * Decision 7 (round 2d): a defect is a clear gate, not a hint. Choosing
   * "נמצא ליקוי" opens this draft and nothing is saved until it carries a
   * note — or the item was handed to the repairs, where photographs ride the
   * ticket's existing camera flow. Offline the note is the path, because
   * opening a repair item needs the network.
   */
  const [failDraft, setFailDraft] = useState(false);
  const noteShown = draft ?? row.note ?? '';
  const noteDirty = draft !== null && draft !== (row.note ?? '');

  const saveNote = () => {
    if (!noteDirty || draft === null) return;
    onNote(draft.trim());
    setDraft(null);
  };

  const failNote = (draft ?? row.note ?? '').trim();
  const mayKeepFail = failNote !== '' || added;
  const keepFail = () => {
    if (!mayKeepFail) return;
    onFail(failNote);
    setFailDraft(false);
    setDraft(null);
  };

  // Part ד.8: a check alone suffices for תקין; a defect must leave a record —
  // a note, or the item handed to the repairs.
  const isDefect = row.result === 'fail';
  const defectUndocumented = isDefect && (row.note ?? '').trim() === '' && !added;

  // "סומן על ידי דוד · 10:42" — only when the server stamped it; the mark of
  // an older write, or one still queued on this phone, simply has no line.
  const markedBy = row.pending ? null : (serverEntry?.marked_by_name ?? null);
  const markedAt = row.pending ? null : (serverEntry?.marked_at ?? null);
  const markedLine =
    markedBy === null
      ? null
      : markedAt === null
        ? `סומן על ידי ${markedBy}`
        : `סומן על ידי ${markedBy} · ${formatInstantTime(markedAt)}`;

  return (
    <View style={styles.row}>
      <View style={styles.rowHeader}>
        <Text style={styles.itemLabel}>{row.label}</Text>
        <SavedFlash visible={savedNow} />
        <Text style={styles.itemState}>
          {row.result === null ? CHECKLIST_UNCHECKED_LABEL : CHECKLIST_RESULT_LABELS[row.result]}
          {row.pending ? ' · ממתין לשליחה' : ''}
        </Text>
      </View>
      <View style={styles.chips}>
        {CHECKLIST_ITEM_RESULTS.map((result) => (
          <Chip
            key={result}
            label={CHECKLIST_RESULT_LABELS[result]}
            active={failDraft ? result === 'fail' : row.result === result}
            disabled={disabled}
            onPress={() => {
              if (result === 'fail') {
                if (row.result !== 'fail' && !failDraft) setFailDraft(true);
                return;
              }
              setFailDraft(false);
              setDraft(null);
              if (row.result !== result) onResult(result);
            }}
          />
        ))}
      </View>
      {row.result === null && !failDraft ? null : (
        <>
          <Field
            label={
              isDefect || failDraft
                ? 'מה הליקוי? (חובה — הערה או הוספה לתיקונים)'
                : 'הערה (לא חובה)'
            }
            value={noteShown}
            onChangeText={setDraft}
            editable={!disabled}
            maxLength={500}
            onSubmitEditing={failDraft ? keepFail : saveNote}
          />
          {failDraft ? (
            <>
              <Button label="שמירת הליקוי" onPress={keepFail} disabled={disabled || !mayKeepFail} />
              {mayKeepFail ? null : (
                <Text style={styles.defectHint}>
                  ליקוי לא נשמר בלי תיעוד: הערה, או הוספה לתיקונים.
                </Text>
              )}
            </>
          ) : (
            <>
              {noteDirty ? (
                <Button label="שמירת ההערה" tone="secondary" onPress={saveNote} />
              ) : null}
              {defectUndocumented ? (
                <Text style={styles.defectHint}>נדרש תיעוד לליקוי: הערה, או הוספה לתיקונים.</Text>
              ) : null}
            </>
          )}
          {(isDefect || failDraft) && canAddToRepairs ? (
            added ? (
              <Text style={styles.addedLine}>נוסף לתיקונים.</Text>
            ) : online ? (
              <Button
                label={adding ? 'פותח…' : 'להוסיף לתיקונים'}
                tone="secondary"
                onPress={onAddToRepairs}
                disabled={disabled || adding}
              />
            ) : (
              <Text style={styles.hint}>{ADD_TO_REPAIRS_NEEDS_NETWORK}</Text>
            )
          ) : null}
        </>
      )}
      {markedLine === null ? null : <Text style={styles.markedLine}>{markedLine}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 10 },
  picker: { gap: 6 },
  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  templateName: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  row: { gap: 6, paddingTop: 8, borderTopWidth: 1, borderTopColor: palette.line },
  rowHeader: { flexDirection: 'row-reverse', justifyContent: 'space-between', gap: 8 },
  itemLabel: { fontSize: T.body, textAlign: 'right', flexShrink: 1 },
  itemState: { fontSize: T.help, textAlign: 'left', opacity: 0.7 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  defectHint: { fontSize: T.help, textAlign: 'right', color: palette.errText },
  addedLine: { fontSize: T.help, textAlign: 'right', color: palette.successText },
  markedLine: { fontSize: T.help, textAlign: 'right', opacity: 0.6 },
});
