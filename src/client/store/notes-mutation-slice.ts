/** Coordinates the note cache, offline write-ahead log, optimistic updates, and server synchronization. */
import { countText, deriveExcerpt, extractTags } from '@shared/markdown-utils';
import { duplicateNoteTitle } from '@shared/text-utils';
import { LIMITS } from '@shared/constants';
import type { Note, NoteSummary } from '@shared/types';
import { api, ApiError } from '../lib/api';
import { localDb } from '../lib/db';
export { flushLocalDbWrites } from './notes-cache';
import { buildNewNoteContent, rememberPendingEditorCursor } from './new-note';
import { createDefaultExcalidrawScene, serializeExcalidrawBody } from '../lib/markdown/excalidraw';
import { createDefaultMindmapDocument, isMindmapDocumentBody, MINDMAP_FILE_EXTENSION, readMindmapDocumentFields, writeMindmapDocumentFields } from '../lib/markdown/mindmap/document';
import { formatDateStamp } from '@shared/property-formats';
import { useExcalidrawSettingsStore } from '../features/excalidraw/excalidraw-settings-store';
import { useMindmapSettingsStore } from '../features/mindmap/mindmap-settings-store';
import { useInkSettingsStore } from '../features/inkpad/ink-settings-store';
import { createEmptyInkDocument, uniqueInkTitle } from '../lib/inkpad/document';
import { useUi } from './ui';
import { compactOptimisticPatch, hasOwnContent } from './notes-helpers';
import { t } from "../lib/i18n";
import { newLocalEntityId, noteContentTooLarge, warnOversizedContent, type NoteMetaPatch } from './notes-outbox';

import type { NotesState, RemoteEditResult, SetNotesState } from './notes-types';
import { captureWorkspaceState, currentFolderId, dirty, EMPTY_TRASH_BATCHES_PER_REQUEST, EMPTY_TRASH_MAX_REQUESTS, notifyNoteCreated, offlineCreates, pendingNoteCreates, requireOnlineMutation, restoreWorkspaceState, scheduleShellSave, toastError, withContentsEntry, workspaceContainsNote } from './notes-runtime-state';
import { adoptNote, advanceDirtyRevision, beginNoteMutation, commitPendingSummaryDerivation, discardNoteRuntimeState, enqueueNoteWrite, finishNoteMutation, markNotesOptimisticallyPurged, queueNoteMetaPatch, recoverNoteMutation, restoreOptimisticallyPurgedNotes, restoreVersionSnapshot, rollbackNoteMutation, runNoteMutation, saveDirtyBeforeDestructiveMutation, stageNoteTextWrite } from './notes-mutation-runtime';
import { showOfflineRecoveryToast } from './notes-outbox-runtime';

export function createNotesMutationSlice(set: SetNotesState, get: () => NotesState): Pick<NotesState, 'createNote' | 'patchNote' | 'createExcalidrawNote' | 'createMindmapNote' | 'createInkNote' | 'deleteNote' | 'restoreNote' | 'restoreVersion' | 'linkMention' | 'editRemoteContent' | 'purgeNote' | 'emptyTrash' | 'duplicateNote' | 'mergeNotes'> {
    return {
    async createNote(input) {
        const id = input?.id ?? newLocalEntityId();
        const existing = get().notes[id];
        const title = (input?.title ?? '').trim().slice(0, LIMITS.titleMaxLength);
        const folderId = input?.folderId ?? currentFolderId();
        const isStarred = input?.isStarred ?? false;
        const isPinned = input?.isPinned === true;
        let content = input?.content ?? '';
        let cursor: number | null = input?.cursor ?? null;
        if (input?.content === undefined) {
            const built = buildNewNoteContent(title, input?.tags, folderId, get().folders);
            content = built.content;
            cursor = built.cursor;
            if (built.tagsUnapplied.length)
                content = `${built.tagsUnapplied.map((name) => `#${name}`).join(' ')}\n\n${content}`;
        }
        if (cursor !== null)
            rememberPendingEditorCursor(id, cursor);
        if (existing) {
            const request = api.notes.create({
                id, title, content, folderId,
                ...(isStarred ? { isStarred: true } : {}),
                ...(isPinned ? { isPinned: true } : {}),
            });
            pendingNoteCreates.set(id, request);
            try {
                const note = await request;
                adoptNote(note, set, get);
                notifyNoteCreated(note, input?.fromTemplateRun === true);
                if (isStarred && !note.isStarred)
                    await get().patchNote(note.id, { isStarred: true });
                if (isPinned && !note.isPinned)
                    await get().patchNote(note.id, { isPinned: true });
                return note.id;
            }
            catch (err) {
                toastError(err, t("notes.could_not_create_note"));
                return null;
            }
            finally {
                if (pendingNoteCreates.get(id) === request)
                    pendingNoteCreates.delete(id);
            }
        }
        const now = Date.now();
        const { words, chars } = countText(content);
        const optimistic: Note = {
            id,
            title,
            excerpt: deriveExcerpt(content),
            content,
            folderId,
            tags: extractTags(content),
            isPinned,
            isStarred,
            isArchived: false,
            isEncrypted: false,
            wordCount: words,
            charCount: chars,
            rev: 1,
            position: now,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
        };
        const previousWorkspace = captureWorkspaceState();
        adoptNote(optimistic, set, get);
        notifyNoteCreated(optimistic, input?.fromTemplateRun === true);
        if (input?.open !== false) {
            useUi.getState().setActiveNote(id);
            useUi.getState().setMobilePane('editor');
        }
        const request = api.notes.create({
            id, title, content, folderId,
            ...(isStarred ? { isStarred: true } : {}),
            ...(isPinned ? { isPinned: true } : {}),
        });
        pendingNoteCreates.set(id, request);
        try {
            const note = await request;
            adoptNote(note, set, get);
            if (isStarred && !note.isStarred)
                await get().patchNote(note.id, { isStarred: true });
            if (isPinned && !note.isPinned)
                await get().patchNote(note.id, { isPinned: true });
            return note.id;
        }
        catch (err) {
            // A create that never reached the server is a draft, not a failure: the optimistic
            // note is already on screen, so throwing it away would delete what the reader just
            // typed. Keep it, queue the create, and answer with its id so the caller can go on
            // treating it as the note it is.
            if (err instanceof ApiError && err.isOffline) {
                const pending = dirty.get(id);
                offlineCreates.set(id, { folderId, isStarred, isPinned });
                stageNoteTextWrite(id, pending?.content ?? get().contents[id] ?? content, pending?.title ?? title, set, get, { create: true });
                set({ saveStatus: 'offline' });
                scheduleShellSave(get);
                useUi.getState().toast({ title: t("notes.offline_draft_saved"), tone: 'warning' });
                return id;
            }
            if (!dirty.has(id)) {
                set((state) => {
                    const notes = { ...state.notes };
                    const contents = { ...state.contents };
                    delete notes[id];
                    delete contents[id];
                    return { notes, contents };
                });
                void localDb.dropContent(id);
                if (workspaceContainsNote(id))
                    restoreWorkspaceState(previousWorkspace);
                scheduleShellSave(get);
            }
            toastError(err, t("notes.could_not_create_note"));
            return null;
        }
        finally {
            if (pendingNoteCreates.get(id) === request)
                pendingNoteCreates.delete(id);
        }
    },
    async patchNote(id, patch) {
        commitPendingSummaryDerivation(id);
        const mutation = beginNoteMutation(id, compactOptimisticPatch(patch), set, get);
        if (!mutation)
            return;
        await enqueueNoteWrite(id, async () => {
            const summary = get().notes[id];
            if (!summary) {
                finishNoteMutation(id, mutation);
                return;
            }
            let rev = dirty.get(id)?.rev ?? summary.rev;
            // A body is saved through the offline journal, not this metadata helper. If a patch does
            // carry one, the refusal below applies to it too, and the conflict branch must not resend
            // it over another device's revision.
            const carriesBody = typeof (patch as { content?: unknown }).content === 'string';
            if (carriesBody && noteContentTooLarge((patch as { content: string }).content)) {
                finishNoteMutation(id, mutation);
                warnOversizedContent(id, t("notes.content_too_large"));
                return;
            }
            if (!get().online) {
                if (carriesBody) {
                    finishNoteMutation(id, mutation);
                    rollbackNoteMutation(id, mutation, set, get);
                    set({ saveStatus: 'offline' });
                    return;
                }
                try {
                    await queueNoteMetaPatch(id, patch as NoteMetaPatch, set, get);
                    finishNoteMutation(id, mutation);
                }
                catch (error) {
                    finishNoteMutation(id, mutation);
                    rollbackNoteMutation(id, mutation, set, get);
                    toastError(error, t("common.action_failed"));
                }
                return;
            }
            for (let attempt = 0; attempt < 4; attempt++) {
                try {
                    const saved = await api.notes.patch(id, { rev, ...patch }, carriesBody ? undefined : { conflictBody: 'summary' });
                    finishNoteMutation(id, mutation);
                    advanceDirtyRevision(id, rev, saved.rev, get);
                    adoptNote(saved, set, get);
                    return;
                }
                catch (err) {
                    if (err instanceof ApiError && err.isOffline && !carriesBody) {
                        set({ online: false, saveStatus: 'offline' });
                        try {
                            await queueNoteMetaPatch(id, patch as NoteMetaPatch, set, get);
                            finishNoteMutation(id, mutation);
                        }
                        catch (queueError) {
                            finishNoteMutation(id, mutation);
                            rollbackNoteMutation(id, mutation, set, get);
                            toastError(queueError, t("common.action_failed"));
                        }
                        return;
                    }
                    const server = err instanceof ApiError && err.isConflict
                        ? (err.details as { server?: Note } | undefined)?.server
                        : undefined;
                    if (server?.id === id && server.rev > rev && attempt < 3 && !carriesBody) {
                        adoptNote(server, set, get);
                        rev = server.rev;
                        continue;
                    }
                    if (server?.id === id && carriesBody) {
                        const localContent = (patch as { content?: string }).content ?? '';
                        finishNoteMutation(id, mutation);
                        if (server.content !== localContent) {
                            const copyId = await get().createNote({
                                title: duplicateNoteTitle(summary.title, LIMITS.titleMaxLength),
                                content: localContent,
                                folderId: summary.folderId,
                                open: false,
                            });
                            if (copyId) {
                                adoptNote(server, set, get);
                                showOfflineRecoveryToast(copyId, true, get);
                                return;
                            }
                        }
                        adoptNote(server, set, get);
                        return;
                    }
                    await recoverNoteMutation(id, mutation, err, set, get);
                    toastError(err, t("common.action_failed"));
                    return;
                }
            }
        });
    },
    async createExcalidrawNote(folderId?: string | null) {
        const settings = useExcalidrawSettingsStore.getState();
        let initialScene = serializeExcalidrawBody(createDefaultExcalidrawScene());
        if (settings.templateFilePath) {
            const templateNote = Object.values(get().notes).find(
                (n) => n.title === settings.templateFilePath || n.id === settings.templateFilePath
            );
            if (templateNote) {
                const templateContent = get().contents[templateNote.id];
                if (templateContent) {
                    initialScene = templateContent;
                }
            }
        }
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const defaultDateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
        const format = settings.drawingFilenameDateFormat || 'YYYY-MM-DD HH.mm.ss';
        const formattedDate = formatDateStamp(now.getTime(), format, 'en-US');
        const dateStr = formattedDate || defaultDateStr;
        const prefix = settings.drawingFilenamePrefix ?? 'Drawing ';
        const ext = settings.useExcalidrawExtension ? '.excalidraw' : '';
        const title = `${prefix}${dateStr}${ext}`;
        let resolvedFolderId: string | null | undefined = folderId ?? undefined;
        if (!resolvedFolderId && settings.folder) {
            const matchedFolder = get().folders.find(
                (f) => f.id === settings.folder || f.name.toLowerCase() === settings.folder.toLowerCase()
            );
            resolvedFolderId = matchedFolder?.id ?? null;
        }
        return get().createNote({
            title,
            content: initialScene,
            folderId: resolvedFolderId,
            open: true,
        });
    },
    async createMindmapNote(folderId?: string | null) {
        const settings = useMindmapSettingsStore.getState();
        let body = createDefaultMindmapDocument(t('preview.mindmap_untitled'));
        if (settings.templateFilePath) {
            const template = Object.values(get().notes).find(
                (n) => n.title === settings.templateFilePath || n.id === settings.templateFilePath
            );
            const templateBody = template ? get().contents[template.id] : undefined;
            // A template that is not a map is a mis-set preference, not a body to write:
            // prose in a `.elixir` file gives the reader a canvas that says nothing.
            if (templateBody && isMindmapDocumentBody(templateBody))
                body = templateBody;
        }
        // The settings state a default, the template states its own, and the more specific
        // statement wins: a template drawn one way should not be re-laid-out just because
        // the reader changed what brand-new files look like.
        const stated = readMindmapDocumentFields(body);
        const written = writeMindmapDocumentFields(body, {
            direction: stated.direction === undefined ? settings.defaultDirection : undefined,
            compact: stated.compact === undefined ? settings.compact : undefined,
        });
        if (written !== null)
            body = written;
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const fallbackDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
        const date = formatDateStamp(now.getTime(), settings.filenameDateFormat || 'YYYY-MM-DD HH.mm.ss', 'en-US') || fallbackDate;
        const title = `${settings.filenamePrefix ?? 'Mindmap '}${date}${settings.useElixirExtension ? MINDMAP_FILE_EXTENSION : ''}`;
        let resolvedFolderId = folderId ?? null;
        if (resolvedFolderId === null && settings.folder) {
            const matched = get().folders.find((f) => f.id === settings.folder || f.name.toLowerCase() === settings.folder.toLowerCase());
            // An unresolvable name stays out of the way: a folderId the folder list has never
            // heard of files the note where nothing can reach it again.
            resolvedFolderId = matched?.id ?? null;
        }
        return get().createNote({
            title,
            content: body,
            folderId: resolvedFolderId,
            open: true,
        });
    },
    async createInkNote(folderId?: string | null) {
        const settings = useInkSettingsStore.getState();
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const fallbackDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
        const date = formatDateStamp(now.getTime(), settings.filenameDateFormat || 'YYYY-MM-DD HH.mm.ss', 'en-US') || fallbackDate;
        const baseTitle = `${settings.filenamePrefix ?? 'Ink '}${date}${settings.useInkExtension ? '.ink' : ''}`;
        const title = uniqueInkTitle(baseTitle, Object.values(get().notes).map((note) => note.title));
        let resolvedFolderId = folderId ?? null;
        if (resolvedFolderId === null && settings.folder) {
            const matched = get().folders.find((folder) => folder.id === settings.folder || folder.name.toLowerCase() === settings.folder.toLowerCase());
            // An unresolvable name stays out of the way: a folder id the folder list has never
            // heard of files the note where nothing can reach it again.
            resolvedFolderId = matched?.id ?? null;
        }
        return get().createNote({
            title,
            content: createEmptyInkDocument(),
            folderId: resolvedFolderId,
            open: true,
        });
    },
    async deleteNote(id) {
        if (!requireOnlineMutation(get)) return;
        commitPendingSummaryDerivation(id);
        const before = get().notes[id];
        if (!before)
            return;
        const workspaceBefore = captureWorkspaceState();
        const wasOpen = workspaceContainsNote(id);
        const deletedAt = Date.now();
        const mutation = beginNoteMutation(id, { deletedAt, updatedAt: deletedAt }, set, get);
        if (!mutation)
            return;
        if (wasOpen)
            useUi.getState().removeWorkspaceNote(id);
        await runNoteMutation(id, () => {
            finishNoteMutation(id, mutation);
            rollbackNoteMutation(id, mutation, set, get);
            if (wasOpen)
                restoreWorkspaceState(workspaceBefore);
        }, t("common.delete_failed"), async () => {
            if (!(await saveDirtyBeforeDestructiveMutation(id, set, get))) {
                finishNoteMutation(id, mutation);
                rollbackNoteMutation(id, mutation, set, get);
                if (wasOpen && get().notes[id])
                    restoreWorkspaceState(workspaceBefore);
                useUi.getState().toast({
                    title: t("notes.deletion_was_canceled_because_the_note_body_is_not_safely_synced"),
                    tone: 'warning',
                });
                return;
            }
            try {
                const removed = await api.notes.remove(id);
                finishNoteMutation(id, mutation);
                adoptNote(removed, set, get);
                useUi.getState().toast({
                    title: t("notes.moved_to_trash"),
                    action: {
                        label: t("common.undo"),
                        run: () => void get().restoreNote(id),
                    },
                });
            }
            catch (err) {
                await recoverNoteMutation(id, mutation, err, set, get);
                if (wasOpen && get().notes[id]?.deletedAt === null)
                    restoreWorkspaceState(workspaceBefore);
                toastError(err, t("common.delete_failed"));
            }
        });
    },
    async restoreNote(id) {
        if (!requireOnlineMutation(get)) return;
        const mutation = beginNoteMutation(id, { deletedAt: null }, set, get);
        if (!mutation)
            return;
        await runNoteMutation(id, () => {
            finishNoteMutation(id, mutation);
            rollbackNoteMutation(id, mutation, set, get);
        }, t("common.restore_failed"), async () => {
            try {
                const note = await api.notes.restore(id);
                finishNoteMutation(id, mutation);
                adoptNote(note, set, get);
                useUi.getState().toast({ title: t("notes.restored"), tone: 'success' });
            }
            catch (err) {
                await recoverNoteMutation(id, mutation, err, set, get);
                toastError(err, t("common.restore_failed"));
            }
        });
    },
    async restoreVersion(id, versionId, content, title) {
        if (!requireOnlineMutation(get)) return false;
        commitPendingSummaryDerivation(id);
        const before = get().notes[id];
        if (!before || !hasOwnContent(get().contents, id))
            return false;
        const beforeContent = get().contents[id]!;
        const updatedAt = Math.max(Date.now(), before.updatedAt + 1);
        const { words, chars } = countText(content);
        const optimistic: NoteSummary = {
            ...before,
            ...(title !== undefined ? { title: title.slice(0, LIMITS.titleMaxLength) } : {}),
            excerpt: deriveExcerpt(content),
            tags: extractTags(content),
            wordCount: words,
            charCount: chars,
            updatedAt,
        };
        set((state) => ({
            notes: { ...state.notes, [id]: optimistic },
            contents: withContentsEntry(state.contents, id, content),
        }));
        scheduleShellSave(get);
        void localDb.setContent(id, { content, rev: before.rev, updatedAt });
        const restored = await runNoteMutation(id, () => {
            restoreVersionSnapshot(id, optimistic, before, content, beforeContent, set, get);
        }, t("common.restore_failed"), async () => {
            if (!(await saveDirtyBeforeDestructiveMutation(id, set, get))) {
                restoreVersionSnapshot(id, optimistic, before, content, beforeContent, set, get);
                return false;
            }
            try {
                const saved = await api.notes.restoreVersion(id, versionId);
                adoptNote(saved, set, get);
                useUi.getState().toast({ title: t("workspace.restored_to_selected_version"), tone: 'success' });
                return true;
            }
            catch (err) {
                restoreVersionSnapshot(id, optimistic, before, content, beforeContent, set, get);
                toastError(err, t("common.restore_failed"));
                return false;
            }
        });
        return restored ?? false;
    },
    /**
     * Wrap one bare mention of `targetId`'s title in a link inside `sourceId`.
     *
     * The source note can be open with keystrokes still in flight, so the write waits for
     * those to reach the server first: a save queued behind us would land on the pre-link
     * text and undo the click, and `adoptNote` below deliberately ignores the server copy
     * while that note is still dirty. Whichever way it goes the reader is told, because
     * the row they clicked may no longer mean what it said.
     */
    async linkMention(targetId, sourceId) {
        try {
            if (!(await saveDirtyBeforeDestructiveMutation(sourceId, set, get))) {
                useUi.getState().toast({ title: t("workspace.mention_link_failed"), tone: 'danger' });
                return 'error';
            }
            return await enqueueNoteWrite(sourceId, async () => {
                let result: Awaited<ReturnType<typeof api.notes.linkMention>>;
                try {
                    result = await api.notes.linkMention(targetId, sourceId);
                }
                catch (err) {
                    toastError(err, t("workspace.mention_link_failed"));
                    return 'error';
                }
                if (result.status === 'no-mention') {
                    useUi.getState().toast({ title: t("workspace.mention_is_gone") });
                    return 'none';
                }
                adoptNote(result.note, set, get);
                useUi.getState().toast({ title: t("workspace.mention_linked"), tone: 'success' });
                return 'linked';
            });
        }
        catch (err) {
            toastError(err, t("workspace.mention_link_failed"));
            return 'error';
        }
    },
    /**
     * Rewrite the body of a note the reader is not looking at.
     *
     * A query result's checkbox stands for a line in another note, so the write has to land without
     * touching the workspace: `openNote` would bind that note to a pane, and `editContent` refuses a body
     * the store has never held. The note is therefore read again from the server inside the same queued
     * write, which is what makes the transform see the text as it now is rather than as an index cache
     * copy said it was; the caller's transform returning null is the refusal, and nothing is sent.
     */
    async editRemoteContent(id, transform) {
        if (get().notes[id]?.isEncrypted)
            return { status: 'conflict' };
        if (!get().online)
            return { status: 'offline' };
        try {
            if (!(await saveDirtyBeforeDestructiveMutation(id, set, get))) {
                // The note still has local edits the outbox could not flush; writing against the
                // server copy now would race them, so report the failure instead of "missing".
                if (!get().online)
                    return { status: 'offline' };
                return { status: 'error', message: t("notes.remote_edit_not_synced") };
            }
            return await enqueueNoteWrite(id, async (): Promise<RemoteEditResult> => {
                let current: Note;
                try {
                    current = await api.notes.get(id);
                }
                catch (err) {
                    if (err instanceof ApiError && err.status === 404)
                        return { status: 'missing' };
                    if (err instanceof ApiError && err.isOffline)
                        return { status: 'offline' };
                    if (err instanceof ApiError && err.status === 409)
                        return { status: 'conflict', server: (err.details as { server?: NoteSummary } | undefined)?.server };
                    console.warn('[inkstone] Remote note read failed before edit:', id, err);
                    return { status: 'error', message: err instanceof Error ? err.message : String(err) };
                }
                const next = transform(current.content ?? '');
                if (next === null)
                    return { status: 'conflict' };
                if (next === current.content)
                    return { status: 'written' };
                try {
                    const saved = await api.notes.patch(id, { rev: current.rev, content: next });
                    adoptNote(saved, set, get);
                    return { status: 'written' };
                }
                catch (err) {
                    if (err instanceof ApiError && err.status === 409)
                        return { status: 'conflict', server: (err.details as { server?: NoteSummary } | undefined)?.server };
                    if (err instanceof ApiError && err.isOffline)
                        return { status: 'offline' };
                    if (err instanceof ApiError && err.status === 404)
                        return { status: 'missing' };
                    console.warn('[inkstone] Remote note save failed:', id, err);
                    return { status: 'error', message: err instanceof Error ? err.message : String(err) };
                }
            });
        }
        catch (err) {
            if (err instanceof ApiError && err.isOffline)
                return { status: 'offline' };
            console.warn('[inkstone] Remote edit of note failed before writing:', id, err);
            return { status: 'error', message: err instanceof Error ? err.message : String(err) };
        }
    },
    async purgeNote(id) {
        if (!requireOnlineMutation(get)) return;
        const before = get().notes[id];
        if (!before)
            return;
        const hadContent = hasOwnContent(get().contents, id);
        const beforeContent = get().contents[id];
        const workspaceBefore = captureWorkspaceState();
        const wasOpen = workspaceContainsNote(id);
        markNotesOptimisticallyPurged([id], set, get);
        await runNoteMutation(id, () => {
            restoreOptimisticallyPurgedNotes([{ note: before, content: beforeContent, hadContent }], set, get);
            if (wasOpen)
                restoreWorkspaceState(workspaceBefore);
        }, t("notes.permanent_deletion_failed"), async () => {
            if (!(await saveDirtyBeforeDestructiveMutation(id, set, get))) {
                restoreOptimisticallyPurgedNotes([{ note: before, content: beforeContent, hadContent }], set, get);
                if (wasOpen)
                    restoreWorkspaceState(workspaceBefore);
                useUi.getState().toast({
                    title: t("notes.permanent_deletion_was_canceled_because_the_note_body_is_not_safely_sync"),
                    tone: 'warning',
                });
                return;
            }
            try {
                const result = await api.notes.purge(id);
                discardNoteRuntimeState(id, result.cursor);
                set((s) => {
                    const notes = { ...s.notes };
                    const contents = { ...s.contents };
                    delete notes[id];
                    delete contents[id];
                    return { notes, contents };
                });
                scheduleShellSave(get);
                void localDb.dropContent(id);
            }
            catch (err) {
                restoreOptimisticallyPurgedNotes([{ note: before, content: beforeContent, hadContent }], set, get);
                if (wasOpen)
                    restoreWorkspaceState(workspaceBefore);
                toastError(err, t("notes.permanent_deletion_failed"));
            }
        });
    },
    async emptyTrash() {
        if (!requireOnlineMutation(get)) return null;
        const snapshots = Object.values(get().notes)
            .filter((note) => note.deletedAt !== null)
            .map((note) => ({
            note,
            content: get().contents[note.id],
            hadContent: hasOwnContent(get().contents, note.id),
        }));
        if (!snapshots.length)
            return 0;
        const workspaceBefore = captureWorkspaceState();
        const ids = snapshots.map((snapshot) => snapshot.note.id);
        markNotesOptimisticallyPurged(ids, set, get);
        try {
            await get().flush({ immediate: true });
        } catch {
            restoreOptimisticallyPurgedNotes(snapshots, set, get);
            restoreWorkspaceState(workspaceBefore);
            toastError(new Error(t("notes.permanent_deletion_was_canceled_because_the_note_body_is_not_safely_sync")), t("common.action_failed"));
            return null;
        }
        let remaining: Awaited<ReturnType<typeof localDb.getOutbox>>;
        try {
            remaining = await localDb.getOutbox();
        }
        catch (err) {
            restoreOptimisticallyPurgedNotes(snapshots, set, get);
            restoreWorkspaceState(workspaceBefore);
            toastError(err, t("notes.clearing_failed"));
            return null;
        }
        if (remaining.some((item) => item.entity === 'note' && ids.includes(item.entityId))) {
            restoreOptimisticallyPurgedNotes(snapshots, set, get);
            restoreWorkspaceState(workspaceBefore);
            useUi.getState().toast({
                title: t("notes.permanent_deletion_was_canceled_because_the_note_body_is_not_safely_sync"),
                tone: 'warning',
            });
            return null;
        }
        // The server empties the trash in bounded batches against a cutoff frozen on the first request
        // and reports which ids actually left. Each batch reconciles only those local snapshots;
        // anything still pending stays restorable if a later request fails or the budget runs out.
        const pending = new Map(snapshots.map((snapshot) => [snapshot.note.id, snapshot]));
        let purged = 0;
        try {
            const confirmDeleted = (deletedIds: string[]): number => {
                let confirmed = 0;
                for (const id of deletedIds) {
                    if (!pending.delete(id))
                        continue;
                    confirmed++;
                    discardNoteRuntimeState(id);
                    void localDb.dropContent(id);
                }
                return confirmed;
            };
            let hasMore = true;
            let cutoff: number | undefined;
            let cursor: string | undefined;
            let remaining = pending.size;
            for (let request = 0; hasMore && request < EMPTY_TRASH_MAX_REQUESTS; request++) {
                const result = await api.notes.emptyTrash({
                    maxBatches: EMPTY_TRASH_BATCHES_PER_REQUEST,
                    ...(cutoff === undefined ? {} : { cutoff }),
                    ...(cursor === undefined ? {} : { cursor }),
                });
                cutoff = result.cutoff ?? cutoff;
                cursor = result.cursor ?? undefined;
                purged += result.purged;
                confirmDeleted(result.purgedIds ?? []);
                remaining = result.remaining ?? pending.size;
                hasMore = result.hasMore === true;
            }
            if (!hasMore) {
                // The frozen scope (deleted_at <= cutoff) is fully processed. A local snapshot inside it
                // that was not reported as purged was already gone on the server; one trashed after the
                // cutoff was never in scope and belongs back in the local trash view.
                for (const [id, snapshot] of [...pending]) {
                    if (snapshot.note.deletedAt !== null && cutoff !== undefined && snapshot.note.deletedAt <= cutoff) {
                        pending.delete(id);
                        discardNoteRuntimeState(id);
                        void localDb.dropContent(id);
                    }
                }
            }
            const left = [...pending.values()];
            if (left.length)
                restoreOptimisticallyPurgedNotes(left, set, get);
            if (hasMore) {
                const remainingCount = Math.max(remaining, left.length);
                if (remainingCount > 0) {
                    useUi.getState().toast({
                        title: t("notes.trash_partially_emptied", { value0: purged, value1: remainingCount }),
                        tone: 'warning',
                    });
                }
            }
            if (left.length)
                restoreWorkspaceState(workspaceBefore);
            void get().pull().catch(() => { });
            return purged;
        }
        catch (err) {
            const left = [...pending.values()];
            if (left.length) {
                restoreOptimisticallyPurgedNotes(left, set, get);
                restoreWorkspaceState(workspaceBefore);
            }
            if (purged > 0)
                toastError(new Error(t("notes.trash_partially_emptied", { value0: purged, value1: left.length })), t("notes.clearing_failed"));
            else
                toastError(err, t("notes.clearing_failed"));
            return null;
        }
    },
    async duplicateNote(id) {
        const source = get().notes[id];
        if (!source)
            return;
        const copyId = newLocalEntityId();
        const now = Date.now();
        const hasContent = hasOwnContent(get().contents, id);
        const optimistic: NoteSummary = {
            ...source,
            id: copyId,
            title: duplicateNoteTitle(source.title, LIMITS.titleMaxLength),
            isPinned: false,
            isStarred: false,
            rev: 1,
            position: now,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
        };
        set((state) => ({
            notes: { ...state.notes, [copyId]: optimistic },
            contents: hasContent ? { ...state.contents, [copyId]: state.contents[id]! } : state.contents,
        }));
        scheduleShellSave(get);
        if (hasContent) {
            void localDb.setContent(copyId, {
                content: get().contents[id]!,
                rev: 1,
                updatedAt: now,
            });
            useUi.getState().setActiveNote(copyId);
        }
        const request = enqueueNoteWrite(id, async () => {
            if (!(await saveDirtyBeforeDestructiveMutation(id, set, get))) {
                throw new Error(t("notes.the_note_body_is_not_safely_synced_so_a_complete_copy_cannot_be_created"));
            }
            return api.notes.duplicate(id, { id: copyId });
        });
        pendingNoteCreates.set(copyId, request);
        try {
            const note = await request;
            adoptNote(note, set, get);
            useUi.getState().setActiveNote(note.id);
        }
        catch (err) {
            if (!dirty.has(copyId)) {
                set((state) => {
                    const notes = { ...state.notes };
                    const contents = { ...state.contents };
                    delete notes[copyId];
                    delete contents[copyId];
                    return { notes, contents };
                });
                void localDb.dropContent(copyId);
                if (useUi.getState().activeNoteId === copyId)
                    useUi.getState().setActiveNote(id);
                scheduleShellSave(get);
            }
            toastError(err, t("notes.failed_to_create_copy"));
        }
        finally {
            if (pendingNoteCreates.get(copyId) === request)
                pendingNoteCreates.delete(copyId);
        }
    },
    async mergeNotes(targetId, sourceIds) {
        if (!requireOnlineMutation(get)) return 0;
        const target = get().notes[targetId];
        const uniqueSources = [...new Set(sourceIds)].filter((id) => id !== targetId);
        if (!target || target.isEncrypted || target.deletedAt || !uniqueSources.length || uniqueSources.length > LIMITS.noteMergeSourcesMax)
            return 0;
        const sources = uniqueSources.map((id) => get().notes[id]);
        if (sources.some((note) => !note || note.isEncrypted || note.deletedAt)) return 0;
        await get().flush();
        const queued = await localDb.getOutbox();
        if (queued.some((item) => item.entity === 'note' && (item.entityId === targetId || uniqueSources.includes(item.entityId))))
            throw new Error(t('notes.merge_unsynced'));
        // flush() saved any dirty body through the outbox and adopted the server's new revision,
        // so the snapshots read before it are stale: requesting the merge with those revisions
        // would fail every time a merged note had just been typed into. Re-read what the store
        // holds now and serialize behind any write still queued for the target.
        const freshTarget = get().notes[targetId];
        const freshSources: NoteSummary[] = [];
        if (!freshTarget || freshTarget.isEncrypted || freshTarget.deletedAt)
            return 0;
        for (const id of uniqueSources) {
            const fresh = get().notes[id];
            if (!fresh || fresh.isEncrypted || fresh.deletedAt)
                return 0;
            freshSources.push(fresh);
        }
        for (const id of [targetId, ...uniqueSources]) commitPendingSummaryDerivation(id);
        const result = await enqueueNoteWrite(targetId, () => api.notes.merge(targetId, {
            rev: freshTarget.rev,
            sources: freshSources.map((fresh) => ({ id: fresh.id, rev: fresh.rev })),
        }));
        adoptNote(result.note, set, get);
        set((state) => {
            const notes = { ...state.notes };
            const contents = { ...state.contents };
            for (const id of uniqueSources) {
                delete notes[id];
                delete contents[id];
                dirty.delete(id);
                offlineCreates.delete(id);
                useUi.getState().removeWorkspaceNote(id);
            }
            return { notes, contents };
        });
        await Promise.all(uniqueSources.flatMap((id) => [localDb.dropContent(id), localDb.dropOmnisearchBodies([id])]));
        useUi.getState().setSelected([targetId]);
        useUi.getState().setActiveNote(targetId);
        scheduleShellSave(get);
        return result.merged;
    },
    };
}