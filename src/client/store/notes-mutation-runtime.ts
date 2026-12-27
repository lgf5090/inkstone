/** Coordinates the note cache, offline write-ahead log, optimistic updates, and server synchronization. */
import { countText, deriveExcerpt, extractTags, sortTagNames } from '@shared/markdown-utils';
import type { Folder, Note, NoteSummary } from '@shared/types';
import { api, ApiError, CLIENT_ID } from '../lib/api';
import { localDb, publishBroadcast, type OutboxItem } from '../lib/db';
import { captureLocalSnapshot } from '../lib/local-snapshots';
import { pendingContentWrites, pendingOutboxWrites, scheduleLocalDbFlush } from './notes-cache';
export { flushLocalDbWrites } from './notes-cache';
import { useSession } from './session';
import { useUi } from './ui';
import { updateNoteSummaryRecord } from './note-summary-record';
import { replaceFolder } from './notes-folders';
import { hasOwnContent, noteSummaryEqual, stripContent, type OptimisticNotePatch } from './notes-helpers';
import { adjustTagCountsForNoteEdit, equalStringArrays } from './notes-view-utils';
import { t } from "../lib/i18n";
import { clearOversizedWarning, compactNoteMetaPatch, newLocalWriteId, noteContentTooLarge, noteMetaOutboxId, noteMetaOutboxItem, outboxId, parseNoteMetaPatch, pendingNoteCount, warnOversizedContent, type DirtyNoteWrite, type NoteMetaPatch } from './notes-outbox';

import type { NotesState, SetNotesState } from './notes-types';
import { bumpFolderStateGeneration, bumpTagStateGeneration, dirty, folderWriteTails, inheritedOutboxWrites, latestRequestedNoteIds, noteRequestEpochs, noteRequests, noteWriteTails, notifiedLockedConflicts, notesRuntime, OFFLINE_CREATE_QUEUE, offlineCreates, pendingFolderMutations, pendingNoteCreates, pendingNoteMutations, pendingSummaryDerivations, purgedNoteIds, reconcileFolderUi, scheduleShellSave, SUMMARY_DERIVE_DELAY_MS, SUMMARY_DERIVE_LARGE_CHARS, SUMMARY_DERIVE_LARGE_DELAY_MS, toastError, validatedRevisions, withContentsEntry, type PendingFolderMutation, type PendingNoteMutation, type PendingSummaryDerivation } from './notes-runtime-state';

export function scheduleSummaryDerivation(id: string, content: string, updatedAt: number, set: SetNotesState, get: () => NotesState): void {
    const existing = pendingSummaryDerivations.get(id);
    if (existing)
        window.clearTimeout(existing.timer);
    const pending: PendingSummaryDerivation = {
        content,
        updatedAt,
        set,
        get,
        timer: 0,
    };
    // Large bodies defer summary derivation longer so a burst of typing in a megabyte note does
    // not rescan the whole text between keystrokes.
    const delay = content.length > SUMMARY_DERIVE_LARGE_CHARS ? SUMMARY_DERIVE_LARGE_DELAY_MS : SUMMARY_DERIVE_DELAY_MS;
    pending.timer = window.setTimeout(() => commitPendingSummaryDerivation(id), delay);
    pendingSummaryDerivations.set(id, pending);
}
export function commitAllPendingSummaryDerivations(): void {
    for (const id of [...pendingSummaryDerivations.keys()])
        commitPendingSummaryDerivation(id);
}
export function commitPendingSummaryDerivation(id: string): void {
    const pending = pendingSummaryDerivations.get(id);
    if (!pending)
        return;
    // No clearTimeout here: this runs *from* the timer, so there is nothing left to cancel, and a
    // deferred callback that reaches for `window` crashes the suite when the 70ms outlives the test
    // environment — every test green, the run red.
    pendingSummaryDerivations.delete(id);
    let shellChanged = false;
    pending.set((state) => {
        const summary = state.notes[id];
        if (!summary || state.contents[id] !== pending.content)
            return state;
        const excerpt = deriveExcerpt(pending.content);
        const { words, chars } = countText(pending.content);
        const extractedTags = extractTags(pending.content);
        const tags = equalStringArrays(summary.tags, extractedTags) ? summary.tags : extractedTags;
        if (summary.excerpt === excerpt &&
            summary.wordCount === words &&
            summary.charCount === chars &&
            summary.tags === tags &&
            summary.updatedAt === pending.updatedAt) {
            return state;
        }
        shellChanged = true;
        const contributes = summary.deletedAt === null && !summary.isArchived;
        const facetTags = contributes && tags !== summary.tags
            ? adjustTagCountsForNoteEdit(state.tags, summary.tags, tags)
            : state.tags;
        if (facetTags !== state.tags)
            bumpTagStateGeneration();
        return {
            notes: updateNoteSummaryRecord(state.notes, id, {
                ...summary,
                excerpt,
                wordCount: words,
                charCount: chars,
                tags,
                updatedAt: pending.updatedAt,
            }),
            tags: facetTags,
        };
    });
    if (shellChanged)
        scheduleShellSave(pending.get);
}

export function stageNoteTextWrite(id: string, content: string, title: string | undefined, set: SetNotesState, get: () => NotesState, options?: { create?: boolean }): void {
    const state = get();
    const summary = state.notes[id];
    if (!summary || summary.isEncrypted || !hasOwnContent(state.contents, id))
        return;
    const previousDirty = dirty.get(id);
    const writeId = newLocalWriteId();
    // A draft whose first write never reached the server keeps one queue item whose replay is a
    // create, not a patch. Typing before the network returns merges into it rather than replacing
    // the create with a patch against a note the server has never seen.
    const creating = options?.create === true
        || offlineCreates.has(id)
        || previousDirty?.queueId.startsWith(OFFLINE_CREATE_QUEUE) === true;
    const queueId = creating ? `${OFFLINE_CREATE_QUEUE}${id}` : previousDirty?.queueId ?? outboxId(id);
    const dependsOnWriteId = previousDirty?.dependsOnWriteId ?? inheritedOutboxWrites.get(id);
    const updatedAt = previousDirty?.updatedAt ?? Math.max(Date.now(), summary.updatedAt + 1);
    const contentChanged = state.contents[id] !== content;
    const contentDirty = creating || previousDirty?.contentDirty === true || contentChanged;
    const createMeta = creating ? offlineCreates.get(id) : undefined;
    const payload = {
        content,
        contentDirty,
        rev: previousDirty?.rev ?? summary.rev,
        ...(title !== undefined ? { title } : {}),
        ...(createMeta ? {
            create: true,
            folderId: createMeta.folderId,
            isStarred: createMeta.isStarred,
            ...(createMeta.isPinned ? { isPinned: true } : {}),
        } : {}),
    };
    const item: OutboxItem = {
        id: queueId,
        clientId: CLIENT_ID,
        writeId,
        dependsOnWriteId,
        entity: 'note',
        entityId: id,
        payload,
        attempts: 0,
        createdAt: Date.now(),
    };
    let persisted: Promise<boolean>;
    const existingEntry = pendingOutboxWrites.get(id);
    if (existingEntry) {
        existingEntry.item = item;
        persisted = new Promise<boolean>((resolve) => {
            existingEntry.resolvers.push(resolve);
        });
    } else {
        const resolvers: Array<(value: boolean) => void> = [];
        persisted = new Promise<boolean>((resolve) => {
            resolvers.push(resolve);
        });
        pendingOutboxWrites.set(id, { item, resolvers });
    }
    dirty.set(id, { content, contentDirty, ...(title !== undefined ? { title } : {}), rev: payload.rev, writeId, queueId, dependsOnWriteId, updatedAt, persisted, baselineTags: previousDirty?.baselineTags ?? summary.tags });
    const titleChanged = title !== undefined && summary.title !== title;
    set((current) => ({
        notes: titleChanged
            ? { ...current.notes, [id]: { ...current.notes[id]!, title, updatedAt } }
            : current.notes,
        contents: contentChanged ? { ...current.contents, [id]: content } : current.contents,
        saveStatus: 'dirty',
        pendingCount: Math.max(current.pendingCount, dirty.size),
    }));
    if (contentChanged)
        scheduleSummaryDerivation(id, content, updatedAt, set, get);
    if (contentChanged && contentDirty && noteContentTooLarge(content))
        warnOversizedContent(id);
    if (titleChanged)
        scheduleShellSave(get);
    pendingContentWrites.set(id, {
        content,
        contentDirty,
        ...(title !== undefined ? { pendingTitle: title } : {}),
        rev: payload.rev,
        updatedAt,
        writeId,
    });
    scheduleLocalDbFlush();
    if (contentChanged) {
        const settings = useSession.getState().settings.notes;
        void captureLocalSnapshot({
            noteId: id,
            title: title ?? summary.title,
            content,
            encrypted: Boolean(summary.isEncrypted),
            intervalMinutes: settings.snapshotIntervalMinutes,
            retentionDays: settings.snapshotRetentionDays,
        });
    }
    const delay = Math.max(100, useSession.getState().settings.editor.autoSaveDelay);
    window.clearTimeout(notesRuntime.saveTimer);
    // The outbox keeps the write, so a failed pass is retried by the next edit, the blur flush or
    // pagehide; nothing here can act on the rejection, and letting it escape turns a retried save
    // into an unhandled rejection in the console.
    notesRuntime.saveTimer = window.setTimeout(() => {
        void get().flush().catch(() => { });
    }, delay);
}
export function normalizeNoteSummaryTags(note: NoteSummary): NoteSummary {
    const tags = sortTagNames(note.tags);
    return equalStringArrays(note.tags, tags) ? note : { ...note, tags };
}
export function enqueueNoteWrite<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = noteWriteTails.get(id) ?? Promise.resolve();
    const result = previous.then(operation);
    const tail = result.then(() => undefined, () => undefined);
    noteWriteTails.set(id, tail);
    void tail.then(() => {
        if (noteWriteTails.get(id) === tail)
            noteWriteTails.delete(id);
    });
    return result;
}
/**
 * Run an optimistic note write and guarantee the rollback runs when the queued task rejects
 * before reaching its own error handling — for example when flushing dirty text or reading
 * the outbox throws. Leaving it unhandled would keep the optimistic state on screen with no
 * toast and reject the caller's promise.
 */
export async function runNoteMutation<T>(
    id: string,
    rollback: () => void,
    message: string,
    task: () => Promise<T>,
): Promise<T | undefined> {
    try {
        return await enqueueNoteWrite(id, task);
    }
    catch (err) {
        rollback();
        toastError(err, message);
        return undefined;
    }
}
export function beginFolderMutation(entityId: string, restoreMissingEntity: boolean, apply: (folders: Folder[]) => Folder[], set: SetNotesState, get: () => NotesState): PendingFolderMutation {
    const mutation: PendingFolderMutation = { entityId, restoreMissingEntity, before: get().folders, apply };
    pendingFolderMutations.push(mutation);
    bumpFolderStateGeneration();
    set((state) => ({ folders: apply(state.folders) }));
    scheduleShellSave(get);
    return mutation;
}
export function enqueueFolderWrite<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = folderWriteTails.get(id);
    const result = previous ? previous.then(operation) : operation();
    const tail = result.then(() => undefined, () => undefined);
    folderWriteTails.set(id, tail);
    void tail.then(() => {
        if (folderWriteTails.get(id) === tail)
            folderWriteTails.delete(id);
    });
    return result;
}
export function finishFolderMutation(mutation: PendingFolderMutation): PendingFolderMutation[] {
    const index = pendingFolderMutations.indexOf(mutation);
    if (index < 0)
        return [];
    const later = pendingFolderMutations.slice(index + 1);
    pendingFolderMutations.splice(index, 1);
    return later;
}
export function commitFolderMutation(mutation: PendingFolderMutation, saved: Folder, set: SetNotesState, get: () => NotesState): void {
    const later = finishFolderMutation(mutation);
    for (const pending of later)
        pending.before = replaceFolder(pending.before, saved);
    bumpFolderStateGeneration();
    set((state) => {
        const base = replaceFolder(state.folders, saved);
        return { folders: later.reduce((folders, pending) => pending.apply(folders), base) };
    });
    scheduleShellSave(get);
}
export function rollbackFolderMutation(mutation: PendingFolderMutation, set: SetNotesState, get: () => NotesState): void {
    const index = pendingFolderMutations.indexOf(mutation);
    if (index < 0)
        return;
    const later = pendingFolderMutations.slice(index + 1);
    pendingFolderMutations.splice(index, 1);
    bumpFolderStateGeneration();
    const currentHasEntity = get().folders.some((folder) => folder.id === mutation.entityId);
    const before = !mutation.restoreMissingEntity && !currentHasEntity
        ? mutation.before.filter((folder) => folder.id !== mutation.entityId)
        : mutation.before;
    let next = before;
    for (const pending of later) {
        pending.before = next;
        next = pending.apply(next);
    }
    set({ folders: next });
    scheduleShellSave(get);
    reconcileFolderUi(get().folders);
}
export function applyPendingFolderMutations(folders: Folder[]): Folder[] {
    return pendingFolderMutations.reduce((current, mutation) => mutation.apply(current), folders);
}
export function beginNoteMutation(id: string, patch: OptimisticNotePatch, set: SetNotesState, get: () => NotesState): PendingNoteMutation | null {
    return beginNoteMutations([{ id, patch }], set, get)[0]?.[1] ?? null;
}

/**
 * One Record copy and one shell save for a whole batch of optimistic patches. Deleting a
 * folder with 500 notes used to copy the full notes map once per note (3.0 ms each, so
 * 1.5–2.4 s of blocked main thread) before the request even started.
 */
export function beginNoteMutations(
    entries: Array<{ id: string; patch: OptimisticNotePatch }>,
    set: SetNotesState,
    get: () => NotesState,
): Array<[string, PendingNoteMutation]> {
    const state = get();
    const applied: Array<[string, PendingNoteMutation]> = [];
    let notes = state.notes;
    for (const { id, patch } of entries) {
        const before = state.notes[id];
        if (!before || !Object.keys(patch).length)
            continue;
        const mutation: PendingNoteMutation = { patch, before };
        const pending = pendingNoteMutations.get(id);
        if (pending)
            pending.push(mutation);
        else
            pendingNoteMutations.set(id, [mutation]);
        applied.push([id, mutation]);
        if (notes === state.notes)
            notes = { ...state.notes };
        notes[id] = { ...notes[id]!, ...patch };
    }
    if (notes !== state.notes) {
        set({ notes });
        scheduleShellSave(get);
    }
    return applied;
}
export function finishNoteMutation(id: string, mutation: PendingNoteMutation): void {
    const pending = pendingNoteMutations.get(id);
    if (!pending)
        return;
    const index = pending.indexOf(mutation);
    if (index >= 0)
        pending.splice(index, 1);
    if (!pending.length)
        pendingNoteMutations.delete(id);
}
export function applyPendingNoteMutations(id: string, summary: NoteSummary): NoteSummary {
    const pending = pendingNoteMutations.get(id);
    if (!pending?.length)
        return summary;
    return pending.reduce<NoteSummary>((current, mutation) => ({ ...current, ...mutation.patch }), summary);
}
export function rollbackNoteMutation(id: string, mutation: PendingNoteMutation, set: SetNotesState, get: () => NotesState): void {
    let changed = false;
    set((state) => {
        const current = state.notes[id];
        if (!current)
            return state;
        const reverted: NoteSummary = { ...current };
        for (const key of Object.keys(mutation.patch) as (keyof OptimisticNotePatch)[]) {
            Object.assign(reverted, { [key]: mutation.before[key] });
        }
        const next = applyPendingNoteMutations(id, reverted);
        if (noteSummaryEqual(current, next))
            return state;
        changed = true;
        return { notes: { ...state.notes, [id]: next } };
    });
    if (changed)
        scheduleShellSave(get);
}
export async function recoverNoteMutation(id: string, mutation: PendingNoteMutation, err: unknown, set: SetNotesState, get: () => NotesState): Promise<void> {
    finishNoteMutation(id, mutation);
    const server = err instanceof ApiError && err.isConflict
        ? (err.details as { server?: Note } | undefined)?.server
        : undefined;
    if (server) {
        adoptNote(server, set, get);
        return;
    }
    if (err instanceof ApiError && err.isAuth) {
        rollbackNoteMutation(id, mutation, set, get);
        location.reload();
        return;
    }
    if (!(err instanceof ApiError && err.isOffline)) {
        try {
            adoptNote(await api.notes.get(id), set, get);
            return;
        }
        catch (error) {
            // The mutation is already rolled back below; the re-read is a best-effort recovery, so a
            // failure is logged rather than replacing the conflict the caller is already handling.
            console.warn('[notes] could not re-read the note after a failed mutation', error);
        }
    }
    else {
        set({ online: false });
    }
    rollbackNoteMutation(id, mutation, set, get);
}
export function advanceDirtyRevision(id: string, expectedRev: number, nextRev: number, get: () => NotesState): void {
    const pending = dirty.get(id);
    if (!pending || pending.rev !== expectedRev)
        return;
    const persisted = pending.persisted.then(async (durable) => {
        if (!durable)
            return false;
        try {
            await localDb.updateOutboxRevision(pending.queueId, pending.writeId, nextRev);
            return true;
        }
        catch {
            return false;
        }
    });
    dirty.set(id, { ...pending, rev: nextRev, dependsOnWriteId: undefined, persisted });
    const summary = get().notes[id];
    void localDb.setContent(id, {
        content: pending.content,
        contentDirty: pending.contentDirty,
        ...(pending.title !== undefined ? { pendingTitle: pending.title } : {}),
        rev: nextRev,
        updatedAt: summary?.updatedAt ?? Date.now(),
        writeId: pending.writeId,
    });
}
/**
 * Merge a metadata change into the note's single metadata queue slot.
 *
 * The slot stays distinct from the body journal row so a star or move queued offline never
 * replaces pending text; replay applies body rows first and then sends the merged patch against
 * whatever revision the note reached.
 */
export async function queueNoteMetaPatch(id: string, patch: NoteMetaPatch, set: SetNotesState, get: () => NotesState): Promise<void> {
    const compact = compactNoteMetaPatch(patch);
    if (!Object.keys(compact).length) return;
    const summary = get().notes[id];
    if (!summary) return;
    const outbox = await localDb.getOutbox();
    const existing = outbox.find((item) => item.id === noteMetaOutboxId(id));
    const previous = existing ? parseNoteMetaPatch(existing.payload.meta) ?? {} : {};
    const rev = Math.max(summary.rev, dirty.get(id)?.rev ?? 0);
    const item = noteMetaOutboxItem(id, { ...previous, ...compact }, rev, newLocalWriteId(), existing?.createdAt ?? Date.now());
    await localDb.enqueueOutbox(item);
    const nextOutbox = [...outbox.filter((entry) => entry.id !== item.id), item];
    set({
        pendingCount: pendingNoteCount(nextOutbox, dirty),
        failedOutbox: nextOutbox.filter((entry) => entry.failed),
        saveStatus: get().online ? 'dirty' : 'offline',
    });
    scheduleShellSave(get);
}
export async function advanceDependentOutboxWrites(
    id: string,
    sourceWriteId: string,
    expectedRev: number,
    nextRev: number,
    get: () => NotesState,
    notifyTabs: boolean,
    visibleBatch?: OutboxItem[],
): Promise<void> {
    if (!Number.isInteger(expectedRev) || !Number.isInteger(nextRev) || nextRev <= expectedRev)
        return;
    if (inheritedOutboxWrites.get(id) === sourceWriteId)
        inheritedOutboxWrites.delete(id);
    await localDb.advanceOutboxDependents(id, sourceWriteId, expectedRev, nextRev).catch(() => { });
    if (visibleBatch) {
        for (const item of visibleBatch) {
            if (item.entityId !== id ||
                item.dependsOnWriteId !== sourceWriteId ||
                item.payload.rev !== expectedRev)
                continue;
            item.dependsOnWriteId = undefined;
            item.payload = { ...item.payload, rev: nextRev };
        }
    }
    const pending = dirty.get(id);
    if (pending?.dependsOnWriteId === sourceWriteId && pending.rev === expectedRev)
        advanceDirtyRevision(id, expectedRev, nextRev, get);
    if (notifyTabs) {
        publishBroadcast({
            type: 'outbox-base-advanced',
            clientId: CLIENT_ID,
            noteId: id,
            writeId: sourceWriteId,
            expectedRev,
            nextRev,
        });
    }
}
export async function saveDirtyBeforeDestructiveMutation(id: string, set: SetNotesState, get: () => NotesState): Promise<boolean> {
    await get().flush({ immediate: true });
    if (dirty.has(id)) {
        set((state) => ({ saveStatus: state.online ? 'dirty' : 'offline' }));
        return false;
    }
    const remaining = await localDb.getOutbox();
    return !remaining.some((item) => item.entity === 'note' && item.entityId === id);
}
export function markNotesOptimisticallyPurged(ids: string[], set: SetNotesState, get: () => NotesState): void {
    const idSet = new Set(ids);
    for (const id of ids) {
        purgedNoteIds.set(id, null);
        noteRequestEpochs.set(id, (noteRequestEpochs.get(id) ?? 0) + 1);
    }
    set((state) => {
        const notes = { ...state.notes };
        const contents = { ...state.contents };
        for (const id of ids) {
            delete notes[id];
            delete contents[id];
        }
        return { notes, contents };
    });
    for (const id of idSet)
        useUi.getState().removeWorkspaceNote(id);
    scheduleShellSave(get);
}
export function restoreOptimisticallyPurgedNotes(snapshots: Array<{
    note: NoteSummary;
    content: string | undefined;
    hadContent: boolean;
}>, set: SetNotesState, get: () => NotesState): void {
    for (const snapshot of snapshots)
        purgedNoteIds.delete(snapshot.note.id);
    set((state) => {
        const notes = { ...state.notes };
        const contents = { ...state.contents };
        for (const snapshot of snapshots) {
            notes[snapshot.note.id] = applyPendingNoteMutations(snapshot.note.id, snapshot.note);
            if (snapshot.hadContent)
                contents[snapshot.note.id] = snapshot.content!;
        }
        return { notes, contents };
    });
    scheduleShellSave(get);
}
export function restoreVersionSnapshot(id: string, optimistic: NoteSummary, before: NoteSummary, optimisticContent: string, beforeContent: string, set: SetNotesState, get: () => NotesState): void {
    let restored = false;
    set((state) => {
        const current = state.notes[id];
        if (!current || !noteSummaryEqual(current, optimistic) || state.contents[id] !== optimisticContent)
            return state;
        restored = true;
        return {
            notes: { ...state.notes, [id]: applyPendingNoteMutations(id, before) },
            contents: withContentsEntry(state.contents, id, beforeContent),
        };
    });
    if (!restored)
        return;
    scheduleShellSave(get);
    void localDb.setContent(id, { content: beforeContent, rev: before.rev, updatedAt: before.updatedAt });
}
export function discardNoteRuntimeState(id: string, tombstoneCursor?: number | null): void {
    noteRequestEpochs.set(id, (noteRequestEpochs.get(id) ?? 0) + 1);
    if (tombstoneCursor !== undefined)
        purgedNoteIds.set(id, tombstoneCursor);
    if (purgedNoteIds.size > 1000) {
        const oldest = purgedNoteIds.keys().next().value as string | undefined;
        if (oldest)
            purgedNoteIds.delete(oldest);
    }
    dirty.delete(id);
    inheritedOutboxWrites.delete(id);
    validatedRevisions.delete(id);
    noteRequests.delete(id);
    pendingNoteMutations.delete(id);
    const pendingDerivation = pendingSummaryDerivations.get(id);
    if (pendingDerivation)
        window.clearTimeout(pendingDerivation.timer);
    pendingSummaryDerivations.delete(id);
    for (const pane of ['primary', 'secondary'] as const) {
        if (latestRequestedNoteIds[pane] === id)
            latestRequestedNoteIds[pane] = null;
    }
}
export function adoptNote(note: Note | NoteSummary, set: SetNotesState, get: () => NotesState): void {
    if (purgedNoteIds.has(note.id))
        return;
    if ((get().notes[note.id]?.rev ?? 0) > note.rev)
        return;
    const hasContent = 'content' in note;
    const incomingSummary = stripContent(note);
    // A sealed note's body is ciphertext. Keeping that (rather than refusing every body) is what lets
    // the unlock prompt read the envelope it has to open, while replacing whatever plaintext this
    // device still held for the note.
    const sealed = incomingSummary.isEncrypted;
    const acceptContent = hasContent && !sealed && !dirty.has(note.id);
    let shellChanged = false;
    set((state) => {
        const currentSummary = state.notes[note.id];
        const reconciled = applyPendingNoteMutations(note.id, mergeDirtySummary(currentSummary, incomingSummary));
        const nextSummary = currentSummary && noteSummaryEqual(currentSummary, reconciled)
            ? currentSummary
            : reconciled;
        const summaryChanged = currentSummary !== nextSummary;
        let nextContents = state.contents;
        let contentsChanged = false;
        if (sealed) {
            if (hasContent) {
                const ciphertext = (note as Note).content;
                if (state.contents[note.id] !== ciphertext) {
                    nextContents = { ...state.contents, [note.id]: ciphertext };
                    contentsChanged = true;
                }
            } else if (Object.prototype.hasOwnProperty.call(state.contents, note.id)) {
                const trimmed = { ...state.contents };
                delete trimmed[note.id];
                nextContents = trimmed;
                contentsChanged = true;
            }
        } else if (acceptContent && state.contents[note.id] !== (note as Note).content) {
            nextContents = { ...state.contents, [note.id]: (note as Note).content };
            contentsChanged = true;
        }
        const nextSaveStatus = dirty.size ? state.saveStatus : 'synced';
        const statusChanged = state.saveStatus !== nextSaveStatus;
        shellChanged = summaryChanged;
        if (!summaryChanged && !contentsChanged && !statusChanged)
            return state;
        return {
            notes: summaryChanged ? { ...state.notes, [note.id]: nextSummary } : state.notes,
            contents: contentsChanged ? nextContents : state.contents,
            saveStatus: nextSaveStatus,
        };
    });
    if (sealed) {
        // A remote lock is the authority. Queued writes describe plaintext the note no longer holds,
        // and re-sending one would overwrite the envelope. The ciphertext itself stays cached so the
        // next unlock prompt has something to open.
        dirty.delete(note.id);
        void replaceSealedCache(note.id, hasContent ? (note as Note).content : null, note.rev, set);
    } else if (acceptContent) {
        void localDb.setContent(note.id, {
            content: (note as Note).content,
            rev: note.rev,
            updatedAt: note.updatedAt,
        });
    }
    if (shellChanged)
        scheduleShellSave(get);
}
/**
 * Replace everything this device still held for a sealed note.
 *
 * A remote lock is the authority: the browser cache and queued bodies describe plaintext the note
 * no longer contains. The ciphertext the server sent is written back afterwards, because that is
 * what the unlock prompt has to open. Dropping the queued writes is deliberate — re-sending one
 * after the lock would overwrite the envelope with the plaintext the lock exists to hide.
 */
export async function replaceSealedCache(id: string, ciphertext: string | null, revision: number | null, set: SetNotesState, preservePending = false): Promise<void> {
    try {
        const queued = await localDb.getOutbox();
        const hasQueuedWrite = queued.some((item) => item.entityId === id);
        if (preservePending || hasQueuedWrite) {
            await localDb.dropContent(id);
            set({ saveStatus: 'dirty' });
            if (!notifiedLockedConflicts.has(id)) {
                notifiedLockedConflicts.add(id);
                useUi.getState().toast({
                    title: t('notes.locked_elsewhere_pending_title'),
                    description: t('notes.locked_elsewhere_pending_description'),
                    tone: 'warning',
                });
            }
        } else {
            dirty.delete(id);
            pendingOutboxWrites.delete(id);
            pendingContentWrites.delete(id);
            if (ciphertext === null || revision === null)
                await localDb.dropContent(id);
            else
                await localDb.setContent(id, { content: ciphertext, rev: revision, updatedAt: Date.now() });
        }
        await localDb.dropOmnisearchBodies([id]);
        await localDb.clearOmnisearchCache();
        window.dispatchEvent(new CustomEvent('inkstone:note-sealed', { detail: id }));
    }
    catch (error) {
        console.warn('[inkstone] could not replace the cached body of a locked note', error);
    }
}

export async function settleSavedPatch(id: string, submitted: Pick<DirtyNoteWrite, 'content' | 'writeId'>, saved: Note | NoteSummary, set: SetNotesState, get: () => NotesState): Promise<void> {
    clearOversizedWarning(id);
    notifiedLockedConflicts.delete(id);
    const latest = dirty.get(id);
    if (latest && latest.writeId !== submitted.writeId) {
        advanceDirtyRevision(id, latest.rev, saved.rev, get);
        await dirty.get(id)?.persisted;
        adoptNote(saved, set, get);
        return;
    }
    dirty.delete(id);
    adoptNote(saved, set, get);
}

export function reconcileNotes(current: Record<string, NoteSummary>, incoming: NoteSummary[], deletions: {
    entity: string;
    id: string;
}[], full: boolean, contents: Record<string, string>): Record<string, NoteSummary> {
    if (full) {
        const next: Record<string, NoteSummary> = {};
        let unchanged = Object.keys(current).length === incoming.length;
        for (const remote of incoming) {
            if (purgedNoteIds.has(remote.id)) {
                unchanged = false;
                continue;
            }
            const candidate = reconcileRemoteSummary(current[remote.id], remote, contents);
            const existing = current[remote.id];
            const note = existing && noteSummaryEqual(existing, candidate) ? existing : candidate;
            next[note.id] = note;
            if (existing !== note)
                unchanged = false;
        }
        for (const [id, note] of Object.entries(current)) {
            if ((dirty.has(id) || pendingNoteMutations.has(id) || pendingNoteCreates.has(id)) && !next[id])
                next[id] = note;
        }
        return unchanged ? current : next;
    }
    let next = current;
    const ensureCopy = () => {
        if (next === current)
            next = { ...current };
    };
    for (const remote of incoming) {
        if (purgedNoteIds.has(remote.id))
            continue;
        const candidate = reconcileRemoteSummary(current[remote.id], remote, contents);
        const existing = current[remote.id];
        if (existing && noteSummaryEqual(existing, candidate))
            continue;
        ensureCopy();
        next[remote.id] = candidate;
    }
    for (const deletion of deletions) {
        if (deletion.entity !== 'note' || !next[deletion.id] || dirty.has(deletion.id) || pendingNoteMutations.has(deletion.id) || pendingNoteCreates.has(deletion.id))
            continue;
        ensureCopy();
        delete next[deletion.id];
    }
    return next;
}
export function reconcileRemoteSummary(current: NoteSummary | undefined, incoming: NoteSummary, contents: Record<string, string>): NoteSummary {
    // Loaded content keeps its revision until the full note arrives.
    if (current && incoming.rev > current.rev && !dirty.has(incoming.id) &&
        hasOwnContent(contents, incoming.id))
        return applyPendingNoteMutations(incoming.id, current);
    const base = current && current.rev > incoming.rev
        ? current
        : mergeDirtySummary(current, incoming);
    return applyPendingNoteMutations(incoming.id, base);
}
export function mergeDirtySummary(current: NoteSummary | undefined, incoming: NoteSummary): NoteSummary {
    const pending = dirty.get(incoming.id);
    if (!current || !pending)
        return incoming;
    return {
        ...incoming,
        title: current.title,
        excerpt: current.excerpt,
        tags: current.tags,
        wordCount: current.wordCount,
        charCount: current.charCount,
        rev: pending.rev,
        updatedAt: current.updatedAt,
    };
}