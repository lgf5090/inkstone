/** Shared note view matching, initial selection, and duplicate-title warnings. */
import { notesCarryAnyTag, notesCarryEveryTag } from '@shared/markdown-utils';
import type { Folder, NoteSummary, ViewKind } from '@shared/types';
import { isDeleted } from '../lib/note-visibility';
import { folderDescendantIds, isUnfiled } from '../lib/folders';
import {
    INBOX_TREE,
    TODO_TREE,
    calendarPeriodMatchesNote,
    isTodoNoteForTags,
    parseVirtualId,
    resolveTodoTag,
    splitTodoTags,
    virtualTreeNamespace,
    type CalendarPeriod,
    type VirtualTreeNamespace,
} from '../lib/calendar-tree';
import { useSession } from './session';
import { useUi } from './ui';
import { dayWindow, inDayWindow } from './notes-view-utils';
import { compare, compareTrash } from './notes-helpers';
import { getLocale, t } from '../lib/i18n';

interface VirtualFolderMatch {
    ns: VirtualTreeNamespace;
    period: CalendarPeriod;
    todoTags: string[];
    folderIds: ReadonlySet<string>;
}

export function viewContext(view: ViewKind, folderId: string | null, tags: readonly string[], excludedTags: readonly string[], folders: Folder[]): ViewContext {
    const virtual = view === 'folder' ? resolveVirtualFolder(folderId, folders) : null;
    const folderScope = view === 'folder' && folderId && !virtual ? folderDescendantIds(folders, folderId) : undefined;
    return { folderId, tags, excludedTags, folderScope, folderIds: new Set(folders.map((folder) => folder.id)), virtual };
}

function resolveVirtualFolder(folderId: string | null, folders: Folder[]): VirtualFolderMatch | null {
    const ns = virtualTreeNamespace(folderId);
    if (!ns || !folderId)
        return null;
    const period = parseVirtualId(folderId, ns);
    if (!period)
        return null;
    return {
        ns,
        period,
        todoTags: splitTodoTags(resolveTodoTag(useSession.getState().settings.notes?.todoTag)),
        folderIds: new Set(folders.map((folder) => folder.id)),
    };
}

function matchesVirtualFolder(note: NoteSummary, match: VirtualFolderMatch): boolean {
    if (match.ns === INBOX_TREE)
        return isUnfiled(note, match.folderIds);
    if (match.ns === TODO_TREE && !isTodoNoteForTags(note, match.todoTags))
        return false;
    return calendarPeriodMatchesNote(match.period, note);
}

export interface ViewContext {
    folderId: string | null;
    tags: readonly string[];
    excludedTags: readonly string[];
    folderScope?: ReadonlySet<string>;
    folderIds: ReadonlySet<string>;
    virtual?: VirtualFolderMatch | null;
}

export function matchesView(note: NoteSummary, view: ViewKind, ctx: ViewContext): boolean {
    const { folderId, tags, excludedTags, folderScope, folderIds, virtual } = ctx;
    if (view === 'trash')
        return isDeleted(note);
    if (isDeleted(note))
        return false;
    if (view === 'archived')
        return note.isArchived;
    if (note.isArchived)
        return false;
    if (excludedTags.length && notesCarryAnyTag(note.tags, excludedTags))
        return false;
    switch (view) {
        case 'blog':
            return true;
        case 'starred':
            return note.isStarred;
        case 'pinned':
            return note.isPinned;
        case 'unfiled':
            return isUnfiled(note, folderIds);
        case 'untagged':
            return !note.tags.length;
        case 'folder':
            if (virtual)
                return matchesVirtualFolder(note, virtual);
            return Boolean(note.folderId && (folderScope?.has(note.folderId) ?? note.folderId === folderId));
        case 'tag':
            return tags.length > 0 && notesCarryEveryTag(note.tags, tags);
        case 'recent':
        case 'all':
        default:
            return true;
    }
}
/**
 * A second note under a name another note already carries.
 *
 * `[[name]]` resolves to one of them, and which one is a fact about the vault rather than about the
 * link, so the reader is told once per name at the moment they create the collision. The rename is
 * never blocked: two notes may legitimately share a title, and only the link is ambiguous.
 */
export function warnDuplicateTitle(id: string, title: string, notes: Record<string, NoteSummary>): void {
    if (!title.trim() || duplicateTitleWarned.has(title))
        return;
    if (!Object.values(notes).some((other) => other.id !== id && !other.deletedAt && other.title === title))
        return;
    duplicateTitleWarned.add(title);
    useUi.getState().toast({
        title: t("notes.duplicate_title"),
        description: t("notes.duplicate_title_desc"),
        tone: 'warning',
    });
}
const duplicateTitleWarned = new Set<string>();
export function pickInitialNoteId(notes: Record<string, NoteSummary>, folders: Folder[]): string | null {
    const ui = useUi.getState();
    const ctx = viewContext(ui.view, ui.folderId, ui.tags, ui.excludedTags, folders);
    // The same window the list filters by: without it the editor can open on a note the list
    // does not contain, leaving nothing focused and the arrow keys without a position.
    const days = dayWindow(ui.dateFilter);
    const active = ui.activeNoteId ? notes[ui.activeNoteId] : undefined;
    if (active && matchesView(active, ui.view, ctx) && inDayWindow(active, days))
        return active.id;
    const visible = Object.values(notes).filter((note) => matchesView(note, ui.view, ctx) && inDayWindow(note, days));
    if (ui.view === 'recent') {
        visible.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    }
    else if (ui.view === 'trash') {
        visible.sort(compareTrash);
    }
    else {
        visible.sort((a, b) => compare(a, b, ui.sort, ui.order, getLocale()));
    }
    return visible[0]?.id ?? null;
}