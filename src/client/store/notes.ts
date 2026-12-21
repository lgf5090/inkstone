/** Coordinates the note cache, offline write-ahead log, optimistic updates, and server synchronization. */
import { create } from 'zustand';
import { CLIENT_ID } from '../lib/api';
import { localDb, type BroadcastPayload } from '../lib/db';
import { getInboxFolderId } from '../lib/folder-prefs';
import { useUi } from './ui';
import type { NotesState } from './notes-types';
import { bumpTagStateGeneration, currentFolderId, dirty, scheduleShellSave, validatedRevisions, workspacePaneForNote } from './notes-runtime-state';
import { advanceDependentOutboxWrites, advanceDirtyRevision, adoptNote } from './notes-mutation-runtime';
import { showOfflineRecoveryToast } from './notes-outbox-runtime';
import { pendingNoteCount, type OutboxResult } from './notes-outbox';
import { createNotesSyncSlice } from './notes-sync-slice';
import { createNotesOutboxSlice } from './notes-outbox-slice';
import { createNotesMutationSlice } from './notes-mutation-slice';
import { createNotesFolderSlice } from './notes-folder-slice';

export { flushLocalDbWrites } from './notes-cache';
export { adjustTagCountsForNoteEdit, buildFolderTree, dayWindow, inDayWindow } from './notes-view-utils';
export type { DayWindow, FolderNode } from './notes-view-utils';
export { useTodoNoteCount, useNavigationCounts, pickInitialNoteId, useFolderTree, useActiveNote, noteById, useVisibleNotes, findNoteByTitle } from './notes-selectors';
export type { NoteGroup, NavigationCounts } from './notes-selectors';
export type { SaveStatus } from './notes-types';
export { subscribeNoteCreated } from './notes-runtime-state';
export type { NoteCreatedListener } from './notes-runtime-state';

export const useNotes = create<NotesState>((set, get) => ({
    notes: {},
    contents: {},
    noteLoadErrors: {},
    folders: [],
    tags: [],
    cursor: 0,
    hydrated: false,
    loading: false,
    loadError: null,
    saveStatus: 'idle',
    lastSavedAt: 0,
    pendingCount: 0,
    failedOutbox: [],
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
    ...createNotesSyncSlice(set, get),
    ...createNotesOutboxSlice(set, get),
    ...createNotesMutationSlice(set, get),
    ...createNotesFolderSlice(set, get),
}));
type TagCacheState = Pick<NotesState, 'notes' | 'tags'>;

export function setOptimisticTagCache(update: (state: NotesState) => Partial<TagCacheState>) {
    bumpTagStateGeneration();
    useNotes.setState((state) => update(state));
}

function refreshPendingCount(): void {
    void localDb.getOutbox()
        .then((outbox) => useNotes.setState({ pendingCount: pendingNoteCount(outbox, dirty), failedOutbox: outbox.filter((item) => item.failed) }))
        .catch(() => { });
}
export function acknowledgeOutboxBaseAdvanced(
    result: Extract<BroadcastPayload, { type: 'outbox-base-advanced' }>,
): Promise<void> {
    return advanceDependentOutboxWrites(
        result.noteId,
        result.writeId,
        result.expectedRev,
        result.nextRev,
        () => useNotes.getState(),
        false,
    );
}
export function acknowledgeOutboxResult(result: OutboxResult): void {
    if (result.targetClientId !== CLIENT_ID)
        return;
    const pending = dirty.get(result.noteId);
    if (!pending)
        return;
    const state = useNotes.getState();
    if (result.outcome === 'saved') {
        if (pending.writeId !== result.writeId) {
            if (result.rev !== undefined && result.rev > pending.rev) {
                advanceDirtyRevision(result.noteId, pending.rev, result.rev, () => useNotes.getState());
                void useNotes.getState().flush({ immediate: true }).catch(() => { });
            }
            return;
        }
        dirty.delete(result.noteId);
        if (result.savedNote?.id === result.noteId) {
            adoptNote(result.savedNote, useNotes.setState, () => useNotes.getState());
            useNotes.setState({ lastSavedAt: Date.now() });
            refreshPendingCount();
            return;
        }
        useNotes.setState((current) => {
            const note = current.notes[result.noteId];
            const nextRev = note && result.rev !== undefined && result.rev > note.rev
                ? result.rev
                : note?.rev;
            const nextTitle = note && typeof result.savedTitle === 'string'
                ? result.savedTitle
                : note?.title;
            const notes = note && (nextRev !== note.rev || nextTitle !== note.title)
                ? {
                    ...current.notes,
                    [result.noteId]: {
                        ...note,
                        title: nextTitle!,
                        rev: nextRev!,
                        updatedAt: result.updatedAt ?? note.updatedAt,
                    },
                }
                : current.notes;
            return {
                notes,
                saveStatus: dirty.size ? current.saveStatus : 'synced',
                lastSavedAt: Date.now(),
            };
        });
        const content = state.contents[result.noteId];
        if (content !== undefined && result.rev !== undefined) {
            void localDb.setContent(result.noteId, {
                content,
                rev: result.rev,
                updatedAt: result.updatedAt ?? Date.now(),
            });
        }
        scheduleShellSave(() => useNotes.getState());
        refreshPendingCount();
        return;
    }
    if (pending.writeId !== result.writeId)
        return;
    dirty.delete(result.noteId);
    validatedRevisions.delete(result.noteId);
    const openPane = workspacePaneForNote(result.noteId);
    const wasActive = useUi.getState().activeNoteId === result.noteId;
    useNotes.setState((current) => {
        const contents = { ...current.contents };
        delete contents[result.noteId];
        return {
            contents,
            saveStatus: dirty.size ? current.saveStatus : 'synced',
        };
    });
    void localDb.dropContent(result.noteId);
    refreshPendingCount();
    void useNotes.getState().pull().then(() => {
        if (openPane && useNotes.getState().notes[result.noteId])
            return useNotes.getState().openNote(result.noteId, { pane: openPane, activate: wasActive });
    });
    if (result.copyId)
        showOfflineRecoveryToast(result.copyId, result.recoveryReason !== 'deleted', () => useNotes.getState());
}

export function createContextualNote(input?: {
    title?: string;
    content?: string;
    open?: boolean;
    tags?: string[];
    /** Caret offset for an explicitly supplied `content`, so a template can point it. */
    cursor?: number | null;
    /** Where the caller wants the note, when it knows better than the open view. */
    folderId?: string;
}): Promise<string | null> {
    const ui = useUi.getState();
    const inboxFolderId = getInboxFolderId();
    const inbox = inboxFolderId && (useNotes.getState().folders ?? []).some((folder) => folder.id === inboxFolderId)
        ? inboxFolderId
        : null;
    const folderId = input?.folderId ?? currentFolderId() ?? inbox;
    if (ui.view === 'trash' || ui.view === 'archived') {
        ui.openView('all');
        return useNotes.getState().createNote({
            ...input,
            ...(folderId ? { folderId } : {}),
        });
    }
    // The tags a note was created under go to the store as a list rather than as
    // body text: the new-note template decides where they land, and its front
    // matter is where a tag page expects them.
    return useNotes.getState().createNote({
        ...input,
        ...(folderId ? { folderId } : {}),
        ...(ui.view === 'tag' && ui.tags.length && input?.content === undefined ? { tags: [...ui.tags] } : {}),
        ...(ui.view === 'starred' ? { isStarred: true } : {}),
        ...(ui.view === 'pinned' ? { isPinned: true } : {}),
    });
}