import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { listChecklistTemplates, listVisitChecklists } from '@argaman/api-client';
import type { ChecklistInstance, ChecklistTemplate } from '@argaman/api-client';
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

/**
 * The checklists on one visit, filled in one item at a time.
 *
 * Every change is queued on its own as a partial write — only the item that
 * was touched — so a technician who marks six items and then loses the signal
 * has six items saved rather than none. What is shown is the server's record
 * with the unsent queue laid over it (`mergeChecklistRows`), the same way the
 * visit's status buttons are queued and shown.
 *
 * Nothing here gates the visit: a checklist is a record of the work, not a
 * condition of closing it.
 */
export function VisitChecklists({ visitId }: { visitId: string }) {
  const { api } = useSession();
  const { engine, changes, syncNow, refresh, store, online } = useOffline();

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionReference, setActionReference] = useState<string | null>(null);
  // Templates opened on this screen that no write has created yet.
  const [openedLocally, setOpenedLocally] = useState<string[]>([]);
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
        await engine.queueChange({
          entity: 'checklist',
          entityId: checklistEntityId(visitId, template.id),
          operation: {
            kind: 'checklist_results',
            templateId: template.id,
            results,
            completed,
            baseResults,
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
    [engine, visitId, refresh, syncNow, reload, savedFlash],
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
    instanceTemplateIds: [...instances.map((instance) => instance.template_id), ...openedLocally],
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
          <Text style={styles.hint}>פתיחת רשימה בביקור זה:</Text>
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
  onChange,
  onComplete,
}: {
  template: ChecklistTemplate;
  instance: ChecklistInstance | undefined;
  queued: readonly Readonly<Record<string, ChecklistEntry>>[];
  disabled: boolean;
  /** `<templateId>:<itemKey>` of the item whose save just landed, while the acknowledgement shows. */
  savedItemKey: string | null;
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

      {rows.map((row) => (
        <ChecklistRow
          key={row.key}
          row={row}
          disabled={disabled}
          savedNow={savedItemKey === `${template.id}:${row.key}`}
          onResult={(result) => onChange({ [row.key]: { result, note: row.note } }, baseOf(row))}
          onNote={(note) => {
            if (row.result === null) return;
            onChange(
              { [row.key]: { result: row.result, note: note === '' ? null : note } },
              baseOf(row),
            );
          }}
        />
      ))}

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
  disabled,
  savedNow,
  onResult,
  onNote,
}: {
  row: ChecklistRowView;
  disabled: boolean;
  /** True while this item's own save is being acknowledged ("נשמר ✓"). */
  savedNow: boolean;
  onResult: (result: ChecklistItemResult) => void;
  onNote: (note: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const noteShown = draft ?? row.note ?? '';
  const noteDirty = draft !== null && draft !== (row.note ?? '');

  const saveNote = () => {
    if (!noteDirty || draft === null) return;
    onNote(draft.trim());
    setDraft(null);
  };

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
            active={row.result === result}
            disabled={disabled}
            onPress={() => {
              if (row.result !== result) onResult(result);
            }}
          />
        ))}
      </View>
      {row.result === null ? null : (
        <>
          <Field
            label="הערה (לא חובה)"
            value={noteShown}
            onChangeText={setDraft}
            editable={!disabled}
            maxLength={500}
            onSubmitEditing={saveNote}
          />
          {noteDirty ? <Button label="שמירת ההערה" tone="secondary" onPress={saveNote} /> : null}
        </>
      )}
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
});
