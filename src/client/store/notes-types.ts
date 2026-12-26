/** Public state shape for the notes store. */
import type { StoreApi } from 'zustand';
import type { ExtractNoteBody, Folder, MergeNotesBody, Note, NoteSummary, SyncResponse, Tag } from '@shared/types';
import type { OutboxItem } from '../lib/db';
import type { WorkspacePane } from './ui';
export type SaveStatus = 'idle' | 'dirty' | 'saving' | 'synced' | 'offline';
/**
 * Outcome of rewriting a note the reader is not looking at. Every failure mode is named so callers
 * can tell an offline device from a note that vanished or a concurrent edit instead of guessing.
 */
export type RemoteEditResult =
    | { status: 'written' }
    | { status: 'conflict'; server?: NoteSummary }
    | { status: 'offline' }
    | { status: 'missing' }
    | { status: 'error'; message: string };
export interface NotesState {
    notes: Record<string, NoteSummary>;
    contents: Record<string, string>;
    noteLoadErrors: Record<string, string>;
    folders: Folder[];
    tags: Tag[];
    cursor: number;
    hydrated: boolean;
    loading: boolean;
    loadError: string | null;
    saveStatus: SaveStatus;
    lastSavedAt: number;
    pendingCount: number;
    failedOutbox: OutboxItem[];
    online: boolean;
    bootstrap: () => Promise<void>;
    pull: (options?: {
        force?: boolean;
    }) => Promise<void>;
    openNote: (id: string, options?: {
        pane?: WorkspacePane;
        activate?: boolean;
        revealOnMobile?: boolean;
    }) => Promise<void>;
    editTitle: (id: string, title: string) => void;
    editContent: (id: string, content: string) => void;
    /** Send a client-sealed title/body to the server; the note becomes unreadable until unlocked. */
    sealNoteRecord: (id: string, sealed: { title: string; content: string }, rev?: number) => Promise<Note>;
    /** Replace an existing envelope without ever staging plaintext in the note cache or outbox. */
    saveNoteEnvelope: (id: string, sealed: { title: string; content: string }, rev: number) => Promise<Note>;
    /** Send a decrypted title/body back, turning the note into an ordinary plaintext note. */
    openNoteRecord: (id: string, opened: { title: string; content: string }, rev?: number) => Promise<Note>;
    /** Compute a closed note's next body from its current server copy; null refuses the write. */
    editRemoteContent: (id: string, transform: (content: string) => string | null) => Promise<RemoteEditResult>;
    flush: (options?: {
        immediate?: boolean;
    }) => Promise<void>;
    createNote: (input?: {
        id?: string;
        title?: string;
        content?: string;
        folderId?: string | null;
        isStarred?: boolean;
        isPinned?: boolean;
        open?: boolean;
        tags?: string[];
        /** Caret offset for an explicitly supplied `content`; ignored when the template builds it. */
        cursor?: number | null;
        /**
         * Whether a template run is what made this note.
         *
         * The file-creation trigger must not fire on it, and this is the only place that can say so: the
         * trigger listens for created notes, and a template that files a note through the ordinary path would
         * otherwise trigger on its own output — the recursion upstream guards with a pending-template set.
         */
        fromTemplateRun?: boolean;
    }) => Promise<string | null>;
    createExcalidrawNote: (folderId?: string | null) => Promise<string | null>;
    createMindmapNote: (folderId?: string | null) => Promise<string | null>;
    createInkNote: (folderId?: string | null) => Promise<string | null>;
    patchNote: (id: string, patch: Partial<Pick<NoteSummary, 'isPinned' | 'isStarred' | 'isArchived'>> & {
        folderId?: string | null;
    }) => Promise<void>;
    deleteNote: (id: string) => Promise<void>;
    restoreNote: (id: string) => Promise<void>;
    restoreVersion: (id: string, versionId: string, content: string, title?: string) => Promise<boolean>;
    linkMention: (targetId: string, sourceId: string) => Promise<'linked' | 'none' | 'error'>;
    purgeNote: (id: string) => Promise<void>;
    emptyTrash: () => Promise<number | null>;
    duplicateNote: (id: string) => Promise<void>;
    mergeNotes: (targetId: string, sourceIds: string[], options?: Pick<MergeNotesBody, 'mode' | 'keepSources'>) => Promise<number>;
    extractNoteSection: (sourceId: string, input: Omit<ExtractNoteBody, 'sourceId'>) => Promise<{ targetId: string; createdTarget: boolean } | null>;
    createFolder: (input?: {
        name?: string;
        parentId?: string | null;
        icon?: string | null;
        color?: string | null;
    }) => string | null;
    patchFolder: (id: string, patch: {
        name?: string;
        parentId?: string | null;
        beforeId?: string | null;
        icon?: string | null;
        color?: string | null;
    }) => boolean;
    deleteFolder: (id: string) => boolean;
    refreshFolders: () => Promise<void>;
    refreshTags: () => Promise<void>;
    replayPending: () => Promise<void>;
    retryOutboxItem: (id: string, writeId: string) => Promise<void>;
    saveOutboxItemAsCopy: (id: string, writeId: string, entityId: string) => Promise<string | null>;
    discardOutboxItem: (id: string, writeId: string, entityId: string) => Promise<void>;
    setOnline: (online: boolean) => void;
    applySync: (payload: SyncResponse) => void;
}
export type SetNotesState = StoreApi<NotesState>['setState'];
