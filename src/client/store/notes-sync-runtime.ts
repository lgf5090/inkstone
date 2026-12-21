/** Coordinates the note cache, offline write-ahead log, optimistic updates, and server synchronization. */
import type { Note, SyncResponse } from '@shared/types';
import { api } from '../lib/api';
export { flushLocalDbWrites } from './notes-cache';
import { t } from "../lib/i18n";
import type { NotesState, SetNotesState } from './notes-types';
import { dirty, noteRequestEpochs, noteRequests, STALE_NOTE_REQUEST, validatedRevisions } from './notes-runtime-state';
import { adoptNote } from './notes-mutation-runtime';

export async function collectFullSync(first: SyncResponse): Promise<SyncResponse> {
    const notes = new Map(first.notes.map((note) => [note.id, note]));
    let page = first;
    const requestedKeys = new Set<string>();
    while (page.hasMore) {
        if (page.nextKey === null)
            throw new Error(t("notes.full_sync_pagination_data_is_incomplete"));
        if (requestedKeys.has(page.nextKey))
            throw new Error(t("notes.full_sync_pagination_data_is_incomplete"));
        requestedKeys.add(page.nextKey);
        page = await api.sync(0, {
            after: page.nextKey,
            snapshot: first.cursor,
        });
        if (!page.full || page.cursor !== first.cursor) {
            throw new Error(t("notes.the_full_sync_snapshot_expired_try_again"));
        }
        for (const note of page.notes)
            notes.set(note.id, note);
    }
    return {
        ...first,
        notes: [...notes.values()],
        hasMore: false,
        nextKey: null,
        serverTime: page.serverTime,
    };
}

export function requestNote(id: string): Promise<Note> {
    const pending = noteRequests.get(id);
    if (pending)
        return pending;
    const epoch = noteRequestEpochs.get(id) ?? 0;
    const request = api.notes.get(id).then((note) => {
        if ((noteRequestEpochs.get(id) ?? 0) !== epoch)
            throw STALE_NOTE_REQUEST;
        return note;
    }).finally(() => {
        if (noteRequests.get(id) === request)
            noteRequests.delete(id);
    });
    noteRequests.set(id, request);
    return request;
}
/**
 * A sync page can carry 500 notes whose cached bodies we hold, and each revalidation is a
 * whole-note GET plus a full-content IndexedDB write; unbounded fan-out froze the tab.
 */
export const REVALIDATE_CONCURRENCY = 4;
export let revalidateQueue: Array<{ id: string; rev: number }> = [];
export let revalidateRunning = false;

export async function queueRevalidations(items: Array<{ id: string; rev: number }>, set: SetNotesState, get: () => NotesState): Promise<void> {
    if (!items.length)
        return;
    revalidateQueue.push(...items);
    if (revalidateRunning)
        return;
    revalidateRunning = true;
    try {
        while (revalidateQueue.length) {
            const batch = revalidateQueue.splice(0, REVALIDATE_CONCURRENCY);
            await Promise.all(batch.map((item) => revalidateNote(item.id, item.rev, set, get)));
        }
    }
    finally {
        revalidateRunning = false;
    }
}

export function revalidateNote(id: string, rev: number, set: SetNotesState, get: () => NotesState): Promise<void> {
    if (dirty.has(id) || validatedRevisions.get(id) === rev)
        return Promise.resolve();
    validatedRevisions.set(id, rev);
    return requestNote(id)
        .then((note) => {
        validatedRevisions.set(id, note.rev);
        adoptNote(note, set, get);
    })
        .catch(() => {
        if (validatedRevisions.get(id) === rev)
            validatedRevisions.delete(id);
    });
}

