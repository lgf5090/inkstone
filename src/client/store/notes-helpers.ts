/** Pure note summary, ordering and cache helpers shared by the notes store. */
import type { AppLocale, Folder, Note, NoteSummary, SortKey, SortOrder, Tag } from '@shared/types';
import type { ApiError } from '../lib/api';
import { numericCollator } from '../lib/collator';

export type OptimisticNotePatch = Partial<Pick<NoteSummary, 'folderId' | 'isPinned' | 'isStarred' | 'isArchived' | 'deletedAt' | 'updatedAt'>>;

export function compactOptimisticPatch(patch: OptimisticNotePatch): OptimisticNotePatch {
    const compact: OptimisticNotePatch = {};
    for (const key of ['folderId', 'isPinned', 'isStarred', 'isArchived', 'deletedAt', 'updatedAt'] as const) {
        if (patch[key] !== undefined)
            Object.assign(compact, { [key]: patch[key] });
    }
    return compact;
}

export function stripContent(note: Note | NoteSummary): NoteSummary {
    const { content: _content, ...summary } = note as Note;
    return summary;
}

export function hasOwnContent(contents: Record<string, string>, id: string): boolean {
    return Object.prototype.hasOwnProperty.call(contents, id);
}

export function noteSummaryEqual(a: NoteSummary, b: NoteSummary): boolean {
    return (a.id === b.id &&
        a.title === b.title &&
        a.excerpt === b.excerpt &&
        a.folderId === b.folderId &&
        a.isPinned === b.isPinned &&
        a.isStarred === b.isStarred &&
        a.isArchived === b.isArchived &&
        a.wordCount === b.wordCount &&
        a.charCount === b.charCount &&
        a.rev === b.rev &&
        a.position === b.position &&
        a.createdAt === b.createdAt &&
        a.updatedAt === b.updatedAt &&
        a.deletedAt === b.deletedAt &&
        a.tags.length === b.tags.length &&
        a.tags.every((tag, index) => tag === b.tags[index]));
}

export function deletionCursorFrom(err: ApiError): number | null {
    const value = (err.details as { deletionCursor?: unknown } | undefined)?.deletionCursor;
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function compare(a: NoteSummary, b: NoteSummary, sort: SortKey, order: SortOrder, locale: AppLocale): number {
    if (a.isPinned !== b.isPinned)
        return a.isPinned ? -1 : 1;
    const dir = order === 'asc' ? 1 : -1;
    let result: number;
    switch (sort) {
        case 'created':
            result = (a.createdAt - b.createdAt) * dir;
            break;
        case 'title':
            result = numericCollator(locale).compare(a.title, b.title) * dir;
            break;
        case 'updated':
        default:
            result = (a.updatedAt - b.updatedAt) * dir;
            break;
    }
    return result || a.id.localeCompare(b.id) * dir;
}

export function compareTrash(a: NoteSummary, b: NoteSummary): number {
    return (b.deletedAt ?? b.updatedAt) - (a.deletedAt ?? a.updatedAt) || a.id.localeCompare(b.id);
}

export function folderEqual(a: Folder, b: Folder): boolean {
    return (a.id === b.id &&
        a.parentId === b.parentId &&
        a.name === b.name &&
        a.icon === b.icon &&
        a.color === b.color &&
        a.position === b.position &&
        a.createdAt === b.createdAt &&
        a.updatedAt === b.updatedAt &&
        a.noteCount === b.noteCount);
}

export function normalizeFolder(folder: Folder): Folder {
    return folder.color === undefined ? { ...folder, color: null } : folder;
}

export function tagEqual(a: Tag, b: Tag): boolean {
    return (a.id === b.id &&
        a.name === b.name &&
        a.color === b.color &&
        Boolean(a.isPinned) === Boolean(b.isPinned) &&
        a.count === b.count &&
        a.createdAt === b.createdAt);
}
