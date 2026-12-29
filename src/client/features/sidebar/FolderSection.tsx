import { APP_SHORTCUTS } from '../../lib/shortcuts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Brush, CheckSquare, ChevronsDownUp, ChevronsUpDown, FilePlus2, FileText, FolderPlus, Lock, MoreHorizontal, Network, PenLine, Pin, Settings2, SortAsc, Star } from 'lucide-react';
import { cn } from '../../lib/cn';
import { numericCollator } from '../../lib/collator';
import { Button, IconButton } from '../../components/primitives';
import { Menu, Tooltip, useContextMenu, type MenuItem } from '../../components/overlay';
import { useUi } from '../../store/ui';
import { useDropState } from '../../lib/drop-state';
import { createContextualNote, useNotes, type FolderNode } from '../../store/notes';
import { useFolderTree, useNavigationCounts, useTodoNoteCount } from '../../store/notes-selectors';
import { TODO_TREE } from '../../lib/calendar-tree';
import { isBlogPublished, useBlogNoteStatus } from '../../store/blog-note-status';
import { folderMoveExclusions, folderPath, openFolderView } from '../../lib/folders';
import { searchFolders } from '../../lib/folder-search';
import { compileQuery, queryMatches } from '../../lib/query-match';
import { isImeComposing } from '../../lib/ime';
import { FilterInput } from '../../components/FilterInput';
import { usePinyinVersion } from '../../lib/pinyin';
import { setInboxFolderId, useFolderPreferences } from '../../lib/folder-prefs';
import { saveCalendarPrefs, useCalendarTreePreferences } from '../../lib/calendar-prefs';
import { exportFolderAsZip } from '../../lib/export-folder';
import { FOLDER_DRAG_TYPE, isNoteDrag, leftDropTarget, moveNotesToFolder, readDraggedNoteIds, restoreNoteFolders } from '../../lib/note-drag';
import { FolderPicker } from "@/features/folders/FolderPicker";
import { useTreeRovingTabIndex } from '../../lib/tree';
import { t, useLocale } from "../../lib/i18n";
import { ExplorerNote, groupExplorerNotes } from './ExplorerNote';
import { TemplateQuickActions } from "@/features/templates/quick-actions";
import { CalendarTree, InboxTree, isDropBlockedTarget } from './virtual-tree';
import { useBreakpoint } from '../../lib/hooks';
import { lockVaultFromMenu } from "@/features/notes/note-lock-actions";
import { IS_DEMO_MODE } from '../../lib/runtime';
import { ViewItem } from './ViewItem';
import { offlineGateMenuItem, useOfflineGate } from "@/features/notes/offline-notes";
import { FolderRow, type FolderRowSearch } from './FolderRow';
import { useCanHover } from '../../lib/hooks';
import { useSidebarDensity } from './sidebar-density';


/**
 * How long a folder keeps its "just created" mark.
 *
 * The mark is what plays the row's entry animation and draws the folder icon, and the draw is the slow
 * of them — `ink-draw` runs 760ms with a 90ms delay on the second stroke in `app.css`. So this outlives
 * the animations rather than timing them: cleared at the draw's own length the mark would vanish while
 * the icon was still being traced, and the row would spend the rest of the second looking like every
 * other row without having finished saying it is new.
 */
const NEW_FOLDER_MARK_MS = 1000;

function FolderTreePlaceholder({ creating, onCreate }: {
    creating: boolean;
    onCreate: () => void;
}) {
    const touch = useSidebarDensity() === 'touch';
    const hydrated = useNotes((state) => state.hydrated);
    const loadError = useNotes((state) => state.loadError);
    const { offline, reason: offlineReason } = useOfflineGate();
    if (loadError) {
        return (<div role="alert" className="mt-1 space-y-2 rounded-[var(--r-md)] px-2 py-2">
          <p className="text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t("sidebar.folders_unavailable")}</p>
          <Button size="sm" variant="secondary" onClick={() => void useNotes.getState().bootstrap()}>{t("common.retry")}</Button>
        </div>);
    }
    if (!hydrated) {
        return (<div role="status" className="mt-1 px-2 py-1">
          <span className="sr-only">{t("common.loading")}</span>
          <div aria-hidden="true" className="space-y-1.5">
            {['w-3/4', 'w-2/3', 'w-1/2', 'w-3/5'].map((width) => (<div key={width} className={cn('skeleton h-3 rounded-[var(--r-xs)]', width)}/>))}
          </div>
        </div>);
    }
    return (<button
        type="button" disabled={creating || offline} title={offline ? offlineReason : undefined}
        onClick={() => { if (!offline) onCreate(); }}
        className={cn('mt-0.5 flex w-full items-center gap-2 rounded-[var(--r-md)] px-2 text-[length:var(--text-12)] text-[var(--text-quaternary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)] disabled:pointer-events-none disabled:opacity-45', touch ? 'h-11' : 'h-10 md:h-[30px]')}>
        <FolderPlus size={13}/>{t("sidebar.create_first_folder")}</button>);
}

function CollectionCell({ icon, label, active, onSelect, count }: {
    icon: React.ReactNode;
    label: string;
    active: boolean;
    onSelect: () => void;
    count?: number;
}) {
    const accessibleLabel = typeof count === 'number'
        ? t("sidebar.collection_count", { value0: label, value1: count })
        : label;
    return (<button type="button" aria-label={accessibleLabel} aria-current={active ? 'page' : undefined} onClick={onSelect} className={cn('relative flex h-11 min-w-0 flex-1 flex-col items-center justify-center gap-[var(--sp-0-5)] rounded-[var(--r-md)] px-0.5 md:h-10', 'transition-colors duration-[var(--dur-fast)]', active
        ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]')}>
      <span className="flex items-center gap-[var(--sp-1)]">
        <span className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}>{icon}</span>
        {typeof count === 'number' && (<span
          aria-hidden="true"
          className={cn(
            'flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-[var(--bg-inset)] px-1 text-[length:var(--text-10)] font-semibold leading-none tabular',
            count > 0 ? 'text-[var(--text-secondary)]' : 'text-[var(--text-quaternary)]',
          )}>{count > 99 ? '99+' : count}</span>)}
      </span>
      <span className="max-w-full min-w-0 truncate text-[length:var(--text-11)] font-medium">{label}</span>
    </button>);
}
/**
 * The todo folder's entry in the panel's quick-filter row.
 *
 * It opens the folder as a list instead of holding its period tree open inside the panel: the tree is
 * what made the row below the toolbar as tall as the report, and the list is where a reader works
 * through the day's items anyway.
 */
function TodoFilterCell() {
    const active = useUi((s) => s.view === 'folder' && s.folderId === TODO_TREE.rootId);
    const count = useTodoNoteCount();
    return <CollectionCell icon={<CheckSquare size={14}/>} label={t("sidebar.todo_folder")} active={active} count={count} onSelect={() => useUi.getState().openView('folder', { folderId: TODO_TREE.rootId })}/>;
}
function BlogFilterCell({ count }: { count: number }) {
    const active = useUi((s) => s.view === 'blog');
    return <CollectionCell icon={<BookOpen size={14}/>} label={t("navigation.blog")} active={active} count={count} onSelect={() => useUi.getState().openView('blog')}/>;
}
export function FolderSection({ mobile = false }: { mobile?: boolean }) {
    const locale = useLocale();
    const canHover = useCanHover();
    const canOpenToSide = useBreakpoint() === 'desktop';
    const tree = useFolderTree();
    const treeRef = useTreeRovingTabIndex();
    const unfiledTreeRef = useTreeRovingTabIndex();
    const folders = useNotes((s) => s.folders ?? []);
    const notes = useNotes((s) => s.notes);
    const notesByFolder = useMemo(() => groupExplorerNotes(notes, folders, locale), [notes, folders, locale]);
    const activeNoteId = useUi((s) => s.activeNoteId);
    const activeFolderId = activeNoteId ? notes[activeNoteId]?.folderId : null;
    useEffect(() => {
        const path = folderPath(folders, activeFolderId ?? null);
        for (const folder of path) useUi.getState().expandFolder(folder.id);
    }, [activeNoteId, activeFolderId, folders]);
    const createFolder = useNotes((s) => s.createFolder);
    const patchFolder = useNotes((s) => s.patchFolder);
    const expandFolder = useUi((s) => s.expandFolder);
    const expandedFolders = useUi((s) => s.expandedFolders);
    const openPanel = useUi((s) => s.openPanel);
    const toast = useUi((s) => s.toast);
    const { offline, reason: offlineReason } = useOfflineGate();
    const offlineGate = offlineGateMenuItem(offline, offlineReason);
    const [creating, setCreating] = useState(false);
    const creatingRef = useRef(false);
    const createdTimerRef = useRef<number>(0);
    const [createdFolderId, setCreatedFolderId] = useState<string | null>(null);
    const movingIdsRef = useRef(new Set<string>());
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [movingId, setMovingId] = useState<string | null>(null);
    const [rootDropping, setRootDropping] = useDropState(false);
    const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
    const [folderText, setFolderText] = useState('');
    const filtering = Boolean(folderText.trim());
    const pinyinVersion = usePinyinVersion();
    const folderQuery = useMemo(() => compileQuery(folderText), [folderText, pinyinVersion]);
    const notesOfFolder = useMemo(() => (folderId: string) => notesByFolder.get(folderId) ?? [], [notesByFolder]);
    const unfiledNotes = useMemo(() => notesByFolder.get(null) ?? [], [notesByFolder]);
    const searchedFolders = useMemo(() => searchFolders(tree, folderQuery, notesOfFolder), [tree, folderQuery, notesOfFolder, pinyinVersion]);
    const unfiledMatches = useMemo(() => filtering ? unfiledNotes.filter((note) => queryMatches(folderQuery, note.title)) : [], [unfiledNotes, folderQuery, filtering, pinyinVersion]);
    const notesMatched = searchedFolders.noteShown + unfiledMatches.length;
    const folderSearch: FolderRowSearch = { open: filtering, matched: searchedFolders.matched, whole: searchedFolders.whole, notes: searchedFolders.notes, query: folderQuery };
    const headerRef = useRef<HTMLDivElement>(null);
    const headerMenu = useContextMenu();
    const { inboxFolderId } = useFolderPreferences();
    const { calendarVisible, todoVisible, inboxVisible } = useCalendarTreePreferences();
    const counts = useNavigationCounts();
    const blogByNote = useBlogNoteStatus((s) => s.byNote);
    const blogCount = useMemo(() => Object.values(blogByNote).filter(isBlogPublished).length, [blogByNote]);
    useEffect(() => { void useBlogNoteStatus.getState().load(); }, []);
    const view = useUi((s) => s.view);
    const openView = useUi((s) => s.openView);
    useEffect(() => () => window.clearTimeout(createdTimerRef.current), []);
    const create = (parentId: string | null) => {
        if (offline || creatingRef.current)
            return;
        creatingRef.current = true;
        setCreating(true);
        const startingUi = useUi.getState();
        const startingNavigation = {
            view: startingUi.view,
            folderId: startingUi.folderId,
            tags: startingUi.tags,
            activeNoteId: startingUi.activeNoteId,
        };
        try {
            const folderId = createFolder({ parentId });
            if (!folderId)
                return;
            window.clearTimeout(createdTimerRef.current);
            setCreatedFolderId(folderId);
            createdTimerRef.current = window.setTimeout(() => setCreatedFolderId(null), NEW_FOLDER_MARK_MS);
            const currentUi = useUi.getState();
            if (currentUi.view === startingNavigation.view &&
                currentUi.folderId === startingNavigation.folderId &&
                currentUi.tags === startingNavigation.tags &&
                currentUi.activeNoteId === startingNavigation.activeNoteId) {
                if (parentId)
                    expandFolder(parentId);
                if (!mobile) useUi.getState().openExplorer(folderId);
                setRenamingId(folderId);
            }
        }
        finally {
            queueMicrotask(() => {
                creatingRef.current = false;
                setCreating(false);
            });
        }
    };
    const move = (id: string, parentId: string | null, beforeId: string | null) => {
        if (offline || movingIdsRef.current.has(id))
            return false;
        movingIdsRef.current.add(id);
        try {
            if (!patchFolder(id, { parentId, beforeId }))
                return false;
            if (parentId)
                expandFolder(parentId);
            return true;
        }
        catch {
            return false;
        }
        finally {
            movingIdsRef.current.delete(id);
        }
    };
    const movingFolder = movingId ? folders.find((folder) => folder.id === movingId) ?? null : null;
    const excludedMoveTargets = useMemo(() => movingId ? folderMoveExclusions(folders, movingId) : undefined, [folders, movingId]);
    const parentFolderIds = useMemo(() => folders
        .filter((folder) => folders.some((child) => child.parentId === folder.id))
        .map((folder) => folder.id), [folders]);
    const allExpanded = parentFolderIds.length > 0 && parentFolderIds.every((id) => expandedFolders.includes(id));
    const toggleAllExpanded = () => {
        if (allExpanded)
            useUi.setState((state) => ({ expandedFolders: state.expandedFolders.filter((id) => !parentFolderIds.includes(id)) }));
        else
            useUi.setState((state) => ({ expandedFolders: [...new Set([...state.expandedFolders, ...parentFolderIds])] }));
    };
    const sortSiblings = (ordered: FolderNode[]) => {
        if (offline)
            return;
        const collator = numericCollator(locale);
        const target = ordered.toSorted((a, b) => collator.compare(a.name, b.name) || a.id.localeCompare(b.id));
        if (target.every((node, index) => node.id === ordered[index]?.id))
            return;
        for (const node of target)
            patchFolder(node.id, { beforeId: null });
        toast({ title: t("folders.sorted_by_name"), tone: 'success' });
    };
    const dropNotes = (noteIds: string[], folderId: string | null) => {
        if (offline)
            return;
        void (async () => {
            const previous = await moveNotesToFolder(noteIds, folderId);
            if (previous.length === 0)
                return;
            const name = folderId ? folders.find((folder) => folder.id === folderId)?.name ?? '' : t("navigation.unfiled");
            toast({
                title: t("folders.moved_value0_to_value1", { value0: previous.length, value1: name }),
                tone: 'success',
                action: { label: t("common.undo"), run: () => void restoreNoteFolders(previous) },
            });
        })();
    };
    const exportZip = (node: FolderNode) => {
        toast({ title: t("folders.export_zip_preparing"), tone: 'default' });
        void exportFolderAsZip(node.id).then((result) => {
            toast({
                title: result.count === 0 ? t("folders.export_zip_empty") : t("folders.export_zip_success", { value0: result.count }),
                tone: result.count === 0 ? 'default' : 'success',
            });
        }, () => toast({ title: t("common.export_failed"), tone: 'danger' }));
    };
    const toggleInbox = (node: FolderNode) => {
        if (inboxFolderId === node.id) {
            setInboxFolderId(null);
            toast({ title: t("folders.inbox_cleared_toast"), tone: 'default' });
            return;
        }
        setInboxFolderId(node.id);
        toast({ title: t("folders.inbox_set_toast", { value0: node.name }), tone: 'success' });
    };
    const headerMenuItems: MenuItem[] = [
        { id: 'new-drawing', label: t("common.new_drawing"), icon: <Brush size={13}/>, onSelect: () => void useNotes.getState().createExcalidrawNote() },
        { id: 'new-ink', label: t("common.new_ink"), icon: <PenLine size={13}/>, onSelect: () => void useNotes.getState().createInkNote() },
        { id: 'new-mindmap', label: t("common.new_mindmap"), icon: <Network size={13}/>, onSelect: () => void useNotes.getState().createMindmapNote() },
        { id: 'new-folder', label: t("common.new_folder"), icon: <FolderPlus size={13}/>, separatorBefore: true, ...offlineGate, onSelect: () => void create(null) },
        { id: 'manage', label: t("folders.manage_folders"), icon: <Settings2 size={13}/>, onSelect: () => openPanel('folders') },
        ...(IS_DEMO_MODE ? [] : [{ id: 'lock-vault', label: t("notelock.vault_lock_title"), icon: <Lock size={13}/>, separatorBefore: true, onSelect: () => void lockVaultFromMenu() }]),
        { id: 'expand-all', label: allExpanded ? t("folders.collapse_all") : t("folders.expand_all"), icon: allExpanded ? <ChevronsDownUp size={13}/> : <ChevronsUpDown size={13}/>, disabled: parentFolderIds.length === 0, onSelect: toggleAllExpanded },
        { id: 'sort', label: t("folders.sort_by_name"), icon: <SortAsc size={13}/>, disabled: tree.length < 2, ...offlineGate, onSelect: () => sortSiblings(tree) },
        {
            id: 'show-todo',
            label: t("sidebar.todo_folder"),
            checked: todoVisible,
            separatorBefore: true,
            onSelect: () => saveCalendarPrefs({ todoVisible: !todoVisible }),
        },
        { id: 'show-calendar', label: t("sidebar.calendar_folder"), checked: calendarVisible, onSelect: () => saveCalendarPrefs({ calendarVisible: !calendarVisible }) },
        { id: 'show-inbox', label: t("sidebar.inbox_folder"), checked: inboxVisible, onSelect: () => saveCalendarPrefs({ inboxVisible: !inboxVisible }) },
    ];
    return (<>
      <section id="sidebar-folders" className={cn('rounded-[var(--r-md)]', rootDropping && 'ring-1 ring-[var(--accent)]')} onDragOverCapture={(event) => {
            if (offline)
                return;
            if (!event.dataTransfer.types.includes(FOLDER_DRAG_TYPE) && !isNoteDrag(event))
                return;
            if ((event.target instanceof Element && event.target.closest('[data-folder-drop-target]')) || isDropBlockedTarget(event.target)) {
                setRootDropping(false);
                return;
            }
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setRootDropping(true);
        }} onDragLeave={(event) => {
            if (leftDropTarget(event))
                setRootDropping(false);
        }} onDrop={(event) => {
            if (offline) {
                event.preventDefault();
                setRootDropping(false);
                return;
            }
            const noteIds = readDraggedNoteIds(event);
            if (noteIds.length > 0) {
                event.preventDefault();
                setRootDropping(false);
                dropNotes(noteIds, null);
                return;
            }
            const folderId = event.dataTransfer.getData(FOLDER_DRAG_TYPE);
            if (!folderId)
                return;
            event.preventDefault();
            setRootDropping(false);
            const dropped = folders.find((folder) => folder.id === folderId);
            if (!dropped || !move(folderId, null, null))
                return;
            const previousParent = dropped.parentId ?? null;
            toast({
                title: t("folders.moved_to_root", { value0: dropped.name }),
                tone: 'success',
                action: { label: t("common.undo"), run: () => void move(folderId, previousParent, null) },
            });
        }}>
      {/* Everything that decides or frames what the tree shows is one pinned block: the toolbar, the
          filter box, the view entries and the calendar and inbox folders. They stay put while the
          folder tree itself scrolls, because a reader reaching for one of them has to reach it from
          wherever in the tree they are. */}
      <div className="sidebar-chrome bg-[var(--bg-sunken)]">
      <div ref={headerRef} data-folder-head className={cn('group/head flex items-center', mobile ? 'justify-between pr-1' : 'justify-center')} onContextMenu={(event) => {
            setHeaderMenuOpen(false);
            headerMenu.onContextMenu(event);
        }}>
        {mobile && <button data-navigation-item type="button" onClick={() => useUi.getState().openView('all')} className="min-h-11 rounded-lg px-2 text-left text-[length:var(--text-13)] text-[var(--accent)]">{t('navigation.all_notes')}</button>}
        <div className="flex shrink-0 items-center">
        <TemplateQuickActions iconSize={13}/>
        <Tooltip label={t("common.new_note")} combo={APP_SHORTCUTS.newNote}>
          <IconButton label={t("common.new_note")} size="sm" onClick={() => void createContextualNote()}><FilePlus2 size={13}/></IconButton>
        </Tooltip>
        <Tooltip label={t("common.more_actions")}>
          <IconButton label={t("common.more_actions")} size="sm" onClick={() => setHeaderMenuOpen(true)} className={cn('opacity-100 transition-opacity', canHover && 'opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100')}>
            <MoreHorizontal size={13}/>
          </IconButton>
        </Tooltip>
        </div>
      </div>

      {(tree.length > 0 || unfiledNotes.length > 0) && (<>
        <FilterInput
          value={folderText}
          onChange={setFolderText}
          query={folderQuery}
          label={t("folders.search")}
          placeholder={t("folders.filter_placeholder")}
          data-folder-filter
          onKeyDown={(event) => {
                        if (isImeComposing(event))
                            return;
                        // Enter opens what the reader was about to click: the first row the filter has.
                        if (event.key !== 'Enter')
                            return;
                        const folder = searchedFolders.nodes[0];
                        const note = unfiledMatches[0];
                        if (!folder && !note)
                            return;
                        event.preventDefault();
                        if (folder)
                            openFolderView(folders, folder.id);
                        else
                            void useNotes.getState().openNote(note!.id);
                    }}
        />
        {filtering && (searchedFolders.shown > 0 || notesMatched > 0) && (<p
          data-folder-match-count
          className="px-2 pt-1 text-[length:var(--text-10-5)] tabular text-[var(--text-quaternary)]"
        >{notesMatched > 0 ? t("folders.note_match_count", { value0: searchedFolders.shown, value1: notesMatched }) : t("folders.match_count", { value0: searchedFolders.shown })}</p>)}
      </>)}

      {!filtering && (<>
        {/* The phone's own header already carries this entry, so the row is the desktop's. */}
        <div data-quick-filters className="mt-0.5 flex items-center gap-1">
          {todoVisible && <TodoFilterCell/>}
          <BlogFilterCell count={blogCount}/>
          <CollectionCell icon={<Star size={14}/>} label={t("navigation.favorites")} active={view === 'starred'} count={counts.starred} onSelect={() => openView('starred')}/>
          <CollectionCell icon={<Pin size={14}/>} label={t("navigation.pinned")} active={view === 'pinned'} count={counts.pinned} onSelect={() => openView('pinned')}/>
        </div>
        {!mobile && (<ViewItem icon={<FileText size={14}/>} label={t("navigation.all_notes")} view="all" count={counts.all} active={view === 'all'} onSelect={openView}/>)}
      </>)}
      </div>
      {/* Calendar and inbox folders scroll with the tree in the single panel scroller; keeping them
          out of the pinned chrome avoids a nested 40vh scroll area and preserves tree height. */}
      <CalendarTree />
      <InboxTree />
      {tree.length === 0 && !filtering ? <FolderTreePlaceholder creating={creating} onCreate={() => void create(null)}/> : null}
      {filtering && searchedFolders.nodes.length === 0 && unfiledMatches.length === 0 ? (<p data-folder-no-match className="px-2 py-2 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t("folders.no_match")}</p>) : null}
        <div ref={treeRef} role="tree" aria-label={t("navigation.folder")} className="mt-0.5 space-y-px">
          {searchedFolders.nodes.map((node, index) => (<FolderRow
            key={node.id} node={node} notesByFolder={notesByFolder} mobile={mobile} canOpenToSide={canOpenToSide}
            siblings={searchedFolders.nodes} index={index} parentNode={null} parentSiblings={[]}
            onCreateChild={create} onMove={move} onChooseParent={setMovingId} rootTree={tree}
            onSortSiblings={sortSiblings} onExportZip={exportZip} onDropNotes={dropNotes} onToggleInbox={toggleInbox}
            createdFolderId={createdFolderId} renamingId={renamingId} onStartRename={setRenamingId}
            onFinishRename={() => setRenamingId(null)} search={folderSearch}
          />))}
        </div>
      {unfiledMatches.length > 0 && (<><p data-unfiled-label className="px-2 pt-2 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t("navigation.unfiled")}</p>
        <div ref={unfiledTreeRef} role="tree" aria-label={t("navigation.unfiled")} className="mt-0.5 space-y-px" data-unfiled-matches>
          {unfiledMatches.map((note, index) => <ExplorerNote key={note.id} note={note} depth={0} canOpenToSide={canOpenToSide} setSize={unfiledMatches.length} posInSet={index + 1} highlight={folderQuery}/>)}
        </div></>)}
      </section>
      <FolderPicker open={Boolean(movingFolder)} title={t("folders.choose_parent")} folders={folders} currentId={movingFolder?.parentId ?? null} excludedIds={excludedMoveTargets} onSelect={(parentId) => {
            if (movingId)
                void move(movingId, parentId, null);
        }} onClose={() => setMovingId(null)}/>
      <Menu anchor={headerRef} open={headerMenuOpen} onClose={() => setHeaderMenuOpen(false)} items={headerMenuItems}/>
      {headerMenu.point && (<Menu anchor={headerMenu.point} open onClose={headerMenu.close} items={headerMenuItems}/>)}
    </>);
}
