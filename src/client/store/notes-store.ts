import { create } from 'zustand';
import type { NotesState } from './notes-types';
import { createNotesSyncSlice } from './notes-sync-slice';
import { createNotesOutboxSlice } from './notes-outbox-slice';
import { createNotesMutationSlice } from './notes-mutation-slice';
import { createNotesSpecialSlice } from './notes-special-slice';
import { createNotesTrashSlice } from './notes-trash-slice';
import { createNotesFolderSlice } from './notes-folder-slice';

export const useNotes = create<NotesState>((set, get) => ({
    notes: {},
    contents: {},
    noteLoadErrors: {},
    folders: [],
    tags: [],
    cursor: 0,
    hydrated: false,
    loading: false,
    loadError: null,
    saveStatus: 'idle',
    lastSavedAt: 0,
    pendingCount: 0,
    failedOutbox: [],
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
    ...createNotesSyncSlice(set, get),
    ...createNotesOutboxSlice(set, get),
    ...createNotesMutationSlice(set, get),
    ...createNotesSpecialSlice(set, get),
    ...createNotesTrashSlice(set, get),
    ...createNotesFolderSlice(set, get),
}));