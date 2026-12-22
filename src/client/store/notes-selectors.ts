/** Selects visible notes, navigation counts and lookups from the notes store. */
import { useMemo } from 'react';
import { matchesView, viewContext } from './notes-selection';
export { pickInitialNoteId, warnDuplicateTitle } from './notes-selection';
import { normalizeLinkKey } from '@shared/markdown-utils';
import type { Folder, NoteSummary } from '@shared/types';
import { noteFolderOwner } from '../lib/folders';
import { isTodoNoteForTags, resolveTodoTag, splitTodoTags } from '../lib/calendar-tree';
import { useSession } from './session';
import { useUi, type WorkspacePane } from './ui';
import { buildFolderTree, dayWindow, inDayWindow, type FolderNode } from './notes-view-utils';
import { compare, compareTrash } from './notes-helpers';
import { useLocale } from '../lib/i18n';
import { isBlogPublished, useBlogNoteStatus } from '../features/blog/status';
import { useNotes } from './notes';

export interface NoteGroup {
    key: string;
    label: string;
    notes: NoteSummary[];
}
export interface NavigationCounts {
    all: number;
    starred: number;
    pinned: number;
    unfiled: number;
    untagged: number;
    archived: number;
    trash: number;
}
interface NavigationProjection {
    counts: NavigationCounts;
    folderCounts: ReadonlyMap<string, number>;
}
let navigationProjectionNotes: Record<string, NoteSummary> | null = null;
let navigationProjectionFolders: Folder[] | null = null;
let navigationProjectionCache: NavigationProjection = {
    counts: { all: 0, starred: 0, pinned: 0, unfiled: 0, untagged: 0, archived: 0, trash: 0 },
    folderCounts: new Map(),
};
function selectNavigationProjection(notes: Record<string, NoteSummary>, folders: Folder[]): NavigationProjection {
    if (notes === navigationProjectionNotes && folders === navigationProjectionFolders)
        return navigationProjectionCache;
    navigationProjectionNotes = notes;
    navigationProjectionFolders = folders;
    const folderIds = new Set(folders.map((folder) => folder.id));
    const counts: NavigationCounts = { all: 0, starred: 0, pinned: 0, unfiled: 0, untagged: 0, archived: 0, trash: 0 };
    const folderCounts = new Map<string, number>();
    for (const note of Object.values(notes)) {
        if (note.deletedAt) {
            counts.trash++;
            continue;
        }
        if (note.isArchived) {
            counts.archived++;
            continue;
        }
        counts.all++;
        if (note.isStarred)
            counts.starred++;
        if (note.isPinned)
            counts.pinned++;
        const owner = noteFolderOwner(note, folderIds);
        if (owner === null) {
            counts.unfiled++;
        }
        else {
            folderCounts.set(owner, (folderCounts.get(owner) ?? 0) + 1);
        }
        if (!note.tags.length)
            counts.untagged++;
    }
    const stableCounts = navigationCountsEqual(navigationProjectionCache.counts, counts)
        ? navigationProjectionCache.counts
        : counts;
    const stableFolderCounts = numberMapEqual(navigationProjectionCache.folderCounts, folderCounts)
        ? navigationProjectionCache.folderCounts
        : folderCounts;
    if (stableCounts === navigationProjectionCache.counts &&
        stableFolderCounts === navigationProjectionCache.folderCounts) {
        return navigationProjectionCache;
    }
    navigationProjectionCache = { counts: stableCounts, folderCounts: stableFolderCounts };
    return navigationProjectionCache;
}
function navigationCountsEqual(a: NavigationCounts, b: NavigationCounts): boolean {
    return a.all === b.all &&
        a.starred === b.starred &&
        a.pinned === b.pinned &&
        a.unfiled === b.unfiled &&
        a.untagged === b.untagged &&
        a.archived === b.archived &&
        a.trash === b.trash;
}
function numberMapEqual(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
    if (a.size !== b.size)
        return false;
    for (const [key, value] of a) {
        if (b.get(key) !== value)
            return false;
    }
    return true;
}
export function useTodoNoteCount(): number {
    const notes = useNotes((state) => state.notes);
    const todoTag = useSession((state) => state.settings.notes?.todoTag ?? '');
    return useMemo(() => {
        const tags = splitTodoTags(resolveTodoTag(todoTag));
        return Object.values(notes).filter((note) => !note.deletedAt && !note.isArchived && isTodoNoteForTags(note, tags)).length;
    }, [notes, todoTag]);
}

export function useNavigationCounts(): NavigationCounts {
    return useNotes((state) => selectNavigationProjection(state.notes, state.folders).counts);
}
const EMPTY_FOLDERS: Folder[] = [];

export function useVisibleNotes(): NoteSummary[] {
    const locale = useLocale();
    const notes = useNotes((s) => s.notes);
    const folders = useNotes((s) => s.folders);
    const view = useUi((s) => s.view);
    const folderId = useUi((s) => s.folderId);
    const tags = useUi((s) => s.tags);
    const excludedTags = useUi((s) => s.excludedTags);
    const dateFilter = useUi((s) => s.dateFilter);
    const sort = useUi((s) => s.sort);
    const order = useUi((s) => s.order);
    // `folders` only takes part in the folder and unfiled views, where a note's ownership is
    // resolved against the live folder set; without this the whole list re-derives whenever an
    // unrelated folder is renamed, reordered or created.
    const scopedFolders = view === 'folder' || view === 'unfiled' ? folders : EMPTY_FOLDERS;
    const todoTag = useSession((s) => s.settings.notes?.todoTag ?? '');
    const blogByNote = useBlogNoteStatus((s) => s.byNote);
    return useMemo(() => {
        const ctx = viewContext(view, folderId, tags, excludedTags, scopedFolders);
        const days = dayWindow(dateFilter);
        const list = Object.values(notes).filter((n) => matchesView(n, view, ctx) && inDayWindow(n, days)
            && (view !== 'blog' || isBlogPublished(blogByNote[n.id])));
        if (view === 'recent') {
            return list
                .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
                .slice(0, 60);
        }
        if (view === 'trash')
            return list.sort(compareTrash);
        return list.sort((a, b) => compare(a, b, sort, order, locale));
    }, [notes, scopedFolders, view, folderId, tags, excludedTags, dateFilter, sort, order, locale, todoTag, blogByNote]);
}
export function useFolderTree(): FolderNode[] {
    const folders = useNotes((s) => s.folders);
    const direct = useNotes((state) => selectNavigationProjection(state.notes, state.folders).folderCounts);
    return useMemo(() => buildFolderTree(folders, direct), [folders, direct]);
}
export function useActiveNote(pane: WorkspacePane | 'active' = 'active'): {
    note: NoteSummary | null;
    content: string;
    loaded: boolean;
} {
    const activeId = useUi((state) => {
        if (pane === 'active')
            return state.activeNoteId;
        if (!state.workspaceSecondaryNoteId)
            return pane === 'primary' ? state.activeNoteId : null;
        return pane === 'primary' ? state.workspacePrimaryNoteId : state.workspaceSecondaryNoteId;
    });
    const note = useNotes((s) => (activeId ? (s.notes[activeId] ?? null) : null));
    const storedContent = useNotes((s) => (activeId ? s.contents[activeId] : undefined));
    return {
        note,
        content: storedContent ?? '',
        // A sealed note is ready as soon as its summary is: the locked surface never needs the body,
        // and the body it may hold is an envelope, not a note the reader can read.
        loaded: !activeId || storedContent !== undefined || Boolean(note?.isEncrypted),
    };
}
export function noteById(id: string): NoteSummary | undefined {
    return useNotes.getState().notes[id];
}

/**
 * The note a `[[name]]` (and a QuickAdd target) resolves to.
 *
 * A library may hold two notes with the same title, and this app gives them one address. Which one
 * wins therefore has to be a property of the notes, not of the order the list happened to arrive in:
 * the most recently touched copy takes the name, with the id as the last tie-break so two notes
 * saved in the same instant still resolve the same way on every load. A capture that writes into the
 * winner keeps it the winner, so repeated runs do not move between copies.
 */
let titleIndexCache: { source: Record<string, NoteSummary>; index: Map<string, NoteSummary> } | null = null;

export function findNoteByTitle(title: string): NoteSummary | undefined {
    const notes = useNotes.getState().notes;
    if (titleIndexCache?.source !== notes) {
        const index = new Map<string, NoteSummary>();
        for (const note of Object.values(notes)) {
            if (note.deletedAt || note.isEncrypted) continue;
            const key = normalizeLinkKey(note.title);
            const best = index.get(key);
            if (!best || note.updatedAt > best.updatedAt || (note.updatedAt === best.updatedAt && note.id < best.id))
                index.set(key, note);
        }
        titleIndexCache = { source: notes, index };
    }
    return titleIndexCache.index.get(normalizeLinkKey(title));
}
