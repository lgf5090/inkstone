import type { NotesState, SetNotesState } from './notes-types';
import { t } from '../lib/i18n';
import { useExcalidrawSettingsStore } from './excalidraw-settings-store';
import { useMindmapSettingsStore } from './mindmap-settings-store';
import { useInkSettingsStore } from './ink-settings-store';
import { buildExcalidrawNoteDraft, buildInkNoteDraft, buildMindmapNoteDraft, type NoteTypeFactoryContext } from './note-type-factories';

/**
 * Creating the three special note types. The methods stay on the notes store so callers keep one
 * entry point; the document building itself lives in `note-type-factories`, and the settings
 * stores live alongside the rest of the app state rather than in feature folders.
 */
export function createNotesSpecialSlice(_set: SetNotesState, get: () => NotesState): Pick<NotesState, 'createExcalidrawNote' | 'createMindmapNote' | 'createInkNote'> {
    const context = (): NoteTypeFactoryContext => ({
        notes: get().notes,
        contents: get().contents,
        folders: get().folders,
        untitledMindmap: t('preview.mindmap_untitled'),
    });
    return {
        async createExcalidrawNote(folderId?: string | null) {
            return get().createNote(buildExcalidrawNoteDraft(useExcalidrawSettingsStore.getState(), context(), folderId));
        },
        async createMindmapNote(folderId?: string | null) {
            return get().createNote(buildMindmapNoteDraft(useMindmapSettingsStore.getState(), context(), folderId));
        },
        async createInkNote(folderId?: string | null) {
            return get().createNote(buildInkNoteDraft(useInkSettingsStore.getState(), context(), folderId));
        },
    };
}