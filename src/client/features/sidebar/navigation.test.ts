import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Folder, NoteSummary } from '@shared/types';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { ORGANIZER_COLORS } from '@shared/organizer-colors';
import { initI18n, t } from '../../lib/i18n';
import { installTestGlobals } from '../../lib/test-render';
import { api } from '../../lib/api';
import { getInboxFolderId, loadFolderPrefs, saveFolderPrefs, setInboxFolderId } from '../../lib/folder-prefs';
import { EMOJI_ICON_ENTRIES } from '../../lib/emoji-catalog-data';
import { loadCalendarPrefs, saveCalendarPrefs } from '../../lib/calendar-prefs';
import { NOTE_DRAG_TYPE } from '../../lib/note-drag';
import { useNotes } from '../../store/notes';
import { useVisibleNotes } from '../../store/notes-selectors';
import { useBlogNoteStatus } from '../../store/blog-note-status';
import { useSession } from '../../store/session';
import { useUi } from '../../store/ui';
import { FolderSection, Sidebar } from './Sidebar';
import { groupExplorerNotes } from './ExplorerNote';
import { MobileLibraryFilters } from '../shell/MobileLibraryFilters';
import { NoteList } from '../list/NoteList';

const folder: Folder = { id: 'folder', name: 'Project', parentId: null, icon: null, color: null, position: 0, createdAt: 1, updatedAt: 1 };
const note: NoteSummary = { id: 'note', title: 'Nested note', excerpt: '', folderId: folder.id, tags: [], isPinned: false, isStarred: false, isArchived: false, wordCount: 0, charCount: 0, rev: 1, position: 0, createdAt: 1, updatedAt: 1, deletedAt: null };
const originalUi = useUi.getState();
const originalNotes = useNotes.getState();
let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    installTestGlobals();
    Element.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    await initI18n();
    useUi.setState({ ...originalUi, listCollapsed: true, view: 'all', folderId: null, activeNoteId: null, expandedFolders: [], mobilePane: 'list', searchList: false });
    useNotes.setState({ ...originalNotes, folders: [folder], notes: { [note.id]: note }, tags: [], openNote: vi.fn(async (id) => { useUi.getState().setActiveNote(id); }) });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    useUi.setState(originalUi, true);
    useNotes.setState(originalNotes, true);
    useBlogNoteStatus.setState({ byNote: {}, loading: false, loaded: false });
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

const controlLabel = (element: HTMLElement) => (element.textContent?.trim() ?? '').replace(/^(\d{1,3}|99\+)/, '');
const button = (scope: ParentNode, label: string) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find((element) => element.textContent?.trim() === label || controlLabel(element) === label || element.getAttribute('aria-label') === label)!;
const click = async (element: HTMLElement) => { expect(element).toBeTruthy(); await act(() => element.click()); };
const byLabel = (scope: ParentNode, label: string) => {
    const found = [...scope.querySelectorAll<HTMLButtonElement>('button')].find((element) => element.textContent?.replace(/✓$/,'').trim() === label || controlLabel(element).replace(/✓$/,'').trim() === label || element.getAttribute('aria-label') === label);
    if (!found)
        throw new Error(`missing control ${label}`);
    return found;
};
const folderTree = () => document.querySelector<HTMLElement>(`[role="tree"][aria-label="${t('navigation.folder')}"]`)!;

describe('folder drag feedback', () => {
    async function drag(target: EventTarget, type: string) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
            dataTransfer: { value: { types: ['application/x-inkstone-folder'], getData: (format: string) => format === 'application/x-inkstone-folder' ? 'dragged-folder' : '', dropEffect: 'move' } },
            clientY: { value: 0 },
            relatedTarget: { value: null },
        });
        await act(() => target.dispatchEvent(event));
    }
    const highlighted = (element: Element) => element.classList.contains('ring-1');
    async function renderTree() {
        await act(() => root.render(createElement(Sidebar)));
        return {
            section: container.querySelector('[role="tree"]')!.closest('section')!,
            folderRow: container.querySelector<HTMLElement>('[data-folder-drop-target]')!,
        };
    }

    it('clears the root highlight when a folder handles and stops the drop event', async () => {
        const move = vi.fn(() => true);
        useNotes.setState({ patchFolder: move });
        const { section, folderRow } = await renderTree();
        await drag(section, 'dragover');
        expect(highlighted(section)).toBe(true);
        await drag(folderRow, 'drop');
        expect(move).toHaveBeenCalledExactlyOnceWith('dragged-folder', { parentId: folder.id, beforeId: null });
        expect(highlighted(section)).toBe(false);
        expect(highlighted(folderRow)).toBe(false);
    });

    it('highlights only the folder while moving from the root into that folder', async () => {
        const { section, folderRow } = await renderTree();
        await drag(section, 'dragover');
        expect(highlighted(section)).toBe(true);
        await drag(folderRow, 'dragover');
        expect(highlighted(section)).toBe(false);
        expect(highlighted(folderRow)).toBe(true);
        await drag(document.body, 'dragend');
        expect(highlighted(folderRow)).toBe(false);
    });

    it.each(['dragend', 'escape', 'blur', 'leave-window', 'drop-outside'])('clears the root highlight after %s', async (ending) => {
        const { section } = await renderTree();
        await drag(section, 'dragover');
        expect(highlighted(section)).toBe(true);
        if (ending === 'escape') {
            await act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        } else if (ending === 'blur') {
            await act(() => window.dispatchEvent(new Event('blur')));
        } else {
            await drag(ending === 'leave-window' ? document.documentElement : document.body,
                ending === 'leave-window' ? 'dragleave' : ending === 'drop-outside' ? 'drop' : 'dragend');
        }
        expect(highlighted(section)).toBe(false);
    });

    async function dragNote(target: EventTarget, type: string) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
            dataTransfer: { value: { types: [NOTE_DRAG_TYPE], getData: (format: string) => format === NOTE_DRAG_TYPE ? 'note' : '', dropEffect: 'move' } },
            clientY: { value: 0 },
            relatedTarget: { value: null },
        });
        await act(async () => {
            target.dispatchEvent(event);
            await Promise.resolve();
        });
    }
    const virtualTree = (label: string) => document.querySelector<HTMLElement>(`[role="tree"][aria-label="${label}"]`)!;

    it('leaves the root highlight off while dragging a note over the calendar tree', async () => {
        const { section } = await renderTree();
        const calendar = virtualTree(t('sidebar.calendar_folder'));
        expect(calendar).toBeTruthy();
        await dragNote(calendar, 'dragover');
        expect(highlighted(section)).toBe(false);
        await dragNote(calendar, 'drop');
        expect(highlighted(section)).toBe(false);
    });

    it('unfiles a note dropped on the inbox row', async () => {
        const patchNote = vi.fn(async () => undefined);
        useNotes.setState({ patchNote });
        const { section } = await renderTree();
        const inbox = virtualTree(t('sidebar.inbox_folder'));
        expect(inbox).toBeTruthy();
        await dragNote(inbox, 'dragover');
        expect(highlighted(section)).toBe(true);
        await dragNote(inbox, 'drop');
        expect(patchNote).toHaveBeenCalledExactlyOnceWith('note', { folderId: null });
    });

});

describe('explorer and collection navigation', () => {
    it('defaults to a hidden desktop list and reopens it for every collection', () => {
        expect(useUi.getInitialState().listCollapsed).toBe(true);
        for (const view of ['all', 'recent', 'starred', 'pinned', 'unfiled', 'archived', 'trash', 'tag', 'folder'] as const) {
            useUi.getState().openView(view, { folderId: folder.id, tag: 'topic' });
            expect(useUi.getState().listCollapsed).toBe(false);
            useUi.getState().toggleList();
        }
    });

    it('groups active notes at their actual depth, keeps root notes, and excludes archive and trash', () => {
        const rootNote = { ...note, id: 'root', folderId: null };
        const orphan = { ...note, id: 'orphan', folderId: 'missing' };
        const archived = { ...note, id: 'archive', isArchived: true };
        const trashed = { ...note, id: 'trash', deletedAt: 1 };
        const groups = groupExplorerNotes(Object.fromEntries([note, rootNote, orphan, archived, trashed].map((item) => [item.id, item])), [folder], 'en-US');
        expect(groups.get(folder.id)).toEqual([note]);
        expect(groups.get(null)?.map((item) => item.id).sort()).toEqual(['orphan', 'root']);
    });

    it('opens a collection, then opens a tree note without keeping the list', async () => {
        await act(() => root.render(createElement(Sidebar)));
        await click(button(container, t('navigation.all_notes') + '1'));
        expect(useUi.getState().listCollapsed).toBe(false);
        await click(button(container, folder.name));
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(useUi.getState().listCollapsed).toBe(true);
        expect(container.querySelector('[data-tree-note-id="note"]')).toBeTruthy();
        await click(container.querySelector<HTMLButtonElement>('[data-tree-note-open]')!);
        expect(useUi.getState().activeNoteId).toBe(note.id);
        expect(useUi.getState().folderId).toBe(folder.id);
        expect(useUi.getState().listCollapsed).toBe(true);
    });

    it('opens global search as a list and returns to folder context when using the explorer', () => {
        useUi.getState().openView('trash');
        useUi.getState().openSearchList();
        expect(useUi.getState()).toMatchObject({ searchList: true, listCollapsed: false, view: 'all', mobilePane: 'list' });
        useUi.getState().openExplorer(folder.id);
        expect(useUi.getState()).toMatchObject({ searchList: false, listCollapsed: true, view: 'folder', folderId: folder.id });
    });

    it('restores the note in the background on mobile without interrupting navigation', () => {
        useUi.getState().setWorkspaceNote('primary', note.id, true, false);
        expect(useUi.getState()).toMatchObject({ activeNoteId: note.id, mobilePane: 'list' });
        useUi.getState().setMobilePane('account');
        useUi.getState().setWorkspaceNote('primary', note.id, true, false);
        expect(useUi.getState().mobilePane).toBe('account');
        useUi.getState().setActiveNote(note.id);
        expect(useUi.getState().mobilePane).toBe('preview');
    });
});

describe('mobile navigation sheets', () => {
    it('keeps archive and trash in the view sheet and closes after selection', async () => {
        await act(() => root.render(createElement(MobileLibraryFilters)));
        await click(container.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!);
        const sheet = document.querySelector('[role="dialog"]')!;
        expect(sheet).toBeTruthy();
        expect(sheet.contains(document.activeElement)).toBe(true);
        await click(button(sheet, t('navigation.trash') + '0'));
        expect(useUi.getState().view).toBe('trash');
        expect(document.querySelector('[role="dialog"]')).toBeNull();
    });

    it('offers the pinned view beside favorites in the view sheet', async () => {
        await act(() => root.render(createElement(MobileLibraryFilters)));
        await click(container.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!);
        const sheet = document.querySelector('[role="dialog"]')!;
        await click(button(sheet, t('navigation.pinned') + '0'));
        expect(useUi.getState().view).toBe('pinned');
        expect(document.querySelector('[role="dialog"]')).toBeNull();
    });

    it('expands folders without closing, then opens a note and dismisses the sheet', async () => {
        await act(() => root.render(createElement(MobileLibraryFilters)));
        await click(container.querySelectorAll<HTMLButtonElement>('[aria-haspopup="dialog"]')[2]!);
        const sheet = document.querySelector('[role="dialog"]')!;
        await click(sheet.querySelector<HTMLButtonElement>('[data-folder-drop-target] [data-tree-toggle]')!);
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(document.querySelector('[role="dialog"]')).toBeTruthy();
        await click(sheet.querySelector<HTMLButtonElement>('[data-tree-note-open]')!);
        expect(useUi.getState().activeNoteId).toBe(note.id);
        expect(useUi.getState().mobilePane).toBe('preview');
        expect(document.querySelector('[role="dialog"]')).toBeNull();
    });

    it('dismisses with Escape and restores focus to the trigger', async () => {
        await act(() => root.render(createElement(MobileLibraryFilters)));
        const trigger = container.querySelectorAll<HTMLButtonElement>('[aria-haspopup="dialog"]')[1]!;
        trigger.focus();
        await click(trigger);
        await act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
        expect(document.querySelector('[role="dialog"]')).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });

    it('selects a folder as a list filter without opening an arbitrary note', async () => {
        await act(() => root.render(createElement(MobileLibraryFilters)));
        await click(container.querySelectorAll<HTMLButtonElement>('[aria-haspopup="dialog"]')[2]!);
        await click(button(document.querySelector('[role="dialog"]')!, folder.name));
        expect(useUi.getState()).toMatchObject({ view: 'folder', folderId: folder.id, mobilePane: 'list', activeNoteId: null });
        expect(document.querySelector('[role="dialog"]')).toBeNull();
    });
});

describe('search list', () => {
    async function input(value: string) {
        const element = container.querySelector<HTMLInputElement>('input')!;
        await act(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
            element.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(() => vi.advanceTimersByTimeAsync(200));
    }

    it('ignores stale full-text results after the query changes', async () => {
        vi.useFakeTimers();
        const requests: { signal?: AbortSignal; resolve: (response: Awaited<ReturnType<typeof api.search>>) => void }[] = [];
        vi.spyOn(api, 'search').mockImplementation((_query, _limit, signal) => new Promise((resolve) => requests.push({ signal, resolve })));
        useUi.getState().openSearchList();
        await act(() => root.render(createElement(NoteList)));
        await input('first');
        await input('second');
        expect(requests).toHaveLength(2);
        expect(requests[0]!.signal?.aborted).toBe(true);
        const response = (title: string): Awaited<ReturnType<typeof api.search>> => ({ results: [{ note: { ...note, id: title, title }, snippet: '', score: 1 }], mode: 'fts', took: 1, query: { text: title, tags: [], excludedTags: [], folder: null, starred: null, archived: null } });
        await act(() => requests[1]!.resolve(response('Current result')));
        await act(() => requests[0]!.resolve(response('Stale result')));
        const list = container.querySelector('[data-note-list]')!;
        expect(list.textContent).toContain('Current result');
        expect(list.textContent).not.toContain('Stale result');
    });

    it('keeps cached full-text matches usable if the server search fails', async () => {
        vi.useFakeTimers();
        vi.spyOn(api, 'search').mockRejectedValue(new Error('offline'));
        useNotes.setState({ contents: { [note.id]: 'A unique cached keyword' } });
        useUi.getState().openSearchList();
        await act(() => root.render(createElement(NoteList)));
        await input('keyword');
        expect(container.querySelector('[data-note-list]')?.textContent).toContain(note.title);
        expect(container.querySelector('[role="status"]')?.textContent).toBe(t('navigation.local_search_only'));
    });

    it('finds an archived note through full-text search', async () => {
        vi.useFakeTimers();
        vi.spyOn(api, 'search').mockRejectedValue(new Error('offline'));
        useNotes.setState({ notes: { [note.id]: note, 'note-archived': { ...note, id: 'note-archived', title: 'Archived zebra', isArchived: true } } });
        useUi.getState().openSearchList();
        await act(() => root.render(createElement(NoteList)));
        await input('zebra');
        expect(container.querySelector('[data-note-list]')?.textContent).toContain('Archived zebra');
    });

    it('keeps archived notes out of the unfiltered full-text list', async () => {
        vi.useFakeTimers();
        vi.spyOn(api, 'search').mockRejectedValue(new Error('offline'));
        useNotes.setState({ notes: { [note.id]: note, 'note-archived': { ...note, id: 'note-archived', title: 'Archived zebra', isArchived: true } } });
        useUi.getState().openSearchList();
        await act(() => root.render(createElement(NoteList)));
        const list = container.querySelector('[data-note-list]')!;
        expect(list.textContent).toContain(note.title);
        expect(list.textContent).not.toContain('Archived zebra');
    });

    it('searches a body that is cached after the query was already typed', async () => {
        vi.useFakeTimers();
        vi.spyOn(api, 'search').mockRejectedValue(new Error('offline'));
        useNotes.setState({ contents: {} });
        useUi.getState().openSearchList();
        await act(() => root.render(createElement(NoteList)));
        await input('zqjxr');
        expect(container.querySelector('[data-note-list]')?.textContent).not.toContain(note.title);
        await act(async () => {
            useNotes.setState({ contents: { [note.id]: 'a body holding the zqjxr marker' } });
        });
        expect(container.querySelector('[data-note-list]')?.textContent).toContain(note.title);
    });

    it('keeps the query when the viewport crosses the desktop breakpoint', async () => {
        vi.useFakeTimers();
        vi.spyOn(api, 'search').mockRejectedValue(new Error('offline'));
        let wide = true;
        const changeHandlers = new Set<() => void>();
        vi.stubGlobal('matchMedia', (query: string) => ({
            get matches() {
                return query.includes('1180') ? wide : query.includes('768');
            },
            addEventListener: (_type: string, handler: () => void) => { changeHandlers.add(handler); },
            removeEventListener: (_type: string, handler: () => void) => { changeHandlers.delete(handler); },
        }));
        useUi.getState().openSearchList();
        await act(() => root.render(createElement(NoteList)));
        await input('Nested');
        expect(container.querySelector<HTMLInputElement>('input')!.value).toBe('Nested');
        await act(async () => {
            wide = false;
            for (const handler of [...changeHandlers]) handler();
        });
        expect(container.querySelector<HTMLInputElement>('input')!.value).toBe('Nested');
    });
});

describe('folder row menu', () => {
    const menu = () => document.querySelector<HTMLElement>('[role="menu"]')!;
    const allButtons = (scope: ParentNode) => [...scope.querySelectorAll<HTMLButtonElement>('button')];
    const labels = (scope: ParentNode) => allButtons(scope).map((element) => element.textContent?.trim() ?? '');
    const flyout = (label: string) => document.querySelector<HTMLElement>(`[role="group"][aria-label="${label}"]`)!;
    const type = async (field: HTMLInputElement, value: string) => {
        await act(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
    };
    const pressedTiles = (scope: ParentNode) => allButtons(scope).filter((element) => element.getAttribute('aria-pressed') !== null);

    beforeEach(() => {
        setInboxFolderId(null);
        saveFolderPrefs({ recentIcons: [] });
    });

    async function openFolderMenu() {
        await act(() => root.render(createElement(Sidebar)));
        await click(byLabel(container.querySelector('[data-folder-drop-target]')!, t('common.more_actions')));
        return menu();
    }

    it('lists every folder action in order', async () => {
        const scope = await openFolderMenu();
        expect(labels(scope)).toEqual([
            t('sidebar.rename'),
            t('sidebar.create_new_note_here'),
            t('templater.cmd.create'),
            t('sidebar.create_new_drawing_here'),
            t('sidebar.create_new_ink_here'),
            t('sidebar.create_new_mindmap_here'),
            t('sidebar.new_subfolder'),
            t('folders.color'),
            t('folders.icon'),
            t('folders.set_as_inbox'),
            t('folders.move_to'),
            t('folders.group_arrange'),
            t('folders.group_archive'),
            t('linter.command.lint_this_folder'),
            t('linter.command.ignore_folder'),
            t('assistant.scope.about_folder'),
            t('assistant.folder_summary.command'),
            t('notelock.menu_folder_lock'),
            t('notelock.menu_folder_remove'),
            t('sidebar.delete_folder'),
        ]);
    });

    it('keeps the linter out of the menu once the reader turned it off', async () => {
        const linter = useSession.getState().settings.linter;
        useSession.setState({ settings: { ...useSession.getState().settings, linter: { ...linter, enabled: false } } });
        try {
            const scope = await openFolderMenu();

            expect(labels(scope)).toEqual([
                t('sidebar.rename'),
                t('sidebar.create_new_note_here'),
                t('templater.cmd.create'),
                t('sidebar.create_new_drawing_here'),
            t('sidebar.create_new_ink_here'),
            t('sidebar.create_new_mindmap_here'),
                t('sidebar.new_subfolder'),
                t('folders.color'),
                t('folders.icon'),
                t('folders.set_as_inbox'),
                t('folders.move_to'),
                t('folders.group_arrange'),
                t('folders.group_archive'),
                t('assistant.scope.about_folder'),
                t('assistant.folder_summary.command'),
                t('notelock.menu_folder_lock'),
                t('notelock.menu_folder_remove'),
                t('sidebar.delete_folder'),
            ]);
        }
        finally {
            useSession.setState({ settings: { ...useSession.getState().settings, linter } });
        }
    });

    it('paints the folder from the colour flyout and closes the menu', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ patchFolder });
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.color')));
        const panel = flyout(t('folders.color'));
        expect(byLabel(panel, t('folders.no_color')).getAttribute('aria-pressed')).toBe('true');
        expect(allButtons(panel).filter((element) => element.getAttribute('aria-pressed') !== null)).toHaveLength(ORGANIZER_COLORS.length + 1);
        await click(byLabel(panel, t('color.red')));
        expect(patchFolder).toHaveBeenCalledExactlyOnceWith(folder.id, { color: ORGANIZER_COLORS[0] });
        expect(document.querySelector('[role="menu"]')).toBeNull();
        expect(flyout(t('folders.color'))).toBeNull();
    });

    it('binds a custom hex colour through the palette flyout', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ patchFolder });
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.color')));
        const panel = flyout(t('folders.color'));
        expect(pressedTiles(panel)).toHaveLength(ORGANIZER_COLORS.length + 1);
        const field = panel.querySelector<HTMLInputElement>('input[type="text"]')!;
        await type(field, '#1A2B3C');
        await act(() => {
            field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        expect(patchFolder).toHaveBeenCalledExactlyOnceWith(folder.id, { color: '#1a2b3c' });
    });

    it('refuses a hex that is not a plain colour', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ patchFolder });
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.color')));
        const panel = flyout(t('folders.color'));
        const field = panel.querySelector<HTMLInputElement>('input[type="text"]')!;
        await type(field, 'red; color:blue');
        await act(() => {
            field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        expect(patchFolder).not.toHaveBeenCalled();
    });
    it('shows the whole catalog in the icon flyout', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ patchFolder });
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.icon')));
        const panel = flyout(t('folders.icon'));
        expect(pressedTiles(panel)).toHaveLength(EMOJI_ICON_ENTRIES.length + 1);
        expect(panel.textContent).toContain(t('folders.icon_category.travel'));
    });

    it('narrows the icon flyout to what the typed text matches', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ patchFolder });
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.icon')));
        const panel = flyout(t('folders.icon'));
        await type(panel.querySelector<HTMLInputElement>('input')!, 'python');
        const tiles = pressedTiles(panel);
        expect(tiles.some((tile) => tile.textContent === '🐍')).toBe(true);
        expect(tiles.length).toBeLessThan(20);
        expect(patchFolder).not.toHaveBeenCalled();
    });

    it('binds the typed glyph itself when it is not in the catalog', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ patchFolder });
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.icon')));
        const panel = flyout(t('folders.icon'));
        await type(panel.querySelector<HTMLInputElement>('input')!, '🚀tail');
        const useTyped = [...panel.querySelectorAll<HTMLButtonElement>('button')].find((element) => element.textContent?.includes(t('folders.icon_use_typed')))!;
        expect(useTyped.textContent).toContain('🚀');
        await click(useTyped);
        expect(patchFolder).toHaveBeenCalledExactlyOnceWith(folder.id, { icon: '🚀' });
        expect(loadFolderPrefs().recentIcons).toEqual(['🚀']);
    });

    it('refuses a glyph the store would truncate and says why', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ patchFolder });
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.icon')));
        const panel = flyout(t('folders.icon'));
        await type(panel.querySelector<HTMLInputElement>('input')!, String.fromCodePoint(0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f));
        expect(panel.textContent).toContain(t('folders.icon_too_long_value0', { value0: 8 }));
        expect([...panel.querySelectorAll<HTMLButtonElement>('button')].some((element) => element.textContent?.includes(t('folders.icon_use_typed')))).toBe(false);
        expect(patchFolder).not.toHaveBeenCalled();
    });

    it('recalls a recently used icon at the top of the flyout', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ patchFolder });
        saveFolderPrefs({ recentIcons: ['🐍'] });
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.icon')));
        const panel = flyout(t('folders.icon'));
        expect(panel.textContent).toContain(t('folders.icon_recent'));
        expect(pressedTiles(panel)[0]?.textContent).toBe('🐍');
    });

    describe('folder move flyout', () => {
        const nest = (id: string, name: string, parentId: string | null, position: number): Folder => ({ id, name, parentId, icon: null, color: null, position, createdAt: position + 1, updatedAt: position + 1 });
        const deep = [nest('a', 'Alpha', null, 0), nest('b', 'Beta', 'a', 0), nest('e', 'Epsilon', 'a', 1), nest('c', 'Gamma', 'b', 0), nest('d', 'Delta', null, 1)];

        async function openMoveMenu(rowIndex: number) {
            const patchFolder = vi.fn(() => true);
            useNotes.setState({ folders: deep, notes: {}, patchFolder });
            await act(() => root.render(createElement(Sidebar)));
            const row = container.querySelectorAll<HTMLElement>('[data-folder-drop-target]')[rowIndex];
            await click(byLabel(row, t('common.more_actions')));
            await click(byLabel(document.querySelector('[role="menu"]')!, t('folders.move_to')));
            return { panel: flyout(t('folders.move_to')), patchFolder };
        }
        const rowsAt = (scope: ParentNode, depth: number) => [...scope.querySelectorAll<HTMLButtonElement>(`[data-move-row][data-move-depth="${depth}"]`)];
        const rowNamed = (scope: ParentNode, name: string, depth = 0) => {
            const found = rowsAt(scope, depth).find((element) => element.textContent?.includes(name));
            if (!found)
                throw new Error(`missing move row ${name} at ${depth}`);
            return found;
        };
        const keyDown = async (key: string) => {
            await act(() => {
                document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
            });
        };

        it('walks the tree level by level and moves into a nested folder', async () => {
            const { panel, patchFolder } = await openMoveMenu(1);
            expect(rowsAt(panel, 0).map((element) => element.dataset.moveId)).toEqual(['', 'a']);
            expect(rowNamed(panel, t('folders.move_unfiled')).disabled).toBe(true);
            expect(rowNamed(panel, t('folders.move_unfiled')).textContent).toContain(t('folders.current_location'));
            await act(() => rowNamed(panel, 'Beta', 1).focus());
            expect(rowsAt(panel, 2).map((element) => element.dataset.moveId)).toEqual(['c']);
            await click(rowNamed(panel, 'Gamma', 2));
            expect(patchFolder).toHaveBeenCalledExactlyOnceWith('d', { parentId: 'c', beforeId: null });
        });

        it('paints the move flyout as an opaque panel', async () => {
        await openMoveMenu(1);
        const panel = flyout(t('folders.move_to'));
        expect(panel.className).not.toContain('bg-');
        expect(panel.firstElementChild?.className).toContain('bg-[var(--bg-overlay)]');
    });
    it('keeps the shortcut row out of the level anchoring', async () => {
        setInboxFolderId('a');
        const { panel } = await openMoveMenu(1);
        const rows = [...panel.querySelectorAll<HTMLElement>(`[data-move-row][data-move-id="a"]`)];
        expect(rows).toHaveLength(2);
        expect(rows[0].hasAttribute('data-move-shortcut')).toBe(true);
        expect(rows[1].hasAttribute('data-move-shortcut')).toBe(false);
        await act(() => rows[1].focus());
        const nested = document.querySelector<HTMLElement>(`[role="group"][aria-label="Alpha"]`);
        expect(nested).toBeTruthy();
        expect(nested?.querySelector('[data-move-row]')?.textContent).toContain('Beta');
    });
    it('hides the moved folder and everything below it from the destinations', async () => {
            const { panel } = await openMoveMenu(0);
            expect(rowsAt(panel, 0).map((element) => element.dataset.moveId)).toEqual(['', 'd']);
            expect(panel.textContent).not.toContain('Beta');
            expect(panel.textContent).not.toContain('Epsilon');
            expect(panel.textContent).not.toContain('Gamma');
        });

        it('drills with the arrow keys and keeps focus in the deepest level', async () => {
            const { panel } = await openMoveMenu(1);
            expect(document.activeElement).toBe(rowNamed(panel, 'Alpha'));
            await keyDown('ArrowRight');
            expect(document.activeElement).toBe(rowNamed(panel, 'Beta', 1));
            await keyDown('ArrowDown');
            expect(document.activeElement).toBe(rowNamed(panel, 'Epsilon', 1));
            await keyDown('ArrowUp');
            expect(document.activeElement).toBe(rowNamed(panel, 'Beta', 1));
        });
    });

    it('keeps the folder drawer for the move action on touch layouts', async () => {
        useNotes.setState({ folders: [folder], notes: {} });
        await act(() => root.render(createElement(FolderSection, { mobile: true })));
        const row = container.querySelector('[data-folder-drop-target]')!;
        await click(byLabel(row, t('common.more_actions')));
        await click(byLabel(document.querySelector('[role="menu"]')!, t('folders.move_to')));
        expect(document.querySelector('[data-move-row]')).toBeNull();
        const drawer = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((element) => element.textContent?.includes(t('folders.choose_parent'))) ?? null;
        expect(drawer).toBeTruthy();
        expect(drawer?.textContent).toContain(t('folders.top_level'));
    });

    it('lists the arranging actions inside the arrange group', async () => {
        useNotes.setState({ folders: [folder, { ...folder, id: 'second', name: 'Second', position: 1 }], notes: {} });
        await act(() => root.render(createElement(Sidebar)));
        const scope = document.querySelector('[role="menu"]') ?? await (async () => {
            await click(byLabel(container.querySelector('[data-folder-drop-target]')!, t('common.more_actions')));
            return document.querySelector('[role="menu"]')!;
        })();
        await click(byLabel(scope, t('folders.group_arrange')));
        const group = flyout(t('folders.group_arrange'));
        expect(labels(group)).toEqual([
            t('sidebar.move_earlier'),
            t('sidebar.move_later'),
            t('sidebar.move_out_one_level'),
            t('folders.sort_by_name'),
        ]);
        expect(byLabel(group, t('sidebar.move_earlier')).disabled).toBe(true);
        expect(byLabel(group, t('sidebar.move_later')).disabled).toBe(false);
        await click(byLabel(group, t('sidebar.move_later')));
        expect(document.querySelector('[role="menu"]')).toBeNull();
    });

    it('moves the folder one slot later from the arranging group', async () => {
        const patchFolder = vi.fn(() => true);
        useNotes.setState({ folders: [folder, { ...folder, id: 'second', name: 'Second', position: 1 }], notes: {}, patchFolder });
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.group_arrange')));
        await click(byLabel(flyout(t('folders.group_arrange')), t('sidebar.move_later')));
        expect(patchFolder).toHaveBeenCalledExactlyOnceWith(folder.id, { parentId: null, beforeId: null });
    });

    it('opens the folders panel from the archive group', async () => {
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.group_archive')));
        const group = flyout(t('folders.group_archive'));
        expect(labels(group)).toEqual([t('folders.export_zip'), t('folders.manage_folders')]);
        await click(byLabel(group, t('folders.manage_folders')));
        expect(useUi.getState().panel).toBe('folders');
        expect(document.querySelector('[role="menu"]')).toBeNull();
    });

    it('walks the arranging group with the arrow keys', async () => {
        useNotes.setState({ folders: [folder, { ...folder, id: 'second', name: 'Second', position: 1 }], notes: {} });
        await act(() => root.render(createElement(Sidebar)));
        await click(byLabel(container.querySelector('[data-folder-drop-target]')!, t('common.more_actions')));
        const scope = document.querySelector('[role="menu"]')!;
        await click(byLabel(scope, t('folders.group_arrange')));
        const group = flyout(t('folders.group_arrange'));
        expect(document.activeElement).toBe(byLabel(group, t('sidebar.move_later')));
        await act(() => {
            document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        });
        expect(document.activeElement).toBe(byLabel(group, t('folders.sort_by_name')));
        await act(() => {
            document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        });
        expect(document.activeElement).toBe(byLabel(group, t('sidebar.move_later')));
    });

    it('offers the inbox folder as a shortcut at the top of the move flyout', async () => {
        const patchFolder = vi.fn(() => true);
        const deep = [folder, { ...folder, id: 'kid', name: 'Kid', parentId: 'second', position: 0, createdAt: 3, updatedAt: 3 }, { ...folder, id: 'second', name: 'Second', position: 1 }];
        useNotes.setState({ folders: deep, notes: {}, patchFolder });
        setInboxFolderId('second');
        await act(() => root.render(createElement(Sidebar)));
        await click(byLabel(container.querySelectorAll('[data-folder-drop-target]')[0], t('common.more_actions')));
        await click(byLabel(document.querySelector('[role="menu"]')!, t('folders.move_to')));
        const panel = flyout(t('folders.move_to'));
        const shortcut = t('folders.move_inbox_value0', { value0: 'Second' });
        expect(panel.textContent).toContain(shortcut);
        await click(byLabel(panel, shortcut));
        expect(patchFolder).toHaveBeenCalledExactlyOnceWith(folder.id, { parentId: 'second', beforeId: null });
    });
    it('marks the inbox folder and flips the menu label', async () => {
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.set_as_inbox')));
        expect(getInboxFolderId()).toBe(folder.id);
        expect(useUi.getState().toasts.at(-1)?.title).toBe(t('folders.inbox_set_toast', { value0: folder.name }));
        await act(() => root.render(createElement(Sidebar)));
        expect(container.querySelector('[data-folder-drop-target] svg.lucide-inbox')).toBeTruthy();
        await click(byLabel(container.querySelector('[data-folder-drop-target]')!, t('common.more_actions')));
        await click(byLabel(menu(), t('folders.unset_inbox')));
        expect(getInboxFolderId()).toBeNull();
        await act(() => root.render(createElement(Sidebar)));
        expect(container.querySelector('[data-folder-drop-target] svg.lucide-inbox')).toBeNull();
    });

    it('moves every dropped note and restores them through the undo action', async () => {
        const moved = { ...note, id: 'note-2', title: 'Second', folderId: null };
        const patchNote = vi.fn(async () => {});
        useNotes.setState({ notes: { [note.id]: note, [moved.id]: moved }, patchNote });
        await act(() => root.render(createElement(Sidebar)));
        const row = container.querySelector<HTMLElement>('[data-folder-drop-target]')!;
        const event = new Event('drop', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'dataTransfer', {
            value: {
                types: ['application/x-inkstone-note', 'application/x-inkstone-notes'],
                getData: (format: string) => format === 'application/x-inkstone-notes'
                    ? JSON.stringify([note.id, moved.id])
                    : note.id,
            },
        });
        await act(() => row.dispatchEvent(event));
        await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
        expect(patchNote).toHaveBeenCalledExactlyOnceWith(moved.id, { folderId: folder.id });
        const toast = useUi.getState().toasts.at(-1)!;
        expect(toast.title).toBe(t('folders.moved_value0_to_value1', { value0: 1, value1: folder.name }));
        await act(() => toast.action!.run());
        expect(patchNote).toHaveBeenLastCalledWith(moved.id, { folderId: null });
    });

    it('expands and collapses every branch from the section header menu', async () => {
        const child: Folder = { ...folder, id: 'child', name: 'Child', parentId: folder.id };
        useNotes.setState({ folders: [folder, child], notes: {} });
        const header = () => document.querySelector<HTMLElement>('#sidebar-folders [data-folder-head]')!;
        const headerMenu = async () => {
            await act(() => {
                header().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
            });
            return document.querySelector<HTMLElement>('[role="menu"]')!;
        };
        await act(() => root.render(createElement(Sidebar)));
        await click(byLabel(await headerMenu(), t('folders.expand_all')));
        expect(useUi.getState().expandedFolders).toContain(folder.id);
        await click(byLabel(await headerMenu(), t('folders.collapse_all')));
        expect(useUi.getState().expandedFolders).not.toContain(folder.id);
    });

    it('reaches the header menu from a button, not only from a right click', async () => {
        await act(() => root.render(createElement(Sidebar)));
        expect(document.querySelector('[role="menu"]')).toBeNull();
        await click(byLabel(document.querySelector<HTMLElement>('#sidebar-folders [data-folder-head]')!, t('common.more_actions')));
        const scope = document.querySelector<HTMLElement>('[role="menu"]')!;
        expect([...scope.querySelectorAll('button')].map((element) => element.textContent?.replace(/✓$/, '').trim())).toContain(t('folders.manage_folders'));
    });

    it('names the section header controls and prints no heading', async () => {
        const child: Folder = { ...folder, id: 'child', name: 'Child', parentId: folder.id };
        useNotes.setState({ folders: [folder, child], notes: {} });
        await act(() => root.render(createElement(Sidebar)));
        const header = document.querySelector<HTMLElement>('#sidebar-folders [data-folder-head]')!;
        // The row is named control by control rather than counted: there is no ceiling on how
        // many may sit here, so an addition is a deliberate edit to this list rather than a
        // number to bump. What is *not* negotiable is that the line stays quiet — no printed
        // heading (the selected tab icon above already says what this panel is), the controls
        // own the row and centre in it, and anything that has no room left goes into the
        // common.more_actions menu rather than widening the row.
        expect([...header.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual([
            t('templates.new_note_from_template'),
            t('templates.new_note_from_favorites'),
            t('common.new_note'),
            t('common.more_actions'),
        ]);
        expect(header.textContent).toBe('');
        // No layout in jsdom, but the class is the whole story here: the strip already
        // separates the body, so the section must not add its own top margin.
        expect(document.querySelector('#sidebar-folders')!.className).not.toContain('mt-');
        expect(header.className).toContain('justify-center');
    });

    it('keeps the touch drawer navigation button where the heading was', async () => {
        useNotes.setState({ folders: [folder], notes: {} });
        await act(() => root.render(createElement(FolderSection, { mobile: true })));
        const header = container.querySelector<HTMLElement>('#sidebar-folders [data-folder-head]')!;
        expect(header.textContent).toContain(t('navigation.all_notes'));
        expect(header.className).toContain('justify-between');
    });

    it('sorts sibling folders by name from the row menu', async () => {
        const beta: Folder = { ...folder, id: 'beta', name: 'Beta', position: 1 };
        const alpha: Folder = { ...folder, id: 'alpha', name: 'Alpha', position: 2 };
        const patchFolder = vi.fn((_id: string, _patch: { beforeId?: string | null }) => true);
        useNotes.setState({ folders: [beta, alpha], notes: {}, patchFolder });
        const scope = await openFolderMenu();
        await click(byLabel(scope, t('folders.group_arrange')));
        await click(byLabel(flyout(t('folders.group_arrange')), t('folders.sort_by_name')));
        expect(patchFolder.mock.calls.map(([id]) => id)).toEqual([alpha.id, beta.id]);
        expect(patchFolder).toHaveBeenLastCalledWith(beta.id, { beforeId: null });
    });
});

describe('folder tree keyboard', () => {
    const press = async (element: HTMLElement, key: string) => {
        await act(() => {
            element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
    };

    it('moves focus between rows and starts renaming with F2', async () => {
        const second: Folder = { ...folder, id: 'folder-2', name: 'Second', position: 1 };
        useNotes.setState({ folders: [folder, second], notes: {} });
        await act(() => root.render(createElement(Sidebar)));
        const rows = () => [...folderTree().querySelectorAll<HTMLElement>('[data-tree-row]')];
        expect(rows().map((element) => element.textContent?.trim())).toEqual(['Project', 'Second']);
        await act(() => rows()[0]!.focus());
        await press(rows()[0]!, 'ArrowDown');
        expect(document.activeElement).toBe(rows()[1]);
        await press(rows()[1]!, 'F2');
        expect(container.querySelector(`input[aria-label="${t('sidebar.rename')}"]`)).toBeTruthy();
    });

    it('keeps one folder or note row as the Tab stop and removes auxiliary controls from Tab order', async () => {
        const child: Folder = { ...folder, id: 'child', name: 'Child', parentId: folder.id, position: 1 };
        useNotes.setState({ folders: [folder, child], notes: { [note.id]: note } });
        useUi.setState({ expandedFolders: [folder.id] });
        await act(() => root.render(createElement(Sidebar)));
        const rows = () => [...folderTree().querySelectorAll<HTMLButtonElement>('[data-tree-row]')];
        const stops = () => rows().filter((row) => row.tabIndex >= 0);
        expect(rows()).toHaveLength(3);
        expect(stops()).toEqual([rows()[0]]);
        expect([...folderTree().querySelectorAll<HTMLElement>('[role="treeitem"]')].every((item) => !item.hasAttribute('tabindex'))).toBe(true);
        expect(folderTree().querySelector<HTMLButtonElement>('[data-tree-toggle]')!.tabIndex).toBe(-1);
        expect(folderTree().querySelector<HTMLButtonElement>(`button[aria-label="${t('common.more_actions')}"]`)!.tabIndex).toBe(-1);
        const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        await act(() => rows()[0]!.dispatchEvent(tab));
        expect(tab.defaultPrevented).toBe(false);
        await act(() => rows()[0]!.focus());
        await press(rows()[0]!, 'ArrowDown');
        expect(document.activeElement).toBe(rows()[1]);
        expect(stops()).toEqual([rows()[1]]);
        await press(rows()[1]!, 'ArrowDown');
        expect(document.activeElement).toBe(rows()[2]);
        expect(stops()).toEqual([rows()[2]]);
        await press(rows()[2]!, 'ArrowLeft');
        expect(document.activeElement).toBe(rows()[0]);
        await press(rows()[0]!, 'ArrowLeft');
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(stops()).toEqual([rows()[0]]);
        expect(rows().slice(1).every((row) => row.tabIndex === -1)).toBe(true);
    });

    it('expands a collapsed branch with ArrowRight and returns to the parent with ArrowLeft', async () => {
        const child: Folder = { ...folder, id: 'child', name: 'Child', parentId: folder.id, position: 1 };
        useNotes.setState({ folders: [folder, child], notes: {} });
        await act(() => root.render(createElement(Sidebar)));
        const parentRow = folderTree().querySelector<HTMLElement>('[data-tree-row]')!;
        await act(() => parentRow.focus());
        await press(parentRow, 'ArrowRight');
        expect(useUi.getState().expandedFolders).toContain(folder.id);
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        await press(parentRow, 'ArrowRight');
        const rows = [...folderTree().querySelectorAll<HTMLElement>('[data-tree-row]')];
        expect(document.activeElement).toBe(rows[1]);
        await press(rows[1]!, 'ArrowLeft');
        expect(document.activeElement).toBe(parentRow);
    });
});


describe('built-in logical folders', () => {
    const treeRows = () => [...document.querySelectorAll<HTMLElement>('[role="tree"] [data-tree-row]')].map((element) => element.textContent?.trim());
    const quickFilters = () => [...document.querySelectorAll<HTMLElement>('#sidebar-folders [data-quick-filters] button')].map((element) => controlLabel(element));
    const header = () => document.querySelector<HTMLElement>('#sidebar-folders [data-folder-head]')!;
    const menu = () => document.querySelector<HTMLElement>('[role="menu"]')!;

    async function openHeaderMenu() {
        await act(() => root.render(createElement(Sidebar)));
        await act(() => {
            header().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        });
        return menu();
    }

    it('renders the todo entry, the calendar and the inbox above the real folders', async () => {
        saveCalendarPrefs({ calendarVisible: true, todoVisible: true, inboxVisible: true });
        await act(() => root.render(createElement(Sidebar)));
        expect(treeRows().slice(0, 2)).toEqual([t('sidebar.calendar_folder'), t('sidebar.inbox_folder')]);
        expect(treeRows()).toContain(folder.name);
        // The todo folder is one of the three entries; it is drawn as a quick-filter cell rather than
        // as a tree of its own, which is the whole point of the row it sits in.
        expect(quickFilters()).toEqual([t('sidebar.todo_folder'), t('navigation.blog'), t('navigation.favorites'), t('navigation.pinned')]);
    });

    it('hides a built-in row when its header-menu checkbox is cleared', async () => {
        saveCalendarPrefs({ calendarVisible: true, todoVisible: true, inboxVisible: true });
        const scope = await openHeaderMenu();
        const labels = [...scope.querySelectorAll<HTMLButtonElement>('button')].map((element) => element.textContent?.replace(/✓$/,'').trim());
        expect(labels.slice(-3)).toEqual([t('sidebar.todo_folder'), t('sidebar.calendar_folder'), t('sidebar.inbox_folder')]);
        await click(byLabel(scope, t('sidebar.calendar_folder')));
        expect(loadCalendarPrefs().calendarVisible).toBe(false);
        await act(() => root.render(createElement(Sidebar)));
        expect(treeRows().slice(0, 1)).toEqual([t('sidebar.inbox_folder')]);
        await act(() => {
            header().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        });
        await click(byLabel(menu(), t('sidebar.todo_folder')));
        expect(loadCalendarPrefs().todoVisible).toBe(false);
        await act(() => root.render(createElement(Sidebar)));
        expect(quickFilters()).toEqual([t('navigation.blog'), t('navigation.favorites'), t('navigation.pinned')]);
    });

    it('buckets notes by creation week and opens the calendar node as a folder view', async () => {
        saveCalendarPrefs({ calendarVisible: true, todoVisible: false, inboxVisible: false });
        const dated = { ...note, createdAt: new Date(2026, 9, 6).getTime() };
        useNotes.setState({ notes: { [dated.id]: dated } });
        await act(() => root.render(createElement(Sidebar)));
        const calendarRow = treeRows().indexOf(t('sidebar.calendar_folder'));
        expect(calendarRow).toBe(0);
        const toggle = document.querySelectorAll<HTMLElement>('[role="tree"] [data-tree-toggle]')[0]!;
        await click(toggle);
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        const yearRow = [...document.querySelectorAll<HTMLElement>('[role="tree"] [data-tree-row]')].find((element) => element.textContent?.trim() === '2026');
        expect(yearRow).toBeTruthy();
        await click(yearRow!);
        expect(useUi.getState()).toMatchObject({ view: 'folder', folderId: 'cal:2026' });
        expect(document.querySelector<HTMLElement>('[role="tree"][aria-label="' + t('navigation.folder') + '"] [data-tree-row]')).toBeTruthy();
    });

    it('aggregates unfiled notes under the inbox row and reveals them on expand', async () => {
        saveCalendarPrefs({ calendarVisible: false, todoVisible: false, inboxVisible: true });
        const loose = { ...note, id: 'loose', title: 'Loose end', folderId: null };
        useNotes.setState({ notes: { [note.id]: note, [loose.id]: loose } });
        await act(() => root.render(createElement(Sidebar)));
        const inbox = document.querySelector<HTMLElement>('[role="tree"][aria-label="' + t('sidebar.inbox_folder') + '"]')!;
        expect(inbox.querySelector('[data-tree-note-open]')).toBeNull();
        await click(inbox.querySelector<HTMLButtonElement>('[data-tree-toggle]')!);
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        expect(inbox.querySelector<HTMLElement>('[data-tree-note-open]')?.textContent?.trim()).toBe('Loose end');
        expect(container.querySelector('[data-folder-drop-target] [data-tree-note-open]')).toBeNull();
    });
});

describe('virtual tree roving tabindex', () => {
    it('gives calendar and inbox rows one shared Tab stop that follows arrow focus', async () => {
        saveCalendarPrefs({ calendarVisible: true, todoVisible: false, inboxVisible: true, showEmptyPeriods: false });
        const dated = { ...note, id: 'dated', title: 'Dated', folderId: null, createdAt: new Date(2026, 9, 6).getTime() };
        const loose = { ...note, id: 'loose', title: 'Loose', folderId: null };
        useNotes.setState({ notes: { [dated.id]: dated, [loose.id]: loose } });
        useUi.setState({ expandedFolders: ['cal', 'cal:2026', 'inbox'] });
        await act(() => root.render(createElement(Sidebar)));
        const calendar = document.querySelector<HTMLElement>(`[role="tree"][aria-label="${t('sidebar.calendar_folder')}"]`)!;
        const inbox = document.querySelector<HTMLElement>(`[role="tree"][aria-label="${t('sidebar.inbox_folder')}"]`)!;
        for (const scope of [calendar, inbox]) {
            const rows = [...scope.querySelectorAll<HTMLButtonElement>('[data-tree-row]')];
            expect(rows.filter((row) => row.tabIndex >= 0)).toEqual([rows[0]]);
            expect(scope.querySelector<HTMLButtonElement>('[data-tree-toggle]')!.tabIndex).toBe(-1);
            expect(scope.querySelector<HTMLButtonElement>(`button[aria-label="${t('common.more_actions')}"]`)!.tabIndex).toBe(-1);
        }
        const calendarRows = [...calendar.querySelectorAll<HTMLButtonElement>('[data-tree-row]')];
        await act(() => calendarRows[1]!.focus());
        await act(() => calendarRows[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
        expect(document.activeElement).toBe(calendarRows[2]);
        expect(calendarRows.filter((row) => row.tabIndex >= 0)).toEqual([calendarRows[2]]);
        const inboxRows = [...inbox.querySelectorAll<HTMLButtonElement>('[data-tree-row]')];
        await act(() => inboxRows[1]!.focus());
        expect(inboxRows.filter((row) => row.tabIndex >= 0)).toEqual([inboxRows[1]]);
        expect(inboxRows.map((row) => row.tabIndex)).toEqual([-1, 0, -1]);
    });
});

describe('virtual folder filtering', () => {
    function VisibleIdsProbe({ onRender }: { onRender: (ids: string[]) => void }) {
        onRender(useVisibleNotes().map((item) => item.id));
        return null;
    }

    async function visibleFor(folderId: string): Promise<string[]> {
        let ids: string[] = [];
        useUi.getState().openView('folder', { folderId });
        await act(() => root.render(createElement(VisibleIdsProbe, { onRender: (next) => { ids = next; } })));
        return ids;
    }

    beforeEach(() => {
        const dated = { ...note, id: 'dated', title: 'Dated', createdAt: new Date(2026, 9, 6).getTime() };
        const old = { ...note, id: 'old', title: 'Old', createdAt: new Date(2021, 0, 1).getTime() };
        useNotes.setState({ notes: { [note.id]: note, dated, old } });
    });

    it('selects notes inside a calendar month and its week leaf', async () => {
        expect(await visibleFor('cal:2026:q4:10')).toEqual(['dated']);
        expect(await visibleFor('cal:2026:q4:10:w41')).toEqual(['dated']);
        expect(await visibleFor('cal:2020:q4:12:w53')).toEqual(['old']);
    });

    it('selects every note of the calendar root without leaking other folders', async () => {
        expect([...(await visibleFor('cal'))].sort()).toEqual([note.id, 'dated', 'old'].sort());
    });

    it('keeps the todo tree to the configured tags', async () => {
        const notes = {
            tagged: { ...note, id: 'tagged', tags: ['chore'] },
            other: { ...note, id: 'other', tags: ['reading'] },
            plain: { ...note, id: 'plain', tags: ['archive'] },
        };
        useNotes.setState({ notes });
        useSession.setState({ settings: { ...useSession.getState().settings, notes: { ...DEFAULT_SETTINGS.notes, todoTag: 'chore' } } });
        expect(await visibleFor('todo')).toEqual(['tagged']);
        useSession.setState({ settings: { ...useSession.getState().settings, notes: { ...DEFAULT_SETTINGS.notes, todoTag: 'chore,reading' } } });
        expect((await visibleFor('todo')).sort()).toEqual(['other', 'tagged']);
    });

    it('shows only unfiled notes for the inbox node and still honours real folders', async () => {
        useNotes.setState({ notes: { [note.id]: note, loose: { ...note, id: 'loose', folderId: null } } });
        expect(await visibleFor('inbox')).toEqual(['loose']);
        expect(await visibleFor(folder.id)).toEqual([note.id]);
    });
});

describe('virtual tree state survives folder refreshes', () => {
    it('keeps virtual expansion and the virtual folder view after refreshFolders', async () => {
        const list = vi.spyOn(api.folders, 'list').mockResolvedValue({ folders: [folder] });
        useUi.setState({ expandedFolders: ['cal:2026', 'cal:2026:q4', folder.id], view: 'folder', folderId: 'cal:2026:q4', searchList: false, listCollapsed: false });
        await useNotes.getState().refreshFolders();
        expect(useUi.getState().expandedFolders).toEqual(expect.arrayContaining(['cal:2026', 'cal:2026:q4', folder.id]));
        expect(useUi.getState()).toMatchObject({ view: 'folder', folderId: 'cal:2026:q4' });
        list.mockRestore();
    });

    it('still drops a deleted real folder from the expansion set', async () => {
        const list = vi.spyOn(api.folders, 'list').mockResolvedValue({ folders: [folder] });
        useUi.setState({ expandedFolders: ['gone-folder', 'todo:2026'], view: 'all', folderId: null });
        await useNotes.getState().refreshFolders();
        expect(useUi.getState().expandedFolders).toEqual(['todo:2026']);
        list.mockRestore();
    });

    it('returns to all notes when a real folder view is deleted but keeps a virtual one', async () => {
        const list = vi.spyOn(api.folders, 'list').mockResolvedValue({ folders: [] });
        useUi.setState({ view: 'folder', folderId: folder.id, expandedFolders: [] });
        await useNotes.getState().refreshFolders();
        expect(useUi.getState().view).toBe('all');
        useUi.setState({ view: 'folder', folderId: 'inbox' });
        await useNotes.getState().refreshFolders();
        expect(useUi.getState()).toMatchObject({ view: 'folder', folderId: 'inbox' });
        list.mockRestore();
    });
});

describe('virtual branch expand from a collapsed root', () => {
    it('expanding a branch also opens the row itself so descendants appear', async () => {
        setInboxFolderId(null);
        saveCalendarPrefs({ calendarVisible: true, todoVisible: false, inboxVisible: false, showEmptyPeriods: false });
        const dated = { ...note, id: 'dated', title: 'Dated', folderId: null, createdAt: new Date(2026, 9, 6).getTime() };
        useNotes.setState({ notes: { [dated.id]: dated } });
        useUi.setState({ expandedFolders: [], view: 'all', folderId: null });
        await act(() => root.render(createElement(Sidebar)));
        const calendar = () => document.querySelector<HTMLElement>('[role="tree"][aria-label="' + t('sidebar.calendar_folder') + '"]')!;
        const rowLabels = () => [...calendar().querySelectorAll<HTMLElement>('[data-tree-row]')].map((element) => element.textContent?.trim());
        expect(rowLabels()).toEqual([t('sidebar.calendar_folder')]);
        await act(() => {
            byLabel(calendar(), t('sidebar.calendar_folder')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        });
        expect(document.querySelector('[role="menu"]')).toBeTruthy();
        await click(byLabel(document.querySelector('[role="menu"]')!, t('sidebar.expand_branch')));
        await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
        const opened = rowLabels();
        expect(opened).toContain('2026');
        expect(opened).toContain('Q4');
        expect(opened).toContain('10');
        expect(opened).toContain('ww41');
        expect(useUi.getState().expandedFolders).toContain('cal');
        await act(() => {
            byLabel(calendar(), t('sidebar.calendar_folder')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        });
        await click(byLabel(document.querySelector('[role="menu"]')!, t('sidebar.collapse_branch')));
        await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
        expect(rowLabels()).toEqual([t('sidebar.calendar_folder')]);
        expect(useUi.getState().expandedFolders).not.toContain('cal');
    });
});

describe('built-in row labels', () => {
    it('substitutes the todo tag into the hint and keeps every built-in key translated', () => {
        const hint = t('sidebar.todo_hint_value0', { value0: 'Chores' });
        expect(hint).toContain('Chores');
        expect(hint).not.toContain('{value0}');
        for (const key of ['sidebar.todo_folder', 'sidebar.calendar_folder', 'sidebar.inbox_folder', 'sidebar.calendar_hint', 'sidebar.expand_branch', 'sidebar.collapse_branch', 'sidebar.open_in_list', 'sidebar.show_empty_periods', 'sidebar.hide_empty_periods', 'sidebar.todo_default_tag', 'settings.todo_tag', 'settings.todo_tag_hint'] as const) {
            const text = t(key);
            expect(text, key).not.toBe(key);
            expect(text, key).not.toContain('{value0}');
        }
    });
});

describe('built-in row alignment', () => {
    it('indents the built-in folder rows like a top-level folder and wraps each in a treeitem', async () => {
        saveCalendarPrefs({ calendarVisible: true, todoVisible: true, inboxVisible: true, showEmptyPeriods: false });
        useNotes.setState({ folders: [folder], notes: { [note.id]: note } });
        useUi.setState({ expandedFolders: [], view: 'all', folderId: null });
        await act(() => root.render(createElement(Sidebar)));
        const rowFor = (label: string) => {
            const row = [...document.querySelectorAll<HTMLElement>('[role="tree"] [data-tree-row]')]
                .find((element) => element.textContent?.trim() === label);
            if (!row)
                throw new Error(`missing row ${label}`);
            return row;
        };
        const indentOf = (label: string) => {
            const item = rowFor(label).closest('[role="treeitem"]');
            expect(item, `${label} needs a treeitem ancestor`).toBeTruthy();
            return (item!.firstElementChild as HTMLElement).style.paddingLeft;
        };
        const expected = indentOf(folder.name);
        expect(expected).toBe('6px');
        for (const label of [t('sidebar.calendar_folder'), t('sidebar.inbox_folder')]) {
            expect(indentOf(label), label).toBe(expected);
        }
    });
});

describe('sidebar partition and order', () => {
    const orphan = { ...note, id: 'orphan', title: 'Orphan', folderId: 'deleted-folder' };
    const loose = { ...note, id: 'loose', title: 'Loose', folderId: null };

    beforeEach(() => {
        saveCalendarPrefs({ calendarVisible: true, todoVisible: true, inboxVisible: true, showEmptyPeriods: false });
        useUi.setState({ expandedFolders: ['inbox', folder.id], view: 'all', folderId: null });
    });

    it('every live note lands in exactly one sidebar group', () => {
        useNotes.setState({ folders: [folder], notes: { [note.id]: note, [orphan.id]: orphan, [loose.id]: loose } });
        const groups = groupExplorerNotes(useNotes.getState().notes, useNotes.getState().folders, 'zh-CN');
        const seen = [...groups.values()].flat().map((item) => item.id).sort();
        expect(seen).toEqual([note.id, loose.id, orphan.id].sort());
        expect(groups.get(null)?.map((item) => item.id).sort()).toEqual([loose.id, orphan.id].sort());
        expect(groups.get(folder.id)?.map((item) => item.id)).toEqual([note.id]);
    });

    it('counts the orphan note as unfiled so the sheet entry and the inbox agree', async () => {
        useNotes.setState({ folders: [folder], notes: { [note.id]: note, [orphan.id]: orphan, [loose.id]: loose } });
        await act(() => root.render(createElement(Sidebar)));
        await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
        const inboxCount = await document.querySelector<HTMLElement>('[role="tree"][aria-label="' + t('sidebar.inbox_folder') + '"]')!
            .querySelector('span.tabular')!.textContent;
        expect(inboxCount).toBe('2');
        expect(container.querySelector('[role="tree"][aria-label="' + t('navigation.folder') + '"]')!.querySelectorAll('[data-tree-note-id]').length).toBe(1);
        // The desktop sidebar no longer prints this count; the phone's view sheet is where the same
        // projection is read, and it has to say the same thing the inbox row does.
        await act(() => root.render(createElement(MobileLibraryFilters)));
        await act(async () => container.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click());
        const sheet = document.querySelector('[role="dialog"]')!;
        const unfiled = [...sheet.querySelectorAll('button')].find((element) => element.textContent?.trim().startsWith(t('navigation.unfiled')));
        expect(unfiled?.textContent?.trim()).toBe(t('navigation.unfiled') + '2');
    });

    it('renders the built-in folders above every folder and note row', async () => {
        useNotes.setState({ folders: [folder], notes: { [note.id]: note, [orphan.id]: orphan, [loose.id]: loose } });
        await act(() => root.render(createElement(Sidebar)));
        const trees = [...document.querySelectorAll('#sidebar-folders [role="tree"]')]
            .map((element) => element.getAttribute('aria-label'));
        expect(trees).toEqual([t('sidebar.calendar_folder'), t('sidebar.inbox_folder'), t('navigation.folder')]);
        const folderTree = document.querySelector('#sidebar-folders [role="tree"][aria-label="' + t('navigation.folder') + '"]')!;
        const builtIn = [...document.querySelectorAll('#sidebar-folders [role="tree"]')]
            .filter((element) => element !== folderTree);
        expect(builtIn.every((element) => element.compareDocumentPosition(folderTree) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
        expect(folderTree.querySelectorAll('[data-tree-note-id]').length).toBe(1);
        expect(document.querySelector('[role="tree"][aria-label="' + t('sidebar.inbox_folder') + '"]')!.querySelectorAll('[data-tree-note-id]').length).toBe(2);
    });
});

describe('unfiled view', () => {
    function UnfiledProbe({ onIds }: { onIds: (ids: string[]) => void }) {
        onIds(useVisibleNotes().map((item) => item.id));
        return null;
    }

    it('lists only notes without a folder, and agrees with the inbox row', async () => {
        const filed = { ...note, id: 'filed', title: 'Filed', folderId: folder.id };
        const loose = { ...note, id: 'loose', title: 'Loose', folderId: null };
        useNotes.setState({ folders: [folder], notes: { filed, loose } });
        useUi.setState({ view: 'unfiled', folderId: null, searchList: false, listCollapsed: false, expandedFolders: ['inbox'] });
        let ids: string[] = [];
        await act(() => root.render(createElement(UnfiledProbe, { onIds: (next) => { ids = next; } })));
        expect(ids).toEqual(['loose']);
        await act(() => root.render(createElement(Sidebar)));
        await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
        const inbox = document.querySelector('[role="tree"][aria-label="' + t('sidebar.inbox_folder') + '"]')!;
        expect([...inbox.querySelectorAll('[data-tree-note-id]')].map((element) => element.getAttribute('data-tree-note-id'))).toEqual(['loose']);
    });
});

describe('pinned view', () => {
    function PinnedProbe({ onIds }: { onIds: (ids: string[]) => void }) {
        onIds(useVisibleNotes().map((item) => item.id));
        return null;
    }

    it('lists only pinned notes, and the row counts what it lists', async () => {
        const pinned = { ...note, id: 'pinned', title: 'Pinned', isPinned: true };
        const plain = { ...note, id: 'plain', title: 'Plain', isPinned: false };
        useNotes.setState({ notes: { pinned, plain } });
        useUi.setState({ view: 'pinned', folderId: null, searchList: false, listCollapsed: false, expandedFolders: [] });
        let ids: string[] = [];
        await act(() => root.render(createElement(PinnedProbe, { onIds: (next) => { ids = next; } })));
        expect(ids).toEqual(['pinned']);
        await act(() => root.render(createElement(Sidebar)));
        const row = button(container, t('navigation.pinned'));
        await click(row);
        expect(useUi.getState()).toMatchObject({ view: 'pinned', listCollapsed: false });
    });

    it('lists only notes whose blog projection is published or scheduled', async () => {
        const published = { ...note, id: 'published', title: 'Published' };
        const scheduled = { ...note, id: 'scheduled', title: 'Scheduled' };
        const draft = { ...note, id: 'draft', title: 'Draft' };
        useNotes.setState({ notes: { published, scheduled, draft } });
        useBlogNoteStatus.setState({ byNote: { published: 'published', scheduled: 'scheduled', draft: 'draft' }, loading: false, loaded: true });
        useUi.setState({ view: 'blog', folderId: null, searchList: false, listCollapsed: false, expandedFolders: [] });
        let ids: string[] = [];
        await act(() => root.render(createElement(PinnedProbe, { onIds: (next) => { ids = next; } })));
        expect(ids.sort()).toEqual(['published', 'scheduled']);
    });
});

describe('excluded tag filters', () => {
    const tagged = (id: string, tags: string[]): NoteSummary => ({ ...note, id, title: id, tags });

    function VisibleProbe({ onRender }: { onRender: (ids: string[]) => void }) {
        onRender(useVisibleNotes().map((item) => item.id));
        return null;
    }

    async function visible(): Promise<string[]> {
        let ids: string[] = [];
        await act(() => root.render(createElement(VisibleProbe, { onRender: (next) => { ids = next; } })));
        return ids.sort();
    }

    beforeEach(() => {
        useNotes.setState({
            notes: {
                plain: tagged('plain', []),
                work: tagged('work', ['work']),
                meeting: tagged('meeting', ['work/meeting']),
                fun: tagged('fun', ['fun']),
            },
            folders: [],
        });
        useUi.setState({ ...originalUi, view: 'all', folderId: null, tags: [], excludedTags: [] });
    });

    it('hides the whole subtree of an excluded tag', async () => {
        expect(await visible()).toEqual(['fun', 'meeting', 'plain', 'work']);
        useUi.getState().toggleTagExclusion('work');
        expect(await visible()).toEqual(['fun', 'plain']);
    });

    it('applies on top of a positive tag filter', async () => {
        useUi.getState().openView('tag', { tag: 'work' });
        expect(await visible()).toEqual(['meeting', 'work']);
        useUi.getState().toggleTagExclusion('work/meeting');
        expect(await visible()).toEqual(['work']);
    });

    it('toggling twice restores the list, and excluding a selected tag drops it from the selection', async () => {
        useUi.getState().openView('tag', { tag: 'work' });
        useUi.getState().toggleTagExclusion('work');
        expect(useUi.getState().tags).toEqual([]);
        expect(useUi.getState().view).toBe('all');
        expect(await visible()).toEqual(['fun', 'plain']);
        useUi.getState().toggleTagExclusion('work');
        expect(useUi.getState().excludedTags).toEqual([]);
        expect(await visible()).toEqual(['fun', 'meeting', 'plain', 'work']);
    });

    it('folds width and case variants onto one filter entry', async () => {
        const wide = '\uFF37\uFF2F\uFF32\uFF2B';
        useUi.getState().toggleTagExclusion(wide);
        expect(useUi.getState().excludedTags).toEqual([wide]);
        expect(await visible()).toEqual(['fun', 'plain']);
        useUi.getState().toggleTagExclusion('work');
        expect(useUi.getState().excludedTags).toEqual([]);
        expect(await visible()).toEqual(['fun', 'meeting', 'plain', 'work']);
    });

});

describe('note list window', () => {
    it('keeps mounted rows bounded and reveals the last note after scrolling', async () => {
        const many = Object.fromEntries(Array.from({ length: 100 }, (_, index) => {
            const id = `bulk-${index}`;
            return [id, { ...note, id, title: `Note ${index}`, folderId: null, excerpt: '', tags: [], updatedAt: 10 + index }];
        }));
        useNotes.setState({ ...originalNotes, folders: [], notes: many, tags: [], openNote: vi.fn(async () => undefined) });
        useUi.setState({ ...originalUi, listCollapsed: false, view: 'all', folderId: null, tags: [], selectedIds: [], searchList: false, dateFilter: null });
        await act(() => root.render(createElement(NoteList)));
        const list = container.querySelector<HTMLElement>('[data-note-list]')!;
        Object.defineProperty(list, 'clientHeight', { configurable: true, value: 400 })
        expect(container.querySelectorAll('[role="option"]').length).toBeLessThan(100)

        await act(async () => {
            Object.defineProperty(list, 'scrollTop', { configurable: true, writable: true, value: 100_000 })
            list.dispatchEvent(new Event('scroll'));
        })
        expect(container.querySelectorAll('[role="option"]').length).toBeLessThan(100)
        expect(list.textContent).toContain('Note 0')
        expect(list.textContent).not.toContain('Note 99')
    });
});

describe('note list keyboard accessibility', () => {
    it('exposes active descendant and selection while arrowing through the listbox', async () => {
        const base = { ...note, folderId: null, tags: [], excerpt: '' };
        const notes: Record<string, NoteSummary> = {
            a: { ...base, id: 'a', title: 'Alpha', updatedAt: 30 },
            b: { ...base, id: 'b', title: 'Beta', updatedAt: 20 },
            c: { ...base, id: 'c', title: 'Gamma', updatedAt: 10 },
        };
        const openNote = vi.fn(async (id: string) => { useUi.getState().setActiveNote(id); });
        useNotes.setState({ ...originalNotes, folders: [], notes, tags: [], openNote });
        useUi.setState({ ...originalUi, listCollapsed: true, view: 'all', folderId: null, tags: [], activeNoteId: 'a', selectedIds: [], searchList: false, dateFilter: null, sort: 'updated', order: 'desc' });
        await act(() => root.render(createElement(NoteList)));
        const list = container.querySelector<HTMLElement>('[data-note-list]')!;
        expect(list.getAttribute('role')).toBe('listbox');
        expect(list.getAttribute('aria-multiselectable')).toBe('true');
        expect(list.getAttribute('aria-activedescendant')).toBe('note-row-a');
        list.focus();
        await act(() => { list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
        expect(openNote).toHaveBeenLastCalledWith('b');
        expect(list.getAttribute('aria-activedescendant')).toBe('note-row-b');
        const second = container.querySelector<HTMLElement>('#note-row-b')!;
        expect(second.getAttribute('role')).toBe('option');
        expect(second.getAttribute('aria-selected')).toBe('true');
        expect(second.getAttribute('aria-current')).toBe('true');
        expect(container.querySelector('#note-row-a')?.getAttribute('aria-selected')).toBe('false');
    });
});

describe('the day filter on a narrow list', () => {
    const DAY = '2026-10-05';
    const noon = (day: number) => new Date(2026, 9, day, 12).getTime();

    async function renderFiltered(notes: Record<string, NoteSummary>) {
        useNotes.setState({ ...originalNotes, folders: [folder], notes, tags: [], openNote: vi.fn(async () => undefined) });
        useUi.setState({ ...originalUi, listCollapsed: true, view: 'all', folderId: null, tags: [], selectedIds: [], searchList: false, dateFilter: { start: DAY, end: DAY } });
        await act(() => root.render(createElement(NoteList)));
    }

    it('shows the day chip with its clear control where the desktop header is absent', async () => {
        await renderFiltered({ [note.id]: { ...note, updatedAt: noon(5) } });
        const chip = container.querySelector('[data-day-filter-chip]');
        expect(chip).toBeTruthy();
        expect(byLabel(chip!, t('notes.clear_day_filter'))).toBeTruthy();
    });

    it('clearing the chip on the narrow layout drops the filter', async () => {
        await renderFiltered({ [note.id]: { ...note, updatedAt: noon(5) } });
        await click(byLabel(container, t('notes.clear_day_filter')));
        expect(useUi.getState().dateFilter).toBeNull();
    });

    it('names the day filter in the empty state instead of offering a new note', async () => {
        await renderFiltered({ [note.id]: { ...note, updatedAt: noon(6) } });
        expect(container.textContent).toContain(t('notes.no_notes_on_this_day'));
        expect(container.textContent).not.toContain(t('notes.no_notes_yet'));
        expect(container.textContent).not.toContain(t('common.new_note'));
    });

});

describe('list header create actions', () => {
    it('keeps the extra note types behind one menu', async () => {
        vi.stubGlobal('matchMedia', (query: string) => ({
            matches: query.includes('768px'),
            media: query,
            onchange: null,
            addListener() {},
            removeListener() {},
            addEventListener() {},
            removeEventListener() {},
            dispatchEvent: () => false,
        }));
        useNotes.setState({ ...originalNotes, folders: [folder], notes: { [note.id]: note }, tags: [], openNote: vi.fn(async () => undefined) });
        useUi.setState({ ...originalUi, listCollapsed: false, view: 'all', folderId: null, activeNoteId: note.id, tags: [], selectedIds: [], searchList: false, dateFilter: null });
        await act(() => root.render(createElement(NoteList)));
        const labels = [...container.querySelectorAll('button')].map((element) => element.getAttribute('aria-label'));
        expect(labels).toContain(t('notes.new_other_types'));
        expect(labels).not.toContain(t('common.new_drawing'));
        expect(labels).not.toContain(t('common.new_ink'));
        expect(labels).not.toContain(t('common.new_mindmap'));
        await click(byLabel(container, t('notes.new_other_types')));
        const menu = document.querySelector('[role="menu"]')!;
        for (const label of [t('common.new_drawing'), t('common.new_ink'), t('common.new_mindmap')])
            expect(menu.textContent).toContain(label);
    });
});

describe('folder tree states', () => {    async function renderEmpty(state: Partial<ReturnType<typeof useNotes.getState>>) {
        useNotes.setState({ ...originalNotes, folders: [], notes: {}, tags: [], hydrated: true, loadError: null, ...state });
        useUi.setState({ ...originalUi, listCollapsed: true, view: 'all', folderId: null, activeNoteId: null, expandedFolders: [], searchList: false });
        await act(() => root.render(createElement(Sidebar)));
    }

    it('shows a loading placeholder instead of the create button before the library arrives', async () => {
        await renderEmpty({ hydrated: false });
        expect(container.querySelector('[role="status"]')?.textContent).toContain(t('common.loading'));
        expect(container.textContent).not.toContain(t('sidebar.create_first_folder'));
    });

    it('explains a failed load and retries it', async () => {
        const bootstrap = vi.fn(async () => undefined);
        await renderEmpty({ hydrated: false, loadError: 'offline', bootstrap });
        const alert = container.querySelector('[role="alert"]')!;
        expect(alert.textContent).toContain(t('sidebar.folders_unavailable'));
        await click(byLabel(alert, t('common.retry')));
        expect(bootstrap).toHaveBeenCalledOnce();
    });

    it('offers the first folder only once the library has arrived empty', async () => {
        await renderEmpty({});
        expect(container.textContent).toContain(t('sidebar.create_first_folder'));
    });
});
