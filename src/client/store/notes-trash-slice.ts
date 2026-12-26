/** Permanent deletion: purging one trashed note and emptying the whole trash in bounded batches. */
import { api } from '../lib/api';
import { localDb } from '../lib/db';
import { t } from '../lib/i18n';
import { useUi } from './ui';
import { hasOwnContent } from './notes-helpers';
import type { NotesState, SetNotesState } from './notes-types';
import { captureWorkspaceState, EMPTY_TRASH_BATCHES_PER_REQUEST, EMPTY_TRASH_MAX_REQUESTS, requireOnlineMutation, restoreWorkspaceState, scheduleShellSave, toastError, workspaceContainsNote } from './notes-runtime-state';
import { discardNoteRuntimeState, markNotesOptimisticallyPurged, restoreOptimisticallyPurgedNotes, runNoteMutation, saveDirtyBeforeDestructiveMutation } from './notes-mutation-runtime';

export function createNotesTrashSlice(set: SetNotesState, get: () => NotesState): Pick<NotesState, 'purgeNote' | 'emptyTrash'> {
    return {
    async purgeNote(id) {
        if (!requireOnlineMutation(get)) return;
        const before = get().notes[id];
        if (!before)
            return;
        const hadContent = hasOwnContent(get().contents, id);
        const beforeContent = get().contents[id];
        const workspaceBefore = captureWorkspaceState();
        const wasOpen = workspaceContainsNote(id);
        markNotesOptimisticallyPurged([id], set, get);
        await runNoteMutation(id, () => {
            restoreOptimisticallyPurgedNotes([{ note: before, content: beforeContent, hadContent }], set, get);
            if (wasOpen)
                restoreWorkspaceState(workspaceBefore);
        }, t("notes.permanent_deletion_failed"), async () => {
            if (!(await saveDirtyBeforeDestructiveMutation(id, set, get))) {
                restoreOptimisticallyPurgedNotes([{ note: before, content: beforeContent, hadContent }], set, get);
                if (wasOpen)
                    restoreWorkspaceState(workspaceBefore);
                useUi.getState().toast({
                    title: t("notes.permanent_deletion_was_canceled_because_the_note_body_is_not_safely_sync"),
                    tone: 'warning',
                });
                return;
            }
            try {
                const result = await api.notes.purge(id);
                discardNoteRuntimeState(id, result.cursor);
                set((s) => {
                    const notes = { ...s.notes };
                    const contents = { ...s.contents };
                    delete notes[id];
                    delete contents[id];
                    return { notes, contents };
                });
                scheduleShellSave(get);
                void localDb.dropContent(id);
            }
            catch (err) {
                restoreOptimisticallyPurgedNotes([{ note: before, content: beforeContent, hadContent }], set, get);
                if (wasOpen)
                    restoreWorkspaceState(workspaceBefore);
                toastError(err, t("notes.permanent_deletion_failed"));
            }
        });
    },
    async emptyTrash() {
        if (!requireOnlineMutation(get)) return null;
        const snapshots = Object.values(get().notes)
            .filter((note) => note.deletedAt !== null)
            .map((note) => ({
            note,
            content: get().contents[note.id],
            hadContent: hasOwnContent(get().contents, note.id),
        }));
        if (!snapshots.length)
            return 0;
        const workspaceBefore = captureWorkspaceState();
        const ids = snapshots.map((snapshot) => snapshot.note.id);
        markNotesOptimisticallyPurged(ids, set, get);
        try {
            await get().flush({ immediate: true });
        } catch {
            restoreOptimisticallyPurgedNotes(snapshots, set, get);
            restoreWorkspaceState(workspaceBefore);
            toastError(new Error(t("notes.permanent_deletion_was_canceled_because_the_note_body_is_not_safely_sync")), t("common.action_failed"));
            return null;
        }
        let remaining: Awaited<ReturnType<typeof localDb.getOutbox>>;
        try {
            remaining = await localDb.getOutbox();
        }
        catch (err) {
            restoreOptimisticallyPurgedNotes(snapshots, set, get);
            restoreWorkspaceState(workspaceBefore);
            toastError(err, t("notes.clearing_failed"));
            return null;
        }
        if (remaining.some((item) => item.entity === 'note' && ids.includes(item.entityId))) {
            restoreOptimisticallyPurgedNotes(snapshots, set, get);
            restoreWorkspaceState(workspaceBefore);
            useUi.getState().toast({
                title: t("notes.permanent_deletion_was_canceled_because_the_note_body_is_not_safely_sync"),
                tone: 'warning',
            });
            return null;
        }
        // The server empties the trash in bounded batches against a cutoff frozen on the first request
        // and reports which ids actually left. Each batch reconciles only those local snapshots;
        // anything still pending stays restorable if a later request fails or the budget runs out.
        const pending = new Map(snapshots.map((snapshot) => [snapshot.note.id, snapshot]));
        let purged = 0;
        try {
            const confirmDeleted = (deletedIds: string[]): number => {
                let confirmed = 0;
                for (const id of deletedIds) {
                    if (!pending.delete(id))
                        continue;
                    confirmed++;
                    discardNoteRuntimeState(id);
                    void localDb.dropContent(id);
                }
                return confirmed;
            };
            let hasMore = true;
            let cutoff: number | undefined;
            let cursor: string | undefined;
            let remaining = pending.size;
            for (let request = 0; hasMore && request < EMPTY_TRASH_MAX_REQUESTS; request++) {
                const result = await api.notes.emptyTrash({
                    maxBatches: EMPTY_TRASH_BATCHES_PER_REQUEST,
                    ...(cutoff === undefined ? {} : { cutoff }),
                    ...(cursor === undefined ? {} : { cursor }),
                });
                cutoff = result.cutoff ?? cutoff;
                cursor = result.cursor ?? undefined;
                purged += result.purged;
                confirmDeleted(result.purgedIds ?? []);
                remaining = result.remaining ?? pending.size;
                hasMore = result.hasMore === true;
            }
            if (!hasMore) {
                // The frozen scope (deleted_at <= cutoff) is fully processed. A local snapshot inside it
                // that was not reported as purged was already gone on the server; one trashed after the
                // cutoff was never in scope and belongs back in the local trash view.
                for (const [id, snapshot] of [...pending]) {
                    if (snapshot.note.deletedAt !== null && cutoff !== undefined && snapshot.note.deletedAt <= cutoff) {
                        pending.delete(id);
                        discardNoteRuntimeState(id);
                        void localDb.dropContent(id);
                    }
                }
            }
            const left = [...pending.values()];
            if (left.length)
                restoreOptimisticallyPurgedNotes(left, set, get);
            if (hasMore) {
                const remainingCount = Math.max(remaining, left.length);
                if (remainingCount > 0) {
                    useUi.getState().toast({
                        title: t("notes.trash_partially_emptied", { value0: purged, value1: remainingCount }),
                        tone: 'warning',
                    });
                }
            }
            if (left.length)
                restoreWorkspaceState(workspaceBefore);
            // Best-effort refresh of the list after the batches landed: the empties above already
            // reconciled local state, so a pull failure must not turn the success into an error.
            void get().pull().catch(() => { });
            return purged;
        }
        catch (err) {
            const left = [...pending.values()];
            if (left.length) {
                restoreOptimisticallyPurgedNotes(left, set, get);
                restoreWorkspaceState(workspaceBefore);
            }
            if (purged > 0)
                toastError(new Error(t("notes.trash_partially_emptied", { value0: purged, value1: left.length })), t("notes.clearing_failed"));
            else
                toastError(err, t("notes.clearing_failed"));
            return null;
        }
    },
    };
}