/** Coordinates the note cache, offline write-ahead log, optimistic updates, and server synchronization. */
import { duplicateNoteTitle } from '@shared/text-utils';
import { LIMITS } from '@shared/constants';
import type { Note, NoteSummary } from '@shared/types';
import { api, ApiError, CLIENT_ID } from '../lib/api';
import { requestSyncIssues } from '../lib/sync-issues';
import { localDb, publishBroadcast, type OutboxItem } from '../lib/db';
import { useUi } from './ui';
import { deletionCursorFrom } from './notes-helpers';
import { t } from "../lib/i18n";
import { completeOutboxBatchQuietly, completeOutboxQuietly, isNoteMetaOutboxItem, loadReplayOutbox, newRecoveryNoteId, noteContentTooLarge, outboxFailureOptions, parseNoteMetaPatch, pendingNoteCount, publishOutboxResult, replayAttemptKey, retryRecoveredOutbox, settleRecoveredOutbox, warnOversizedContent, type OutboxResult } from './notes-outbox';

import type { NotesState, SetNotesState } from './notes-types';
import { dirty, notesRuntime, notifiedLockedConflicts, offlineCreates, pendingNoteCreates, scheduleShellSave, workspacePaneForNote } from './notes-runtime-state';
import { adoptNote, advanceDependentOutboxWrites, advanceDirtyRevision, discardNoteRuntimeState, settleSavedPatch } from './notes-mutation-runtime';

const OUTBOX_RETRY_MAX_WAIT_MS = 60_000;

function logOutboxWarning(message: string, error: unknown): void {
    console.warn(`[notes] ${message}`, error);
}

export interface CompletedNoteReplay {
    item: OutboxItem;
    result?: Pick<OutboxResult, 'outcome' | 'recoveryReason' | 'rev' | 'updatedAt' | 'savedTitle' | 'savedNote' | 'copyId'>;
}
export async function completeNoteReplayWave(entries: CompletedNoteReplay[], get: () => NotesState, set: SetNotesState): Promise<void> {
    if (!entries.length) return;
    if (!await completeOutboxBatchQuietly(entries.map(({ item }) => item))) return;
    for (const { item, result } of entries) {
        if (result) publishOutboxResult(item, result);
        else publishBroadcast({ type: 'local-write', clientId: CLIENT_ID });
        // A later write in this wave may have gone offline; its state must not be undone by the
        // successful writes ahead of it whose queue commit we just finished.
        set({ lastSavedAt: Date.now(), ...(get().online ? { online: true } : {}) });
    }
}
export function showOfflineRecoveryToast(copyId: string, conflict: boolean, get: () => NotesState): void {
    useUi.getState().toast({
        title: conflict
            ? t("notes.offline_changes_conflict_with_the_remote_version")
            : t("notes.the_original_note_has_been_deleted"),
        description: conflict
            ? t("notes.your_offline_changes_were_saved_as_a_copy_the_original_note_keeps_the_re")
            : t("notes.offline_modifications_have_been_restored_as_a_new_note"),
        tone: 'warning',
        duration: 9000,
        action: {
            label: conflict ? t("notes.open_a_copy") : t("common.open"),
            run: () => void get().openNote(copyId),
        },
    });
}
export function replayOutbox(get: () => NotesState, set: SetNotesState): Promise<void> {
    if (notesRuntime.outboxReplayPromise)
        return notesRuntime.outboxReplayPromise;
    notesRuntime.outboxReplayPromise = localDb.withOutboxReplayLock(CLIENT_ID, async () => {
        await replayOutboxNow(get, set);
    }).then(async (acquired) => {
        if (acquired)
            return;
        const pending = await localDb.getOutbox();
        set({ pendingCount: pendingNoteCount(pending, dirty), failedOutbox: pending.filter((item) => item.failed) });
    }).finally(() => {
        notesRuntime.outboxReplayPromise = null;
    });
    return notesRuntime.outboxReplayPromise;
}
export async function replayOutboxNow(get: () => NotesState, set: SetNotesState): Promise<void> {
    const attempted = new Set<string>();
    let stoppedOffline = false;
    for (let round = 0; round < 20 && !stoppedOffline; round++) {
        const outbox = await loadReplayOutbox(dirty);
        const batch = outbox.filter((item) => !attempted.has(replayAttemptKey(item)));
        if (!batch.length)
            break;
        const completedNotes: CompletedNoteReplay[] = [];
        const replayOrder = [...batch].sort((left, right) =>
            Number(isNoteMetaOutboxItem(left)) - Number(isNoteMetaOutboxItem(right)));
        try {
            for (const item of replayOrder) {
                attempted.add(replayAttemptKey(item));
            // Project writes are handed to the module that owns their HTTP shape; the note store only
            // owns the queue's lease, the completion bookkeeping and the decision to stop when offline.
            if (item.entity === 'project') {
                const { replayProjectOutboxItem, notifyProjectOutboxFlushed } = await import('../features/project/offline-outbox');
                const outcome = await replayProjectOutboxItem(item);
                if (outcome.status === 'offline') {
                    stoppedOffline = true;
                    set({ online: false, saveStatus: 'offline' });
                    break;
                }
                if (outcome.status === 'done') {
                    const completed = await completeOutboxQuietly(item.id, item.writeId);
                    if (completed) {
                        publishBroadcast({ type: 'local-write', clientId: CLIENT_ID });
                        notifyProjectOutboxFlushed();
                    }
                }
                continue;
            }
            // The queue is shared with the to-do app. A note write keeps the replay rules below; a task
            // write is handed to the module that owns its state, so this store never learns how a task
            // is serialised or what a 409 on one means.
            if (item.entity === 'todo') {
                const { replayTodoOutboxItem } = await import('../features/todos/store');
                const outcome = await replayTodoOutboxItem(item, batch);
                if (outcome.status === 'done' && outcome.retarget) {
                    for (const queued of batch) {
                        if (queued !== item && queued.entity === 'todo' && queued.entityId === outcome.retarget.from)
                            queued.entityId = outcome.retarget.to;
                    }
                }
                if (outcome.status === 'retry') {
                    // The row may have moved to a newer revision (a conflict retry); its old key is
                    // already spent, and asking again inside this pass would put the same choice up
                    // twice. The next flush or poll starts a new pass.
                    attempted.add(replayAttemptKey(item));
                }
                if (outcome.status === 'offline') {
                    stoppedOffline = true;
                    set({ online: false, saveStatus: 'offline' });
                    break;
                }
                if (outcome.status === 'done') {
                    // Other tabs show their own copy of the task list; the write that just landed is
                    // how they learn to ask for it. The completed queue row is removed first, so a
                    // broadcast that fails costs one pull on the next tick rather than a replay.
                    const completed = await completeOutboxQuietly(item.id, item.writeId);
                    if (completed)
                        publishBroadcast({ type: 'local-write', clientId: CLIENT_ID });
                }
                continue;
            }
            const pendingCreate = pendingNoteCreates.get(item.entityId);
            if (pendingCreate) {
                try {
                    await pendingCreate;
                }
                catch {
                    continue;
                }
            }
            if (await retryRecoveredOutbox(item))
                continue;
            if (isNoteMetaOutboxItem(item)) {
                const meta = parseNoteMetaPatch(item.payload.meta);
                const queuedRev = typeof item.payload.rev === 'number' && Number.isInteger(item.payload.rev) ? item.payload.rev : 0;
                let metaRev = Math.max(get().notes[item.entityId]?.rev ?? 0, queuedRev);
                if (!meta || metaRev < 1) {
                    await localDb.markOutboxFailure(item.id, item.writeId, 'invalid offline metadata payload', { permanent: true }).catch((error: unknown) => logOutboxWarning('could not mark invalid offline metadata payload', error));
                    continue;
                }
                let savedMeta: Note | NoteSummary | undefined;
                for (let attempt = 0; attempt < 4; attempt++) {
                    try {
                        savedMeta = await api.notes.patch(item.entityId, { rev: metaRev, ...meta }, { conflictBody: 'summary' });
                        break;
                    }
                    catch (err) {
                        if (err instanceof ApiError && err.isOffline) {
                            stoppedOffline = true;
                            set({ online: false, saveStatus: 'offline' });
                            break;
                        }
                        const server = err instanceof ApiError && err.isConflict
                            ? (err.details as { server?: NoteSummary } | undefined)?.server
                            : undefined;
                        if (server?.id === item.entityId && server.rev > metaRev && attempt < 3) {
                            adoptNote(server, set, get);
                            metaRev = server.rev;
                            continue;
                        }
                        if (err instanceof ApiError && err.isAuth) {
                            location.reload();
                            return;
                        }
                        await localDb.markOutboxFailure(
                            item.id,
                            item.writeId,
                            err instanceof Error ? err.message : String(err),
                            outboxFailureOptions(err),
                        ).catch((error: unknown) => logOutboxWarning('could not record metadata patch failure', error));
                        break;
                    }
                }
                if (savedMeta) {
                    adoptNote(savedMeta, set, get);
                    completedNotes.push({ item });
                }
                continue;
            }
            const currentLocal = item.clientId === CLIENT_ID ? dirty.get(item.entityId) : undefined;
            if (currentLocal?.queueId === item.id && currentLocal.writeId !== item.writeId) {
                await currentLocal.persisted;
                continue;
            }
            let latestLocal = item.clientId === CLIENT_ID && dirty.get(item.entityId)?.writeId === item.writeId
                ? dirty.get(item.entityId)
                : undefined;
            if (latestLocal)
                await latestLocal.persisted;
            const durableRev = item.payload.rev;
            if (latestLocal && Number.isInteger(durableRev) && (durableRev as number) > latestLocal.rev) {
                advanceDirtyRevision(item.entityId, latestLocal.rev, durableRev as number, get);
                latestLocal = dirty.get(item.entityId);
            }
            const content = latestLocal?.content ?? item.payload.content;
            const contentDirty = latestLocal?.contentDirty ?? item.payload.contentDirty !== false;
            const queuedTitle = latestLocal?.title ?? item.payload.title;
            const title = typeof queuedTitle === 'string' ? queuedTitle : undefined;
            const rev = latestLocal?.rev ?? item.payload.rev;
            if (typeof content !== 'string' || !Number.isInteger(rev) || (rev as number) < 1) {
                await localDb.markOutboxFailure(item.id, item.writeId, 'invalid offline journal payload', { permanent: true }).catch((error: unknown) => logOutboxWarning('could not mark invalid offline journal payload', error));
                continue;
            }
            // The first write of a note that was created while offline is a create, not a patch.
            // It was enqueued before any edit could add a patch item, and the server's idempotent
            // create answers with the note if a previous attempt landed.
            if (item.payload.create === true) {
                if (noteContentTooLarge(content)) {
                    await localDb.markOutboxFailure(item.id, item.writeId, 'note content exceeds the save limit', { permanent: true }).catch((error: unknown) => logOutboxWarning('could not mark oversized offline create', error));
                    warnOversizedContent(item.entityId, t("notes.content_too_large"));
                    continue;
                }
                try {
                    const created = await api.notes.create({
                        id: item.entityId,
                        title: typeof title === 'string' ? title : '',
                        content,
                        folderId: typeof item.payload.folderId === 'string' || item.payload.folderId === null
                            ? item.payload.folderId as string | null
                            : null,
                        ...(item.payload.isStarred === true ? { isStarred: true } : {}),
                        ...(item.payload.isPinned === true ? { isPinned: true } : {}),
                    });
                    // The note exists on the server now, so an edit arriving during the settle below
                    // is a patch, not another create.
                    offlineCreates.delete(item.entityId);
                    if (item.clientId === CLIENT_ID)
                        await settleSavedPatch(item.entityId, { content, writeId: item.writeId }, created, set, get);
                    else
                        adoptNote(created, set, get);
                    // Any write queued while the create was in flight is now a patch against the
                    // revision the server just made. Without this it replays as a create, and the
                    // idempotent create answers with the old body and drops the newer text.
                    await localDb.settleOfflineCreate(item.entityId, created.rev);
                    completedNotes.push({ item });
                }
                catch (error) {
                    if (error instanceof ApiError && error.isOffline) {
                        stoppedOffline = true;
                        set({ online: false, saveStatus: 'offline' });
                        break;
                    }
                    await localDb.markOutboxFailure(item.id, item.writeId,
                        error instanceof Error ? error.message : String(error), outboxFailureOptions(error)).catch((error: unknown) => logOutboxWarning('could not record offline create failure', error));
                }
                continue;
            }
            // A body over the route's byte ceiling is refused before it is sent: the server would answer
            // 413 for the same reason, and sending a 2 MB payload on every replay only to discard it is
            // pure cost. The queue keeps the edit (the reader's text is still in the editor and the
            // local cache) and the toast says why it is not reaching the server.
            if (contentDirty && noteContentTooLarge(content)) {
                await localDb.markOutboxFailure(item.id, item.writeId, 'note content exceeds the save limit').catch((error: unknown) => logOutboxWarning('could not mark oversized body on the outbox row', error));
                warnOversizedContent(item.entityId, t("notes.content_too_large"));
                continue;
            }
            try {
                const saved = await api.notes.patch(item.entityId, {
                    rev: rev as number,
                    ...(contentDirty ? { content } : {}),
                    ...(typeof title === 'string' ? { title } : {}),
                    ...(item.payload.preserveVersion === true ? { preserveVersion: true } : {}),
                });
                if (item.clientId === CLIENT_ID)
                    await settleSavedPatch(item.entityId, { content, writeId: item.writeId }, saved, set, get);
                else
                    adoptNote(saved, set, get);
                if (typeof title === 'string')
                    void get().pull().catch((error: unknown) => logOutboxWarning('could not pull after saving a title', error));
                await advanceDependentOutboxWrites(
                    item.entityId,
                    item.writeId,
                    rev as number,
                    saved.rev,
                    get,
                    true,
                    batch,
                );
                completedNotes.push({
                    item,
                    result: {
                        outcome: 'saved',
                        rev: saved.rev,
                        updatedAt: saved.updatedAt,
                        savedTitle: saved.title,
                        ...(!contentDirty && ('content' in saved ? saved.content !== content : true) ? { savedNote: saved } : {}),
                    },
                });
            }
            catch (err) {
                if (err instanceof ApiError && err.isConflict) {
                    const localPending = item.clientId === CLIENT_ID ? dirty.get(item.entityId) : undefined;
                    const localContent = localPending?.content ?? content;
                    const localContentDirty = localPending?.contentDirty ?? contentDirty;
                    const localTitle = localPending?.title ?? title;
                    const server = (err.details as { server?: Note } | undefined)?.server;
                    const acknowledged = server && (!localContentDirty || server.content === localContent) &&
                        (typeof localTitle !== 'string' || server.title === localTitle)
                        ? (localPending ?? { content, writeId: item.writeId })
                        : server && (!contentDirty || server.content === content) &&
                            (typeof title !== 'string' || server.title === title)
                            ? { content, writeId: item.writeId }
                            : null;
                    if (server && acknowledged) {
                        if (item.clientId === CLIENT_ID)
                            await settleSavedPatch(item.entityId, acknowledged, server, set, get);
                        else
                            adoptNote(server, set, get);
                        await advanceDependentOutboxWrites(
                            item.entityId,
                            item.writeId,
                            rev as number,
                            server.rev,
                            get,
                            true,
                            batch,
                        );
                        completedNotes.push({
                            item: { ...item, writeId: acknowledged.writeId },
                            result: {
                                outcome: 'saved',
                                rev: server.rev,
                                updatedAt: server.updatedAt,
                                savedTitle: server.title,
                                ...(!localContentDirty && server.content !== localContent ? { savedNote: server } : {}),
                            },
                        });
                        continue;
                    }
                    if (!server) {
                        await localDb.markOutboxFailure(item.id, item.writeId, 'conflict response did not include the server note', outboxFailureOptions(err)).catch((error: unknown) => logOutboxWarning('could not record conflict without server note', error));
                        continue;
                    }
                    if (server.isEncrypted) {
                        await localDb.markOutboxFailure(item.id, item.writeId, t('notes.locked_elsewhere_pending_description'), { permanent: true }).catch((error: unknown) => logOutboxWarning('could not mark locked-note conflict', error));
                        if (!notifiedLockedConflicts.has(item.entityId)) {
                            notifiedLockedConflicts.add(item.entityId);
                            useUi.getState().toast({
                                title: t('notes.locked_elsewhere_pending_title'),
                                description: t('notes.locked_elsewhere_pending_description'),
                                tone: 'warning',
                                action: { label: t('shell.review_sync_issues'), run: requestSyncIssues },
                            });
                        }
                        continue;
                    }
                }
                if (err instanceof ApiError && (err.status === 404 || err.isConflict)) {
                    const server = err.isConflict
                        ? (err.details as { server: Note }).server
                        : undefined;
                    const localPending = item.clientId === CLIENT_ID ? dirty.get(item.entityId) : undefined;
                    const localContent = server && !(localPending?.contentDirty ?? contentDirty)
                        ? server.content : localPending?.content ?? content;
                    const localTitle = localPending?.title ?? title ?? server?.title ?? get().notes[item.entityId]?.title ?? '';
                    const recoveredWriteId = localPending?.writeId ?? item.writeId;
                    if (localPending)
                        await localPending.persisted;
                    let recoveryId = typeof item.payload.recoveryId === 'string'
                        ? item.payload.recoveryId
                        : '';
                    if (!recoveryId) {
                        recoveryId = newRecoveryNoteId();
                        try {
                            await localDb.setOutboxRecoveryId(item.id, recoveredWriteId, recoveryId);
                            item.payload = { ...item.payload, recoveryId };
                        }
                        catch {
                            await localDb.markOutboxFailure(item.id, recoveredWriteId, 'could not persist the recovery note id').catch((error: unknown) => logOutboxWarning('could not mark missing recovery note id', error));
                            continue;
                        }
                    }
                    const copyId = await get().createNote({
                        id: recoveryId,
                        title: server ? duplicateNoteTitle(localTitle, LIMITS.titleMaxLength) : localTitle,
                        content: localContent,
                        folderId: server?.folderId ?? get().notes[item.entityId]?.folderId ?? null,
                        open: false,
                    });
                    if (!copyId)
                        continue;
                    const recoveredLatest = !localPending || dirty.get(item.entityId)?.writeId === localPending.writeId;
                    if (localPending && recoveredLatest)
                        dirty.delete(item.entityId);
                    const recoveryResult = { outcome: 'recovered' as const,
                        recoveryReason: server ? 'conflict' as const : 'deleted' as const, copyId };
                    const completed = await settleRecoveredOutbox(item.id, recoveredWriteId, recoveryResult);
                    if (completed)
                        publishOutboxResult(item, recoveryResult);
                    if (item.clientId === CLIENT_ID) {
                        if (recoveredLatest && !server) {
                            const openPane = workspacePaneForNote(item.entityId);
                            const wasActive = useUi.getState().activeNoteId === item.entityId;
                            const deletionCursor = deletionCursorFrom(err);
                            discardNoteRuntimeState(item.entityId, deletionCursor);
                            set((state) => {
                                const notes = { ...state.notes };
                                const contents = { ...state.contents };
                                delete notes[item.entityId];
                                delete contents[item.entityId];
                                return { notes, contents, saveStatus: dirty.size ? 'dirty' : 'synced' };
                            });
                            scheduleShellSave(get);
                            void localDb.dropContent(item.entityId);
                            if (openPane)
                                useUi.getState().setWorkspaceNote(openPane, copyId, wasActive);
                            if (deletionCursor === null)
                                void get().pull({ force: true }).catch((error: unknown) => logOutboxWarning('could not pull after recovering a deleted note', error));
                        }
                        showOfflineRecoveryToast(copyId, Boolean(server), get);
                    }
                    if (server) {
                        adoptNote(server, set, get);
                        set({ online: true });
                    }
                    continue;
                }
                if (err instanceof ApiError && err.isOffline) {
                    stoppedOffline = true;
                    set({ online: false, saveStatus: 'offline' });
                    break;
                }
                if (err instanceof ApiError && err.status === 413) {
                    // A 413 is a refusal, not a save: the old branch completed the queue row and the
                    // editor then believed the body had landed. Keep the write queued with its failure,
                    // so it is not silently dropped, and tell the reader once what the limit is.
                    await localDb.markOutboxFailure(item.id, item.writeId, err.message, { permanent: true }).catch((error: unknown) => {
                        // The note is already out of the queue for this wave; losing the marker would
                        // only make the row look retryable again after a reload, so the wave continues
                        // and the failure is reported rather than thrown out of the replay.
                        console.warn('[notes] could not record an oversized body on the outbox row', error);
                    });
                    warnOversizedContent(item.entityId, err.message);
                    continue;
                }
                if (err instanceof ApiError && err.isAuth) {
                    location.reload();
                    return;
                }
                await localDb.markOutboxFailure(
                    item.id,
                    item.writeId,
                    err instanceof Error ? err.message : String(err),
                    outboxFailureOptions(err),
                ).catch((error: unknown) => {
                    // The row is still queued with its failure unrecorded; saying so is the only way a
                    // later "nothing was sent" report can be traced back to this store.
                    console.warn('[notes] could not record an outbox failure; the row stays queued', error);
                });
            }
            }
        } finally {
            await completeNoteReplayWave(completedNotes, get, set);
        }
    }
    const remaining = await localDb.getOutbox();
    set({ pendingCount: pendingNoteCount(remaining, dirty), failedOutbox: remaining.filter((item) => item.failed) });
    scheduleOutboxRetry(remaining, get, set);
}
export let outboxRetryTimer: number | undefined;
/**
 * The queue heals itself while the tab is open.
 *
 * `markOutboxFailure` already writes down when a write may be tried again, but without a timer that
 * stamp was only read by the next edit, blur or poll — a failed write could sit until the reader
 * happened to touch the note again. The earliest stamp wins, and the wait is capped so a suspended
 * laptop still retries soon after it wakes instead of sleeping through an hour-long backoff.
 */

export function scheduleOutboxRetry(outbox: OutboxItem[], get: () => NotesState, set: SetNotesState): void {
    if (typeof window === 'undefined')
        return;
    window.clearTimeout(outboxRetryTimer);
    outboxRetryTimer = undefined;
    let earliest: number | undefined;
    for (const item of outbox) {
        if (item.failed || item.nextAttemptAt === undefined)
            continue;
        if (earliest === undefined || item.nextAttemptAt < earliest)
            earliest = item.nextAttemptAt;
    }
    if (earliest === undefined)
        return;
    const wait = Math.min(Math.max(0, earliest - Date.now()), OUTBOX_RETRY_MAX_WAIT_MS);
    outboxRetryTimer = window.setTimeout(() => {
        outboxRetryTimer = undefined;
        if (typeof navigator !== 'undefined' && !navigator.onLine)
            return;
        void replayOutbox(get, set);
    }, wait);
}
