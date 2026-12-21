/** Coordinates the note cache, offline write-ahead log, optimistic updates, and server synchronization. */
import type { Folder } from '@shared/types';
import { api } from '../lib/api';
export { flushLocalDbWrites } from './notes-cache';
import { clearInboxFolderIfDeleted } from '../lib/folder-prefs';
import { applyOptimisticFolderPatch, availableLocalFolderName, insertionPositionForFolders, removeFolderAndPromoteChildren } from './notes-folders';
import { reconcileList } from './notes-sync-utils';
import { folderEqual, tagEqual } from './notes-helpers';
import { t } from "../lib/i18n";
import { newLocalEntityId } from './notes-outbox';

import type { NotesState, SetNotesState } from './notes-types';
import { bumpFolderStateGeneration, bumpTagStateGeneration, currentFolderRefreshSequence, currentFolderStateGeneration, currentTagRefreshSequence, currentTagStateGeneration, nextFolderRefreshSequence, nextTagRefreshSequence, reconcileFolderUi, requireOnlineMutation, scheduleShellSave, toastError } from './notes-runtime-state';
import { applyPendingFolderMutations, beginFolderMutation, beginNoteMutations, commitFolderMutation, enqueueFolderWrite, finishFolderMutation, finishNoteMutation, rollbackFolderMutation, rollbackNoteMutation } from './notes-mutation-runtime';
export function createNotesFolderSlice(set: SetNotesState, get: () => NotesState): Pick<NotesState, 'createFolder' | 'patchFolder' | 'deleteFolder' | 'refreshFolders' | 'refreshTags'> {
    return {
    createFolder(input) {
        if (!requireOnlineMutation(get)) return null;
        const parentId = input?.parentId ?? null;
        const current = get().folders;
        if (parentId && !current.some((folder) => folder.id === parentId))
            return null;
        const id = newLocalEntityId();
        const now = Date.now();
        const name = availableLocalFolderName(current, parentId, input?.name?.trim() || t("common.new_folder"));
        const folder: Folder = {
            id,
            parentId,
            name,
            icon: input?.icon ?? null,
            color: input?.color ?? null,
            position: insertionPositionForFolders(current, id, parentId, null),
            createdAt: now,
            updatedAt: now,
            noteCount: 0,
        };
        const mutation = beginFolderMutation(id, false, (folders) => folders.some((item) => item.id === id) ? folders : [...folders, folder], set, get);
        void enqueueFolderWrite(id, () => api.folders.create({
            id,
            name,
            parentId,
            icon: folder.icon,
            ...(folder.color ? { color: folder.color } : {}),
        })).then((saved) => {
            commitFolderMutation(mutation, saved, set, get);
        }).catch((err) => {
            rollbackFolderMutation(mutation, set, get);
            toastError(err, t("sidebar.failed_to_create_folder"));
        });
        return id;
    },
    patchFolder(id, patch) {
        if (!requireOnlineMutation(get)) return false;
        const current = get().folders.find((folder) => folder.id === id);
        if (!current)
            return false;
        const normalized = {
            ...patch,
            ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
        };
        if (normalized.name === '' || normalized.parentId === id)
            return false;
        const mutation = beginFolderMutation(id, false, (folders) => applyOptimisticFolderPatch(folders, id, normalized), set, get);
        void enqueueFolderWrite(id, () => api.folders.patch(id, normalized)).then((saved) => {
            commitFolderMutation(mutation, saved, set, get);
        }).catch((err) => {
            rollbackFolderMutation(mutation, set, get);
            toastError(err, normalized.name !== undefined ? t("sidebar.rename_failed") : t("sidebar.move_failed"));
        });
        return true;
    },
    deleteFolder(id) {
        if (!requireOnlineMutation(get)) return false;
        const folder = get().folders.find((item) => item.id === id);
        if (!folder)
            return false;
        const movedAt = Date.now();
        const noteMutations = beginNoteMutations(Object.values(get().notes)
            .filter((note) => note.folderId === id)
            .map((note) => ({ id: note.id, patch: { folderId: folder.parentId, updatedAt: movedAt } })), set, get);
        const mutation = beginFolderMutation(id, true, (folders) => removeFolderAndPromoteChildren(folders, id), set, get);
        reconcileFolderUi(get().folders);
        void enqueueFolderWrite(id, () => api.folders.remove(id, 'move-up')).then(() => {
            clearInboxFolderIfDeleted(id);
            finishFolderMutation(mutation);
            for (const [noteId, noteMutation] of noteMutations)
                finishNoteMutation(noteId, noteMutation);
            scheduleShellSave(get);
            void get().pull().catch(() => { });
        }).catch((err) => {
            rollbackFolderMutation(mutation, set, get);
            for (const [noteId, noteMutation] of noteMutations) {
                finishNoteMutation(noteId, noteMutation);
                rollbackNoteMutation(noteId, noteMutation, set, get);
            }
            toastError(err, t("common.delete_failed"));
        });
        return true;
    },
    async refreshFolders() {
        const sequence = nextFolderRefreshSequence();
        const generation = currentFolderStateGeneration();
        try {
            const { folders } = await api.folders.list();
            let changed = false;
            set((state) => {
                if (sequence !== currentFolderRefreshSequence() || generation !== currentFolderStateGeneration())
                    return state;
                const next = applyPendingFolderMutations(reconcileList(state.folders, folders, folderEqual));
                if (next === state.folders)
                    return state;
                bumpFolderStateGeneration();
                changed = true;
                return { folders: next };
            });
            if (changed)
                scheduleShellSave(get);
            reconcileFolderUi(get().folders);
        }
        catch (error) {
            // Best effort: the sidebar keeps the folders it already has, and the next pull reconciles it.
            console.warn('[notes] folder refresh failed; using the cached list', error);
        }
    },
    async refreshTags() {
        const sequence = nextTagRefreshSequence();
        const generation = currentTagStateGeneration();
        try {
            const { tags } = await api.tags.list();
            let changed = false;
            set((state) => {
                if (sequence !== currentTagRefreshSequence() || generation !== currentTagStateGeneration())
                    return state;
                const next = reconcileList(state.tags, tags, tagEqual);
                if (next === state.tags)
                    return state;
                bumpTagStateGeneration();
                changed = true;
                return { tags: next };
            });
            if (changed)
                scheduleShellSave(get);
        }
        catch (error) {
            throw error;
        }
    },
    };
}