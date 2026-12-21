import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Folder, NoteSummary } from '@shared/types';
import { ORGANIZER_COLORS, organizerColorLabel } from '@shared/organizer-colors';
import { initI18n, t } from '../../lib/i18n';
import { getInboxFolderId, setInboxFolderId } from '../../lib/folder-prefs';
import { useNotes } from '../../store/notes';
import { useUi } from '../../store/ui';
import { ConfirmHost } from '../../components/overlay';
import { ManageFoldersPanel } from './ManageFoldersPanel';

const parent: Folder = { id: 'p', parentId: null, name: 'Alpha', icon: null, color: null, position: 0, createdAt: 1, updatedAt: 1 };
const child: Folder = { id: 'c', parentId: 'p', name: 'Beta', icon: null, color: null, position: 1, createdAt: 2, updatedAt: 2 };
const leaf: Folder = { id: 'e', parentId: null, name: 'Gamma', icon: null, color: null, position: 2, createdAt: 3, updatedAt: 3 };

function note(id: string, folderId: string | null): NoteSummary {
    return {
        id, title: `Note ${id}`, excerpt: '', folderId, tags: [], isPinned: false, isStarred: false,
        isArchived: false, wordCount: 0, charCount: 0, rev: 1, position: 0, createdAt: 1, updatedAt: 1, deletedAt: null,
    };
}

const originalUi = useUi.getState();
const originalNotes = useNotes.getState();
let root: Root;
let container: HTMLDivElement;
let close = vi.fn();

const controls = (scope: ParentNode) => [...scope.querySelectorAll<HTMLButtonElement>('button')];
const byLabel = (scope: ParentNode, label: string) => {
    const found = controls(scope).find((element) => element.textContent?.trim() === label || element.getAttribute('aria-label') === label);
    if (!found)
        throw new Error(`missing control ${label}`);
    return found;
};
const row = (scope: ParentNode, marker: string) => {
    const found = [...scope.querySelectorAll<HTMLElement>('li')].find((element) => element.textContent?.includes(marker));
    if (!found)
        throw new Error(`missing row ${marker}`);
    return found;
};
const click = async (element: HTMLElement) => {
    expect(element).toBeTruthy();
    await act(() => element.click());
};
const type = async (field: HTMLInputElement, value: string) => {
    await act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
};
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;

async function openPanel() {
    await act(() => root.render(createElement(Fragment, null,
        createElement(ConfirmHost),
        createElement(ManageFoldersPanel, { onClose: close }))));
    // The dialog places its opening focus on the next animation frame; clicking before that frame runs
    // would hand the caret back to the dialog's initial target and blur the field we just opened.
    await act(async () => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    return panelDialog();
}

const panelDialog = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')]
    .find((element) => element.textContent?.includes(t('folders.manage_description')))!;
const confirmDialog = () => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].filter((element) => element !== panelDialog()).at(-1);
    if (!found)
        throw new Error('missing confirm dialog');
    return found;
};

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    await initI18n();
    close.mockReset();
    setInboxFolderId(null);
    useUi.setState({ ...originalUi, panel: 'folders', toasts: [] });
    useNotes.setState({
        ...originalNotes,
        folders: [parent, child, leaf],
        notes: { a: note('a', 'p'), b: note('b', 'c'), c: note('c', 'c') },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    useUi.setState(originalUi, true);
    useNotes.setState(originalNotes, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('manage folders panel', () => {
    it('lists every folder with its path and direct note count', async () => {
        const scope = await openPanel();
        expect(scope.textContent).toContain('Alpha');
        expect(row(scope, 'Alpha / Beta').textContent).toContain(t('folders.notes_count', { value0: 2 }));
        expect(row(scope, 'Gamma').textContent).toContain(t('folders.notes_count', { value0: 0 }));
    });

    it('filters the list by path', async () => {
        const scope = await openPanel();
        await type(scope.querySelector<HTMLInputElement>('input')!, 'beta');
        expect(scope.querySelectorAll('li')).toHaveLength(1);
        expect(scope.textContent).toContain('Alpha / Beta');
        expect(scope.textContent).not.toContain('Gamma');
    });

    it('creates a folder from the inline form', async () => {
        const createFolder = vi.fn(() => 'new');
        useNotes.setState({ createFolder });
        const scope = await openPanel();
        await click(byLabel(scope, t('common.new_folder')));
        const draft = dialog().querySelector<HTMLInputElement>('form input')!;
        await type(draft, 'Reports');
        await click(dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!);
        expect(createFolder).toHaveBeenCalledWith({ name: 'Reports' });
        expect(dialog().querySelector('form input')).toBeNull();
    });

    it('renames a folder through the inline field', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ patchFolder });
        const scope = await openPanel();
        const target = row(scope, 'Gamma');
        await click(byLabel(target, t('sidebar.rename')));
        const field = target.querySelector<HTMLInputElement>('input')!;
        expect(field.value).toBe('Gamma');
        await type(field, 'Renamed');
        await act(() => field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
        expect(patchFolder).toHaveBeenCalledWith('e', { name: 'Renamed' });
    });

    it('recolors a folder from the inline palette', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ patchFolder });
        const scope = await openPanel();
        await click(byLabel(row(scope, 'Alpha'), t('folders.color')));
        await click(byLabel(row(dialog(), 'Alpha'), t('color.emerald')));
        const emerald = ORGANIZER_COLORS.find((value) => organizerColorLabel(value, t) === t('color.emerald'));
        expect(emerald).toBeTruthy();
        expect(patchFolder).toHaveBeenCalledWith('p', { color: emerald });
        expect(row(dialog(), 'Alpha').querySelector(`button[aria-label="${t('folders.no_color')}"]`)).toBeNull();
    });

    it('narrows the inline icon picker to a search and closes on the pick', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ patchFolder });
        const scope = await openPanel();
        await click(byLabel(row(scope, 'Alpha'), t('folders.icon')));
        const field = row(dialog(), 'Alpha').querySelector<HTMLInputElement>('input')!;
        await type(field, 'rocket');
        expect(patchFolder).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(row(dialog(), 'Alpha').textContent).toContain('🚀'), { timeout: 5000 });
        await click(byLabel(row(dialog(), 'Alpha'), '🚀'));
        expect(patchFolder).toHaveBeenCalledExactlyOnceWith('p', { icon: '🚀' });
        expect(row(dialog(), 'Alpha').querySelector('input')).toBeNull();
    });

    it('toggles the inbox folder and reports it', async () => {
        const scope = await openPanel();
        await click(byLabel(row(scope, 'Alpha'), t('folders.set_as_inbox')));
        expect(getInboxFolderId()).toBe('p');
        expect(useUi.getState().toasts.at(-1)?.title).toBe(t('folders.inbox_set_toast', { value0: 'Alpha' }));
        await click(byLabel(row(dialog(), 'Alpha'), t('folders.unset_inbox')));
        expect(getInboxFolderId()).toBeNull();
    });

    it('opens a folder and closes the panel', async () => {
        const scope = await openPanel();
        await click(row(scope, 'Alpha / Beta').querySelector<HTMLButtonElement>('button')!);
        expect(useUi.getState()).toMatchObject({ view: 'folder', folderId: 'c' });
        expect(close).toHaveBeenCalled();
    });

    it('cleans only leaf folders without notes after confirmation', async () => {
        const deleteFolder = vi.fn(() => true);
        useNotes.setState({ deleteFolder });
        const scope = await openPanel();
        await click(byLabel(scope, t('folders.clean_empty_value0', { value0: 1 })));
        const asked = confirmDialog();
        expect(asked.textContent).toContain(t('folders.clean_empty_confirm_value0', { value0: 1 }));
        await click(byLabel(asked, t('common.delete')));
        expect(deleteFolder).toHaveBeenCalledExactlyOnceWith('e');
        expect(useUi.getState().toasts.at(-1)?.title).toBe(t('folders.clean_empty_success', { value0: 1 }));
    });

    it('keeps the clean-up button inert when nothing is empty', async () => {
        useNotes.setState({ folders: [parent], notes: { a: note('a', 'p') } });
        const scope = await openPanel();
        expect(byLabel(scope, t('folders.clean_empty_value0', { value0: 0 })).disabled).toBe(true);
    });

    it('refuses the clean-up when the confirmation is declined', async () => {
        const deleteFolder = vi.fn(() => true);
        useNotes.setState({ folders: [leaf], notes: {}, deleteFolder });
        const scope = await openPanel();
        await click(byLabel(scope, t('folders.clean_empty_value0', { value0: 1 })));
        await click(byLabel(confirmDialog(), t('common.cancel')));
        expect(deleteFolder).not.toHaveBeenCalled();
    });

    it('unsets the inbox again when the same row is toggled', async () => {
        setInboxFolderId('p');
        const scope = await openPanel();
        await click(byLabel(row(scope, 'Alpha'), t('folders.unset_inbox')));
        expect(getInboxFolderId()).toBeNull();
    });

    it('disables folder mutations while offline and keeps the local inbox toggle usable', async () => {
        const patchFolder = vi.fn(() => true);
        const deleteFolder = vi.fn(() => true);
        useNotes.setState({ online: false, patchFolder, deleteFolder });
        const scope = await openPanel();
        expect(byLabel(scope, t('common.new_folder')).disabled).toBe(true);
        expect(byLabel(scope, t('folders.clean_empty_value0', { value0: 1 })).disabled).toBe(true);
        const alpha = row(scope, 'Alpha');
        expect(byLabel(alpha, t('folders.color')).disabled).toBe(true);
        expect(byLabel(alpha, t('folders.icon')).disabled).toBe(true);
        expect(byLabel(alpha, t('sidebar.rename')).disabled).toBe(true);
        expect(byLabel(alpha, t('sidebar.delete_folder')).disabled).toBe(true);
        expect(byLabel(alpha, t('folders.set_as_inbox')).disabled).toBe(false);
        await click(byLabel(alpha, t('sidebar.delete_folder')));
        expect(deleteFolder).not.toHaveBeenCalled();
        expect(patchFolder).not.toHaveBeenCalled();
    });
});
