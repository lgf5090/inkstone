import { duplicateNoteTitle } from '@shared/text-utils';
import { LIMITS } from '@shared/constants';
import { api } from '../lib/api';
import { localDb } from '../lib/db';
import { pendingContentWrites, pendingOutboxWrites } from './notes-cache';
export { flushLocalDbWrites } from './notes-cache';
import { t } from "../lib/i18n";
import { isNoteMetaOutboxItem, pendingNoteCount } from './notes-outbox';
import type { NotesState, SetNotesState } from './notes-types';
import { dirty } from './notes-runtime-state';
import { adoptNote } from './notes-mutation-runtime';
import { replayOutbox } from './notes-outbox-runtime';
export function createNotesOutboxSlice(set: SetNotesState, get: () => NotesState): Pick<NotesState, 'replayPending' | 'retryOutboxItem' | 'saveOutboxItemAsCopy' | 'discardOutboxItem'> {
    return {
    replayPending() {
        return replayOutbox(get, set);
    },
    async retryOutboxItem(id, writeId) {
        await localDb.retryOutboxItem(id, writeId);
        await replayOutbox(get, set);
    },
    async saveOutboxItemAsCopy(id, writeId, entityId) {
        const item = (await localDb.getOutbox()).find((entry) => entry.id === id && entry.writeId === writeId)
        if (!item || typeof item.payload.content !== 'string') return null
        const source = get().notes[entityId]
        const title = source && !source.isEncrypted && source.title
            ? duplicateNoteTitle(source.title, LIMITS.titleMaxLength)
            : t('notes.copy_title')
        const copyId = await get().createNote({ title, content: item.payload.content, folderId: source?.folderId ?? null, open: true })
        if (!copyId) return null
        await localDb.discardOutboxItem(id, writeId)
        if (dirty.get(entityId)?.writeId === writeId) {
            dirty.delete(entityId)
            pendingOutboxWrites.delete(entityId)
            pendingContentWrites.delete(entityId)
        }
        const remaining = await localDb.getOutbox()
        set({ pendingCount: pendingNoteCount(remaining, dirty), failedOutbox: remaining.filter((entry) => entry.failed) })
        return copyId
    },
    async discardOutboxItem(id, writeId, entityId) {
        const queued = await localDb.getOutbox();
        const discarded = queued.find((entry) => entry.id === id && entry.writeId === writeId);
        await localDb.discardOutboxItem(id, writeId);
        const pending = dirty.get(entityId);
        let reloaded = false;
        if (pending?.writeId === writeId) {
            dirty.delete(entityId);
            pendingOutboxWrites.delete(entityId);
            pendingContentWrites.delete(entityId);
            await localDb.dropContent(entityId);
            if (get().online) {
                adoptNote(await api.notes.get(entityId), set, get);
                reloaded = true;
            }
        }
        if (!reloaded && discarded && isNoteMetaOutboxItem(discarded) && get().online && get().notes[entityId]) {
            try {
                adoptNote(await api.notes.get(entityId), set, get);
            }
            catch (error) {
                console.warn('[notes] could not reload the note after discarding a metadata write', error);
            }
        }
        const remaining = await localDb.getOutbox();
        set({ pendingCount: pendingNoteCount(remaining, dirty), failedOutbox: remaining.filter((item) => item.failed) });
    },
    };
}
