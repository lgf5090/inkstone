/** Coordinates the note cache, offline write-ahead log, optimistic updates, and server synchronization. */
import { pickInitialNoteId, warnDuplicateTitle } from './notes-view-filter';
import { LIMITS } from '@shared/constants';
import type { SyncResponse } from '@shared/types';
import { api, ApiError, CLIENT_ID } from '../lib/api';
import { localDb } from '../lib/db';
import { flushLocalDbWrites } from './notes-cache';
export { flushLocalDbWrites } from './notes-cache';
import { adoptedFrontMatterTitle, syncTitleIntoFrontMatter } from './new-note';
import { useSession } from './session';
import { useUi, type WorkspacePane } from './ui';
import { consolidateFullSync, mergeById, reconcileList } from './notes-sync-utils';
import { folderEqual, hasOwnContent, normalizeFolder, tagEqual } from './notes-helpers';
import { adjustTagCountsForNoteEdit } from './notes-view-utils';
import { t } from "../lib/i18n";
import { outboxId, pendingNoteCount } from './notes-outbox';

import type { NotesState, SetNotesState } from './notes-types';
import { bumpFolderStateGeneration, bumpTagStateGeneration, dirty, inheritedOutboxWrites, latestRequestedNoteIds, NOTE_SWITCH_FEEDBACK_DELAY_MS, noteRequestEpochs, notesRuntime, openSequences, purgedNoteIds, reconcileFolderUi, scheduleShellSave, STALE_NOTE_REQUEST, toastError, validatedRevisions, withContentsEntry } from './notes-runtime-state';
import { adoptNote, applyPendingFolderMutations, commitAllPendingSummaryDerivations, commitPendingSummaryDerivation, discardNoteRuntimeState, normalizeNoteSummaryTags, reconcileNotes, replaceSealedCache, stageNoteTextWrite } from './notes-mutation-runtime';
import { collectFullSync, queueRevalidations, requestNote, revalidateNote } from './notes-sync-runtime';
import { replayOutbox } from './notes-outbox-runtime';

export function createNotesSyncSlice(set: SetNotesState, get: () => NotesState): Pick<NotesState, 'bootstrap' | 'pull' | 'applySync' | 'openNote' | 'editTitle' | 'editContent' | 'sealNoteRecord' | 'saveNoteEnvelope' | 'openNoteRecord' | 'flush' | 'setOnline'> {
    return {
    bootstrap() {

        if (notesRuntime.bootstrapPromise)
            return notesRuntime.bootstrapPromise;
        const run = async () => {
            set({ loading: true, loadError: null });
            try {
                const userId = useSession.getState().user?.id;
                if (!userId)
                    return;
                await localDb.bindUser(userId);

                const cached = await localDb.loadShell();
                if (cached) {
                    set({
                        notes: Object.fromEntries(cached.notes.map((note) => {
                            const normalized = normalizeNoteSummaryTags(note);
                            return [normalized.id, normalized];
                        })),
                        folders: cached.folders.map(normalizeFolder),
                        tags: cached.tags,
                        cursor: cached.cursor,
                        hydrated: true,
                    });
                    const initialId = pickInitialNoteId(get().notes, get().folders);
                    if (initialId)
                        await get().openNote(initialId, { revealOnMobile: false });
                }
                let pullError: unknown;
                try {
                    await get().pull({ force: !cached });
                }
                catch (err) {
                    pullError = err;
                }

                await replayOutbox(get, set);
                if (pullError)
                    throw pullError;

                const state = get();
                const notes = state.notes;
                let workspace = useUi.getState();
                for (const openId of [workspace.workspacePrimaryNoteId, workspace.workspaceSecondaryNoteId]) {
                    if (openId && !notes[openId])
                        workspace.removeWorkspaceNote(openId);
                }
                workspace = useUi.getState();
                const activePane = workspace.workspaceSecondaryNoteId
                    ? workspace.activeWorkspacePane
                    : 'primary';
                const activeId = workspace.activeNoteId;
                const latestRequestedNoteId = latestRequestedNoteIds[activePane];
                const targetId = (latestRequestedNoteId && notes[latestRequestedNoteId]
                    ? latestRequestedNoteId
                    : null) ??
                    (activeId && notes[activeId] ? activeId : pickInitialNoteId(notes, state.folders));
                if (targetId) {
                    if (activeId !== targetId || !hasOwnContent(state.contents, targetId)) {
                        await get().openNote(targetId, { pane: activePane, revealOnMobile: false });
                    }
                    else {
                        revalidateNote(targetId, notes[targetId]!.rev, set, get);
                    }
                }
                else if (activeId) {
                    useUi.getState().setActiveNote(null);
                }
                workspace = useUi.getState();
                if (workspace.workspaceSecondaryNoteId) {
                    const backgroundPane: WorkspacePane = workspace.activeWorkspacePane === 'primary'
                        ? 'secondary'
                        : 'primary';
                    const backgroundId = backgroundPane === 'primary'
                        ? workspace.workspacePrimaryNoteId
                        : workspace.workspaceSecondaryNoteId;
                    if (backgroundId && notes[backgroundId] && !hasOwnContent(get().contents, backgroundId)) {
                        await get().openNote(backgroundId, { pane: backgroundPane, activate: false });
                    }
                }
            }
            finally {
                set({ loading: false, hydrated: true });
            }
        };
        notesRuntime.bootstrapPromise = run().catch((err) => {
            set({ loadError: err instanceof Error ? err.message : String(err) });
            notesRuntime.bootstrapPromise = null;
            throw err;
        });
        return notesRuntime.bootstrapPromise;
    },
    pull(options) {
        if (options?.force)
            notesRuntime.forcePullQueued = true;
        if (notesRuntime.pullPromise)
            return notesRuntime.pullPromise;
        const run = async () => {
            do {
                const force = notesRuntime.forcePullQueued;
                notesRuntime.forcePullQueued = false;
                const since = force ? 0 : get().cursor;
                try {
                    let payload: SyncResponse | null = await api.sync(since);
                    let fullRounds = 0;
                    while (payload?.full) {
                        if (fullRounds++ >= 2)
                            throw new Error(t("notes.data_kept_changing_during_the_full_sync_try_again_later"));
                        const snapshot = await collectFullSync(payload);

                        let catchup = snapshot.cursor > 0 ? await api.sync(snapshot.cursor) : null;
                        const increments: SyncResponse[] = [];
                        const catchupCursors = new Set<number>();
                        while (catchup && !catchup.full) {
                            increments.push(catchup);
                            if (!catchup.hasMore)
                                break;
                            if (catchupCursors.has(catchup.cursor))
                                throw new Error(t("notes.sync_pagination_data_is_incomplete"));
                            catchupCursors.add(catchup.cursor);
                            catchup = await api.sync(catchup.cursor);
                        }
                        if (catchup?.full) {
                            payload = catchup;
                            continue;
                        }
                        const consolidated = consolidateFullSync(snapshot, increments);
                        get().applySync(consolidated);
                        payload = catchup?.hasMore ? await api.sync(consolidated.cursor) : null;
                    }
                    if (!payload) {
                        set({ online: true });
                        continue;
                    }
                    get().applySync(payload);

                    const incrementalCursors = new Set<number>();
                    while (payload.hasMore) {
                        if (incrementalCursors.has(payload.cursor))
                            throw new Error(t("notes.sync_pagination_data_is_incomplete"));
                        incrementalCursors.add(payload.cursor);
                        const next = await api.sync(payload.cursor);
                        if (next.full) {
                            notesRuntime.forcePullQueued = true;
                            break;
                        }
                        payload = next;
                        get().applySync(payload);
                    }
                    set({ online: true });
                }
                catch (err) {
                    if (err instanceof ApiError && err.isOffline)
                        set({ online: false });
                    else if (err instanceof ApiError && err.isAuth)
                        location.reload();
                    else
                        throw err;
                }
            } while (notesRuntime.forcePullQueued);
        };
        const tracked = run().finally(() => {
            if (notesRuntime.pullPromise === tracked)
                notesRuntime.pullPromise = null;
        });
        notesRuntime.pullPromise = tracked;
        return tracked;
    },
    applySync(payload) {
        if (payload.settingsChanged)
            void useSession.getState().refreshSettings().catch((error) => console.warn('[inkstone] Settings refresh failed:', error));
        if (payload.profileChanged || payload.siteChanged)
            void useSession.getState().refresh().catch((error) => console.warn('[inkstone] Profile refresh failed:', error));
        const deletionIds = payload.deletions
            .filter((item) => item.entity === 'note')
            .map((item) => item.id);
        const deletedByPayload = new Set(deletionIds);
        const incomingIds = payload.full ? new Set(payload.notes.map((note) => note.id)) : null;
        for (const [id, cursor] of purgedNoteIds) {

            if (cursor !== null && payload.cursor > cursor) {
                purgedNoteIds.delete(id);
            }
            else if (cursor === null &&
                (deletedByPayload.has(id) || (incomingIds && !incomingIds.has(id)))) {

                purgedNoteIds.set(id, payload.cursor);
            }
        }
        const previousNoteIds = payload.full ? Object.keys(get().notes) : [];
        const before = get();
        const notes = reconcileNotes(before.notes, payload.notes, payload.deletions, payload.full, before.contents);
        const replaceTags = payload.full || payload.facetsFull;
        const remoteFolders = payload.full
            ? reconcileList(before.folders, payload.folders, folderEqual)
            : mergeById(before.folders, payload.folders, payload.deletions, 'folder', folderEqual);
        const folders = applyPendingFolderMutations(remoteFolders);
        let tags = replaceTags
            ? reconcileList(before.tags, payload.tags, tagEqual)
            : mergeById(before.tags, payload.tags, payload.deletions, 'tag', tagEqual);
        if (replaceTags) {
            const remoteNotes = new Map(payload.notes.map((note) => [note.id, note]));
            for (const [id, pending] of dirty) {
                const local = notes[id];
                if (!local || local.isEncrypted || local.deletedAt !== null || local.isArchived) continue;
                const remote = remoteNotes.get(id);
                const baseline = remote?.tags ?? pending.baselineTags;
                if (!baseline) continue;
                if (remote) dirty.set(id, { ...pending, baselineTags: remote.tags });
                tags = adjustTagCountsForNoteEdit(tags, baseline, local.tags);
            }
        }
        // zustand happens to call an updater once, but a set() that bumps module counters and
        // writes to IDB would double-fire the moment that stops holding.
        if (notes !== before.notes || folders !== before.folders || tags !== before.tags
            || payload.cursor !== before.cursor) {
            if (folders !== before.folders)
                bumpFolderStateGeneration();
            if (tags !== before.tags)
                bumpTagStateGeneration();
            localDb.scheduleShellSave(() => ({
                notes,
                folders,
                tags,
                cursor: payload.cursor,
            }));
            set({ notes, folders, tags, cursor: payload.cursor });
        }
        reconcileFolderUi(get().folders);
        // Only a note that changed from plaintext to sealed can leave a plaintext body here. Re-running
        // this for every encrypted summary would evict valid ciphertext caches on each sync page.
        const newlySealedIds = payload.notes
            .filter((remote) => remote.isEncrypted && before.notes[remote.id] && !before.notes[remote.id]!.isEncrypted)
            .map((remote) => remote.id);
        if (newlySealedIds.length) {
            set((state) => {
                let contents = state.contents;
                for (const id of newlySealedIds) {
                    if (!Object.prototype.hasOwnProperty.call(contents, id)) continue;
                    if (contents === state.contents) contents = { ...state.contents };
                    delete contents[id];
                }
                return contents === state.contents ? state : { contents };
            });
            for (const id of newlySealedIds)
                void replaceSealedCache(id, null, null, set, dirty.has(id));
        }
        // A full snapshot carries fresh summaries for every note, and openNote() revalidates a
        // body the moment it is displayed, so the fan-out only spent requests on closed panes.
        if (!payload.full) {
            const stale: Array<{ id: string; rev: number }> = [];
            for (const remote of payload.notes) {
                if (hasOwnContent(get().contents, remote.id) && !dirty.has(remote.id))
                    stale.push({ id: remote.id, rev: remote.rev });
            }
            void queueRevalidations(stale, set, get);
        }
        const candidates = payload.full ? [...previousNoteIds, ...deletionIds] : deletionIds;
        for (const id of new Set(candidates)) {
            if (get().notes[id])
                continue;
            discardNoteRuntimeState(id);
            useUi.getState().removeWorkspaceNote(id);
            void localDb.dropContent(id);
        }
    },
    async openNote(id, options) {
        const uiAtRequest = useUi.getState();
        const targetPane = options?.pane ?? (uiAtRequest.workspaceSecondaryNoteId
            ? uiAtRequest.activeWorkspacePane
            : 'primary');
        const activate = options?.activate !== false;
        latestRequestedNoteIds[targetPane] = id;
        const requestSequence = ++openSequences[targetPane];
        const requestEpoch = noteRequestEpochs.get(id) ?? 0;
        const state = get();
        const summary = state.notes[id];
        if (!summary)
            return;
        if (hasOwnContent(state.contents, id)) {
            useUi.getState().setWorkspaceNote(targetPane, id, activate, options?.revealOnMobile);
            revalidateNote(id, summary.rev, set, get);
            return;
        }
        set((s) => {
            const noteLoadErrors = { ...s.noteLoadErrors };
            delete noteLoadErrors[id];
            return { noteLoadErrors };
        });
        // Keep the current document for fast reads; only slow reads need a loading page.
        let selected = false;
        let navigationChanged = false;
        const paneNoteId = (ui: ReturnType<typeof useUi.getState>) => targetPane === 'secondary'
            ? ui.workspaceSecondaryNoteId
            : ui.workspaceSecondaryNoteId ? ui.workspacePrimaryNoteId : ui.activeNoteId;
        const stopWatchingNavigation = useUi.subscribe((ui, previous) => {
            if (!selected && (paneNoteId(ui) !== paneNoteId(previous) ||
                ui.mobilePane !== previous.mobilePane || ui.view !== previous.view ||
                ui.folderId !== previous.folderId || ui.tags !== previous.tags ||
                (activate && ui.activeWorkspacePane !== previous.activeWorkspacePane)))
                navigationChanged = true;
        });
        const selectTarget = () => {
            if (selected || navigationChanged || requestSequence !== openSequences[targetPane] ||
                (noteRequestEpochs.get(id) ?? 0) !== requestEpoch || !get().notes[id])
                return;
            selected = true;
            useUi.getState().setWorkspaceNote(targetPane, id, activate, options?.revealOnMobile);
        };
        const feedbackTimer = window.setTimeout(selectTarget, NOTE_SWITCH_FEEDBACK_DELAY_MS);
        try {
            await flushLocalDbWrites();
            const cached = await localDb.getContent(id);
            let currentSummary = get().notes[id];
            if (requestSequence !== openSequences[targetPane] ||
                (noteRequestEpochs.get(id) ?? 0) !== requestEpoch ||
                !currentSummary)
                return;
            if (cached) {
                let restoredPending = false;
                let foreignPending = false;
                let visibleContent = cached.content;
                let visibleTitle: string | undefined;
                let visibleRev = cached.rev;
                if (cached.writeId) {
                    const outbox = await localDb.getOutbox();
                    currentSummary = get().notes[id];
                    if (requestSequence !== openSequences[targetPane] ||
                        (noteRequestEpochs.get(id) ?? 0) !== requestEpoch ||
                        !currentSummary)
                        return;
                    const existing = outbox.find((item) => item.entity === 'note' && item.writeId === cached.writeId && item.entityId === id);
                    const currentId = outboxId(id);
                    const existingContent = existing?.payload.content;
                    const existingTitle = existing?.payload.title;
                    const existingRev = existing?.payload.rev;
                    const validExisting = existing &&
                        typeof existingContent === 'string' &&
                        Number.isInteger(existingRev) &&
                        (existingRev as number) >= 1;
                    if (validExisting) {

                        visibleContent = existingContent as string;
                        visibleRev = existingRev as number;
                        visibleTitle = typeof existingTitle === 'string' ? existingTitle : undefined;
                        if (existing.clientId === CLIENT_ID) {
                            inheritedOutboxWrites.delete(id);
                            dirty.set(id, {
                                ...(typeof existingTitle === 'string' ? { title: existingTitle } : {}),
                                content: visibleContent,
                                contentDirty: existing.payload.contentDirty !== false,
                                rev: existingRev as number,
                                writeId: existing.writeId,
                                queueId: existing.id,
                                dependsOnWriteId: existing.dependsOnWriteId,
                                updatedAt: cached.updatedAt,
                                persisted: Promise.resolve(true),
                            });
                        }
                        else {
                            inheritedOutboxWrites.set(id, existing.writeId);
                            foreignPending = true;
                        }
                        restoredPending = true;
                    }
                    else {
                        inheritedOutboxWrites.delete(id);
                        const recoveredTitle = cached.pendingTitle;
                        const recoveredContentDirty = cached.contentDirty !== false;
                        visibleTitle = recoveredTitle;
                        const queueId = outbox.some((item) => item.id === currentId)
                            ? `patch-recovery:${CLIENT_ID}:${id}:${cached.writeId}`
                            : currentId;
                        const persisted = localDb.enqueueOutbox({
                            id: queueId,
                            clientId: CLIENT_ID,
                            writeId: cached.writeId,
                            entity: 'note',
                            entityId: id,
                            payload: {
                                content: cached.content,
                                contentDirty: recoveredContentDirty,
                                rev: cached.rev,
                                ...(recoveredTitle !== undefined ? { title: recoveredTitle } : {}),
                            },
                            attempts: 0,
                            createdAt: cached.updatedAt,
                        }).then(async () => {
                            if (existing)
                                await localDb.completeOutboxItem(existing.id, existing.writeId).catch((error: unknown) => {
                                    console.warn('[notes] could not clear the superseded outbox row', error);
                                });
                            return true;
                        }, () => false);
                        dirty.set(id, {
                            ...(recoveredTitle !== undefined ? { title: recoveredTitle } : {}),
                            content: cached.content,
                            contentDirty: recoveredContentDirty,
                            rev: cached.rev,
                            writeId: cached.writeId,
                            queueId,
                            updatedAt: cached.updatedAt,
                            persisted,
                        });
                        restoredPending = true;
                        void persisted.then((durable) => {
                            if (!durable) {
                                useUi.getState().toast({
                                    title: t("notes.the_browser_could_not_save_your_offline_changes"),
                                    description: t("notes.keep_this_page_open_and_reconnect_as_soon_as_possible_closing_it_may_mak"),
                                    tone: 'danger',
                                    duration: 12_000,
                                });
                            }
                        });
                    }
                    if (restoredPending) {
                        const pendingIds = new Set(outbox.filter((item) => item.entity === 'note').map((item) => item.entityId));
                        for (const noteId of dirty.keys())
                            pendingIds.add(noteId);
                        set({ pendingCount: pendingIds.size, failedOutbox: outbox.filter((item) => item.failed) });
                    }
                }
                set((s) => ({
                    notes: s.notes[id] && (s.notes[id]!.rev !== visibleRev ||
                        (visibleTitle !== undefined && s.notes[id]!.title !== visibleTitle))
                        ? { ...s.notes, [id]: { ...s.notes[id]!, rev: visibleRev,
                            ...(visibleTitle !== undefined ? { title: visibleTitle } : {}) } }
                        : s.notes,
                    contents: withContentsEntry(s.contents, id, visibleContent),
                    ...(restoredPending
                        ? { saveStatus: s.online ? 'dirty' as const : 'offline' as const }
                        : {}),
                }));
                if (visibleTitle !== undefined)
                    scheduleShellSave(get);
                if (restoredPending) {
                    if (foreignPending && get().online)
                        void replayOutbox(get, set);
                    return;
                }
                if (cached.rev === currentSummary.rev)
                    validatedRevisions.set(id, currentSummary.rev);
                else
                    revalidateNote(id, currentSummary.rev, set, get);
                return;
            }
            const note = await requestNote(id);
            adoptNote(note, set, get);
            validatedRevisions.set(id, note.rev);
        }
        catch (err) {
            if (err === STALE_NOTE_REQUEST || requestSequence !== openSequences[targetPane] ||
                (noteRequestEpochs.get(id) ?? 0) !== requestEpoch || !get().notes[id])
                return;
            const message = err instanceof ApiError && err.isOffline
                ? t("notes.this_note_cannot_be_opened_offline")
                : t("notes.failed_to_open_note");
            set((s) => ({ noteLoadErrors: { ...s.noteLoadErrors, [id]: message } }));
            if (err instanceof ApiError && err.isOffline) {
                if (latestRequestedNoteIds[targetPane] === id)
                    latestRequestedNoteIds[targetPane] = null;
                useUi.getState().toast({ title: t("notes.this_note_cannot_be_opened_offline"), tone: 'warning' });
                return;
            }
            if (err instanceof ApiError && err.status === 404) {
                useUi.getState().toast({ title: t("notes.this_note_no_longer_exists"), tone: 'danger' });
                if (latestRequestedNoteIds[targetPane] === id)
                    latestRequestedNoteIds[targetPane] = null;
                useUi.getState().removeWorkspaceNote(id);
                set((s) => {
                    const notes = { ...s.notes };
                    delete notes[id];
                    return { notes };
                });
                return;
            }
            toastError(err, t("notes.failed_to_open_note"));
        }
        finally {
            window.clearTimeout(feedbackTimer);
            stopWatchingNavigation();
            selectTarget();
        }
    },
    editTitle(id, title) {
        const state = get();
        const summary = state.notes[id];
        const content = state.contents[id];
        if (!summary || summary.isEncrypted || content === undefined)
            return;
        const nextTitle = title.slice(0, LIMITS.titleMaxLength);
        if (summary.title === nextTitle)
            return;
        warnDuplicateTitle(id, nextTitle, state.notes);
        stageNoteTextWrite(id, syncTitleIntoFrontMatter(content, nextTitle) ?? content, nextTitle, set, get);
    },
    editContent(id, content) {
        const state = get();
        const summary = state.notes[id];
        if (!summary || summary.isEncrypted || !hasOwnContent(state.contents, id) || state.contents[id] === content)
            return;
        stageNoteTextWrite(id, content, adoptedFrontMatterTitle(state.contents[id], content) ?? dirty.get(id)?.title, set, get);
    },
    async sealNoteRecord(id, sealed, rev) {
        commitPendingSummaryDerivation(id);
        // A dirty body would be re-sent after the lock and overwrite the envelope, so the caller
        // flushes before sealing; the guard here is the last line that keeps the two apart.
        if (dirty.has(id))
            await get().flush({ immediate: true });
        const summary = get().notes[id];
        if (!summary)
            throw new Error('Note not found');
        const saved = await api.notes.patch(id, {
            rev: rev ?? summary.rev,
            title: sealed.title,
            content: sealed.content,
            isEncrypted: true,
            quiet: true,
        });
        if (!('content' in saved))
            throw new Error('Expected the saved note body in the response');
        // `adoptNote` is what evicts the plaintext cache when it sees `isEncrypted`; calling it with
        // the server row keeps this path identical to a lock arriving through sync.
        adoptNote(saved, set, get);
        return saved;
    },
    async saveNoteEnvelope(id, sealed, rev) {
        const summary = get().notes[id];
        if (!summary?.isEncrypted)
            throw new Error('Note is not encrypted');
        const saved = await api.notes.patch(id, {
            rev,
            title: sealed.title,
            content: sealed.content,
            isEncrypted: true,
            quiet: true,
        });
        if (!('content' in saved))
            throw new Error('Expected the saved note body in the response');
        // This path deliberately bypasses the plaintext write pipeline: the only body adopted here
        // is the server's ciphertext, and a failed PATCH leaves both cache and outbox untouched.
        adoptNote(saved, set, get);
        return saved;
    },
    async openNoteRecord(id, opened, rev) {
        commitPendingSummaryDerivation(id);
        const summary = get().notes[id];
        if (!summary)
            throw new Error('Note not found');
        const saved = await api.notes.patch(id, {
            rev: rev ?? summary.rev,
            title: opened.title,
            content: opened.content,
            isEncrypted: false,
        });
        if (!('content' in saved))
            throw new Error('Expected the saved note body in the response');
        adoptNote(saved, set, get);
        return saved;
    },
    async flush(options) {
        commitAllPendingSummaryDerivations();
        await flushLocalDbWrites();
        if (options?.immediate)
            window.clearTimeout(notesRuntime.saveTimer);
        if (dirty.size)
            set((state) => ({ saveStatus: state.online ? 'saving' : 'offline' }));
        await replayOutbox(get, set);
        commitAllPendingSummaryDerivations();
        const remaining = await localDb.getOutbox();
        const pendingCount = pendingNoteCount(remaining, dirty);
        set((state) => ({
            saveStatus: pendingCount ? (state.online ? 'dirty' : 'offline') : 'synced',
            pendingCount,
            failedOutbox: remaining.filter((item) => item.failed),
        }));
    },
    setOnline(online) {
        set({ online });
        if (online) {
            void (async () => {
                try {
                    await get().pull();
                }
                catch (error) {
                    console.warn('[notes] could not pull after reconnecting; outbox replay deferred', error);
                    return;
                }
                try {
                    await replayOutbox(get, set);
                }
                catch (error) {
                    console.warn('[notes] could not replay outbox after reconnecting', error);
                }
            })();
        }
    },
    };
}