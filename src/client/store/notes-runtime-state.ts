/** Coordinates the note cache, offline write-ahead log, optimistic updates, and server synchronization. */
import type { Folder, Note, NoteSummary } from '@shared/types';
import { ApiError } from '../lib/api';
import { localDb } from '../lib/db';
import { flushLocalDbWrites } from './notes-cache';
import { isVirtualFolderId } from '../lib/calendar-tree';
import { useUi, type WorkspacePane } from './ui';
import { type OptimisticNotePatch } from './notes-helpers';
import { t } from "../lib/i18n";
import { type DirtyNoteWrite } from './notes-outbox';
import type { NotesState, SetNotesState } from './notes-types';

export const SUMMARY_DERIVE_DELAY_MS = 70;
export const SUMMARY_DERIVE_LARGE_DELAY_MS = 200;
export const SUMMARY_DERIVE_LARGE_CHARS = 64_000;
export const notesRuntime = {
    saveTimer: undefined as number | undefined,
    bootstrapPromise: null as Promise<void> | null,
    pullPromise: null as Promise<void> | null,
    forcePullQueued: false,
    outboxReplayPromise: null as Promise<void> | null,
};
export const NOTE_SWITCH_FEEDBACK_DELAY_MS = 180;
export interface PendingSummaryDerivation {
    content: string;
    updatedAt: number;
    timer: number;
    set: SetNotesState;
    get: () => NotesState;
}
export const pendingSummaryDerivations = new Map<string, PendingSummaryDerivation>();
export let folderStateGeneration = 0;
export let tagStateGeneration = 0;
export let folderRefreshSequence = 0;
export let tagRefreshSequence = 0;
export const openSequences: Record<WorkspacePane, number> = { primary: 0, secondary: 0 };
export const latestRequestedNoteIds: Record<WorkspacePane, string | null> = { primary: null, secondary: null };

export const noteWriteTails = new Map<string, Promise<void>>();
export interface PendingNoteMutation {
    patch: OptimisticNotePatch;
    before: NoteSummary;
}

export const pendingNoteMutations = new Map<string, PendingNoteMutation[]>();

const CONTENTS_CACHE_MAX = 250;

export function withContentsEntry(contents: Record<string, string>, id: string, text: string): Record<string, string> {
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(contents)) {
        if (key !== id) next[key] = value;
    }
    next[id] = text;
    const keys = Object.keys(next);
    if (keys.length <= CONTENTS_CACHE_MAX) return next;
    const activeId = useUi.getState().activeNoteId;
    const ui = useUi.getState();
    // Both split panes are on screen, and dirty notes hold unsent bodies: evicting any of
    // them leaves that pane stuck on its loading skeleton.
    const protectedIds = new Set<string>([
        id,
        ...(activeId ? [activeId] : []),
        ...(ui.workspacePrimaryNoteId ? [ui.workspacePrimaryNoteId] : []),
        ...(ui.workspaceSecondaryNoteId ? [ui.workspaceSecondaryNoteId] : []),
        ...dirty.keys(),
    ]);
    for (const noteId of pendingNoteMutations.keys()) protectedIds.add(noteId);
    // The size is tracked by hand: Object.keys(next) inside this loop made eviction O(K²)
    // exactly when the protected set pushes the survivors to the back of the key order.
    let remaining = keys.length;
    for (const key of keys) {
        if (remaining <= CONTENTS_CACHE_MAX) break;
        if (protectedIds.has(key)) continue;
        delete next[key];
        remaining--;
    }
    return next;
}
export const pendingNoteCreates = new Map<string, Promise<Note>>();
/**
 * Notes a create call could not reach the server for.
 *
 * The body stays in the local cache and the queue keeps one create item per note, so a draft
 * made with the network down is not a toast that evaporates: typing on, reloading and flushing
 * all end at the same first write, and the note uploads with its original id.
 */
export const offlineCreates = new Map<string, { folderId: string | null; isStarred: boolean; isPinned: boolean }>();
export const OFFLINE_CREATE_QUEUE = 'create:';
/** Batches asked for per empty-trash request, and the limit on follow-up requests per click. */
export const EMPTY_TRASH_BATCHES_PER_REQUEST = 10;
export const EMPTY_TRASH_MAX_REQUESTS = 100;

export interface PendingFolderMutation {
    entityId: string;
    restoreMissingEntity: boolean;
    before: Folder[];
    apply: (folders: Folder[]) => Folder[];
}
export const pendingFolderMutations: PendingFolderMutation[] = [];
export const folderWriteTails = new Map<string, Promise<void>>();

export const dirty = new Map<string, DirtyNoteWrite>();
export const notifiedLockedConflicts = new Set<string>();

export const inheritedOutboxWrites = new Map<string, string>();

export const noteRequests = new Map<string, Promise<Note>>();

export const validatedRevisions = new Map<string, number>();

export const purgedNoteIds = new Map<string, number | null>();
export const noteRequestEpochs = new Map<string, number>();
export const STALE_NOTE_REQUEST = Symbol('stale-note-request');

/**
 * Who wants to know that a note has just been created.
 *
 * A listener set rather than an import from the store into a feature: the templater's file-creation trigger
 * has to see new notes, and `store/notes.ts` must not learn what a template is. The row is handed over
 * because a listener needs the id, folder and revision the store actually settled on, and `fromTemplateRun`
 * travels because only the caller knows whether a template made this note — nothing in the row says so, and
 * guessing from its content is how a trigger either misses or recurses.
 */
export type NoteCreatedListener = (note: Note, fromTemplateRun: boolean) => void;
export const noteCreatedListeners = new Set<NoteCreatedListener>();

export function subscribeNoteCreated(listener: NoteCreatedListener): () => void {
    noteCreatedListeners.add(listener);
    return () => noteCreatedListeners.delete(listener);
}

export function notifyNoteCreated(note: Note, fromTemplateRun: boolean): void {
    // Copied first: a listener that unsubscribes while being called must not shift the set being walked.
    for (const listener of [...noteCreatedListeners]) {
        try {
            listener(note, fromTemplateRun);
        }
        catch (error) {
            // A listener is a feature watching an event, not a step of the create. Its failure must not
            // unmake the note the reader just got, so it is logged and the rest still hear about it.
            console.error('[inkstone] a note-created listener failed', error);
        }
    }
}

export function scheduleShellSave(get: () => NotesState): void {
    localDb.scheduleShellSave(() => {
        const state = get();
        return {
            notes: state.notes,
            folders: state.folders,
            tags: state.tags,
            cursor: state.cursor,
        };
    });
}

export function toastError(err: unknown, fallback: string): void {
    useUi.getState().toast({
        title: fallback,
        description: err instanceof ApiError ? err.message : String(err),
        tone: 'danger',
    });
}
export function requireOnlineMutation(get: () => NotesState): boolean {
    if (get().online) return true;
    useUi.getState().toast({ title: t('settings.offline'), tone: 'warning' });
    return false;
}
export function captureWorkspaceState() {
    const ui = useUi.getState();
    return {
        activeNoteId: ui.activeNoteId,
        workspacePrimaryNoteId: ui.workspacePrimaryNoteId,
        workspaceSecondaryNoteId: ui.workspaceSecondaryNoteId,
        activeWorkspacePane: ui.activeWorkspacePane,
        selectedIds: ui.selectedIds,
        recentNoteIds: ui.recentNoteIds,
        mobilePane: ui.mobilePane,
    };
}

export function workspaceContainsNote(id: string): boolean {
    const ui = useUi.getState();
    return ui.activeNoteId === id ||
        ui.workspacePrimaryNoteId === id ||
        ui.workspaceSecondaryNoteId === id;
}

export function workspacePaneForNote(id: string): WorkspacePane | null {
    const ui = useUi.getState();
    if (ui.workspaceSecondaryNoteId) {
        if (ui.workspacePrimaryNoteId === id && ui.workspaceSecondaryNoteId === id)
            return ui.activeWorkspacePane;
        if (ui.workspacePrimaryNoteId === id)
            return 'primary';
        if (ui.workspaceSecondaryNoteId === id)
            return 'secondary';
    }
    return ui.activeNoteId === id ? 'primary' : null;
}

export function restoreWorkspaceState(snapshot: ReturnType<typeof captureWorkspaceState>): void {
    useUi.setState(snapshot);
}

export function nextFolderRefreshSequence(): number {
    folderRefreshSequence++;
    return folderRefreshSequence;
}

export function currentFolderRefreshSequence(): number {
    return folderRefreshSequence;
}

export function currentFolderStateGeneration(): number {
    return folderStateGeneration;
}

export function bumpFolderStateGeneration(): void {
    folderStateGeneration++;
}

export function nextTagRefreshSequence(): number {
    tagRefreshSequence++;
    return tagRefreshSequence;
}

export function currentTagRefreshSequence(): number {
    return tagRefreshSequence;
}

export function currentTagStateGeneration(): number {
    return tagStateGeneration;
}

export function bumpTagStateGeneration(): void {
    tagStateGeneration++;
}

export function reconcileFolderUi(folders: Folder[]): void {
    const validIds = new Set(folders.map((folder) => folder.id));
    const isRealOrVirtual = (id: string) => validIds.has(id) || isVirtualFolderId(id);
    const ui = useUi.getState();
    const expandedFolders = ui.expandedFolders.filter(isRealOrVirtual);
    if (expandedFolders.length !== ui.expandedFolders.length)
        useUi.setState({ expandedFolders });
    if (ui.view === 'folder' && (!ui.folderId || !isVirtualFolderId(ui.folderId) && !validIds.has(ui.folderId)))
        ui.openView('all');
}
export function currentFolderId(): string | null {
    const ui = useUi.getState();
    return ui.view === 'folder' && !isVirtualFolderId(ui.folderId) ? ui.folderId : null;
}
const BLUR_FLUSH_THROTTLE_MS = 1_000;
function flushQueuedWritesOnExit(): void {
    // `beforeunload` and `pagehide` are browser-forced APIs, allowed as an exception to the no-native-
    // dialog rule: this listener only persists queued writes. It never calls preventDefault or sets
    // `returnValue`, so the browser shows no leave-page prompt (tests/no-native-dialogs.test.ts).
    void flushLocalDbWrites();
}

if (typeof window !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') void flushLocalDbWrites();
    });
    window.addEventListener('pagehide', flushQueuedWritesOnExit);
    window.addEventListener('beforeunload', flushQueuedWritesOnExit);
    // Alt-Tab storms used to rewrite the whole shell + outbox on every focus change. The
    // debounced timer still covers the tab while it is open, and pagehide stays immediate.
    let lastBlurFlushAt = 0;
    window.addEventListener('blur', () => {
        const now = Date.now();
        if (now - lastBlurFlushAt < BLUR_FLUSH_THROTTLE_MS) return;
        lastBlurFlushAt = now;
        void flushLocalDbWrites();
    });
}
