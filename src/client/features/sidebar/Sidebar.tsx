import { APP_SHORTCUTS } from '../../lib/shortcuts';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArrowDown, ArrowUp, ArrowUpDown, BookOpen, Brush, CheckSquare, ChevronRight, ChevronsDownUp, ChevronsUpDown, CornerUpLeft, Download, FilePlus2, FileText, FolderInput, FolderPlus, Inbox, KeyRound, LayoutTemplate, Lock, LogOut, Moon, MoreHorizontal, Network, Palette, PanelLeft, PanelLeftClose, Pencil, PenLine, Pin, ScanSearch, Settings, Settings2, Smile, SortAsc, Sparkles, SquareChevronRight, Star, Sun, Trash2, WandSparkles, Waypoints, Zap, } from 'lucide-react';import { LIMITS } from '@shared/constants';
import type { NoteSummary, ViewKind } from '@shared/types';
import { cn } from '../../lib/cn';
import { numericCollator } from '../../lib/collator';
import { Avatar, Button, IconButton, Logo, SectionLabel } from '../../components/primitives';
import { commitOnEnter } from '../../components/form';
import { Menu, MenuSubmenuList, Tooltip, confirm, useContextMenu, type MenuItem } from '../../components/overlay';
import { switchThemeWithTransition, useUi } from '../../store/ui';
import { useQuickAdd } from '../../store/quickadd';
import { useSession } from '../../store/session';
import { useUpdate } from '../../store/update';
import { useDropState } from '../../lib/drop-state';
import { createContextualNote, useFolderTree, useNavigationCounts, useNotes, useTodoNoteCount, type FolderNode } from '../../store/notes';
import { isBlogPublished, useBlogNoteStatus } from '../blog/status';
import { folderMoveExclusions, folderPath, folderPathLabel, openFolderView } from '../../lib/folders';
import { searchFolders } from '../../lib/folder-search';
import { splitByRanges } from '../../lib/fuzzy';
import { compileQuery, queryMatches, type Query } from '../../lib/query-match';
import { isImeComposing } from '../../lib/ime';
import { FilterInput } from '../../components/FilterInput';
import { usePinyinVersion } from '../../lib/pinyin';
import { setInboxFolderId, useFolderPreferences } from '../../lib/folder-prefs';
import { saveCalendarPrefs, useCalendarTreePreferences } from '../../lib/calendar-prefs';
import { exportFolderAsZip } from '../../lib/export-folder';
import { FOLDER_DRAG_TYPE, isNoteDrag, leftDropTarget, moveNotesToFolder, readDraggedNoteIds, restoreNoteFolders } from '../../lib/note-drag';
import { FolderPicker } from '../folders/FolderPicker';
import { FolderColorMenu, FolderIconMenu } from '../folders/FolderAppearanceMenus';
import { FolderMoveMenu } from '../folders/FolderMoveMenu';
import { openTemplaterPickerForFolder } from '../templater/picker-request';
import { useLintFolderMenuItems } from '../linter/useLintMenuItems';
import { treeIndent, treeItemProps, useTreeChildrenMount, useTreeKeyboard, useTreeRovingTabIndex } from '../../lib/tree';
import { SidebarTags } from '../tags/SidebarTags';
import { SidebarRecent } from './SidebarRecent';
import { SidebarVersions } from './SidebarVersions';
import { SidebarOutlinks } from './SidebarOutlinks';
import { BacklinksPanel } from '../workspace/BacklinksPanel';
import { SIDEBAR_PANEL_ID, SidebarTabStrip, tabId } from './SidebarTabs';
import { t, useLocale } from "../../lib/i18n";
import { SearchButton } from '../shell/SearchButton';
import { OmnisearchEntry, useOmnisearchEntryEnabled } from '../omnisearch/OmnisearchEntry';
import { openOmnisearch } from '../omnisearch/store';
import { ExplorerNote, groupExplorerNotes } from './ExplorerNote';
import { WindowedNoteRows } from './windowed-note-rows';
import { FolderMotionIcon } from '../../components/FolderMotionIcon';
import { TemplateQuickActions } from '../templates/quick-actions';
import { CalendarTree, InboxTree, isDropBlockedTarget } from './virtual-tree';
import { TODO_TREE } from '../../lib/calendar-tree';
import { SidebarCalendar } from './sidebar-calendar';
import { useBreakpoint } from '../../lib/hooks';
import { startChatAboutFolder } from '../chat/start-chat';
import { summarizeFolder } from '../chat/folder-summary';
import { decryptFolderFromMenu, lockFolderFromMenu, lockVaultFromMenu } from '../notes/note-lock-actions';
import { IS_DEMO_MODE } from '../../lib/runtime';
// The graph canvas and its scene maths are only needed once a reader opens that tab, and the
// sidebar rides in the first bundle.
const LocalGraphPanel = lazy(() => import('../graph/LocalGraphPanel').then((m) => ({ default: m.LocalGraphPanel })));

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

export function Sidebar({ collapsed = false, onCollapse, }: {
    collapsed?: boolean;
    onCollapse?: () => void;
}) {
    const view = useUi((s) => !s.listCollapsed && !s.searchList ? s.view : null);
    const openView = useUi((s) => s.openView);
    const sidebarTab = useUi((s) => s.sidebarTab);
    const activeNoteId = useUi((s) => s.activeNoteId);
    const openPanel = useUi((s) => s.openPanel);
    const counts = useNavigationCounts();
    return (<>
        {collapsed ? <SidebarRail onExpand={onCollapse}/> : (<aside className="flex h-full min-h-0 flex-col bg-[var(--bg-sunken)]">
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3">
        <Logo size={24}/>
        <div className="flex shrink-0 items-center gap-0.5">
          <SearchButton variant="header"/>
          <CommandPaletteEntry/>
          <OmnisearchEntry onCollapse={Boolean(onCollapse)}/>
          {onCollapse && (<Tooltip label={t("sidebar.collapse_navigation")}>
              <IconButton label={t("sidebar.collapse_navigation")} size="sm" onClick={onCollapse}>
                <PanelLeftClose size={15}/>
              </IconButton>
            </Tooltip>)}
        </div>
      </header>

      <div className="min-h-0 shrink overflow-y-auto px-2 pt-2 pb-1" data-sidebar-fixed>
        <SidebarCalendar />
      </div>

      <SidebarTabStrip />

      <div id={SIDEBAR_PANEL_ID} role="tabpanel" aria-labelledby={tabId(sidebarTab)} className={cn('mt-1 min-h-[10rem] flex-1 px-2 pb-4', sidebarTab === 'graph' ? 'flex flex-col overflow-hidden' : 'overflow-y-auto')}>
        {sidebarTab === 'library' && <FolderSection />}
        {sidebarTab === 'tags' && <SidebarTags />}
        {sidebarTab === 'recent' && <SidebarRecent />}
        {sidebarTab === 'backlinks' && (activeNoteId
          ? <BacklinksPanel noteId={activeNoteId} fill/>
          : <NoNotePanel label={t("common.backlinks")} message={t("sidebar.links_no_note")}/>)}
        {sidebarTab === 'outlinks' && <SidebarOutlinks />}
        {sidebarTab === 'history' && <SidebarVersions />}
        {sidebarTab === 'graph' && (activeNoteId ? (<Suspense fallback={<PanelLoading/>}><LocalGraphPanel noteId={activeNoteId} fill onOpenFullGraph={() => openPanel('graph')}/></Suspense>) : <NoNotePanel label={t("graph.local_graph")} message={t("sidebar.graph_no_note")}/>)}
      </div>

      <div className="shrink-0 space-y-px border-t border-[var(--border-subtle)] px-2 py-2">
        <ViewItem icon={<Archive size={14}/>} label={t("navigation.archive")} view="archived" count={counts.archived} active={view === 'archived'} onSelect={openView}/>
        <ViewItem icon={<Trash2 size={14}/>} label={t("navigation.trash")} view="trash" count={counts.trash} active={view === 'trash'} onSelect={openView}/>
      </div>

      <div className="shrink-0 border-t border-[var(--border-subtle)] p-2">
        <SidebarAccount />
      </div>
        </aside>)}
    </>);
}
function NoNotePanel({ label, message }: {
    label: string;
    message: string;
}) {
    return (<>
      <SectionLabel>{label}</SectionLabel>
      <p className="px-2 py-3 text-[length:var(--text-12)] leading-relaxed text-[var(--text-quaternary)]">{message}</p>
    </>);
}
function PanelLoading() {
    return <p className="px-2 py-3 text-[length:var(--text-12)] text-[var(--text-quaternary)]">{t("common.loading")}</p>;
}
function FolderTreePlaceholder({ creating, onCreate }: {
    creating: boolean;
    onCreate: () => void;
}) {
    const hydrated = useNotes((state) => state.hydrated);
    const loadError = useNotes((state) => state.loadError);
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
    return (<button type="button" disabled={creating} onClick={onCreate} className="mt-0.5 flex h-10 w-full items-center gap-2 rounded-[var(--r-md)] px-2 text-[length:var(--text-12)] text-[var(--text-quaternary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)] disabled:pointer-events-none disabled:opacity-45 md:h-[30px]">
        <FolderPlus size={13}/>{t("sidebar.create_first_folder")}</button>);
}
function SidebarRail({ onExpand }: {
    onExpand?: () => void;
}) {
    const view = useUi((s) => !s.listCollapsed && !s.searchList ? s.view : null);
    const panel = useUi((s) => s.panel);
    const togglePanel = useUi((s) => s.togglePanel);
    const openView = useUi((s) => s.openView);
    const quickAddOn = useQuickAdd((s) => s.settings.enabled);
    return (<aside className="flex h-full min-h-0 flex-col items-center bg-[var(--bg-sunken)]">
      <div className="flex h-11 w-full shrink-0 items-center justify-center border-b border-[var(--border-subtle)]">
        <Tooltip label={t("sidebar.expand_navigation")} side="right">
          <IconButton label={t("sidebar.expand_navigation")} onClick={onExpand}>
            <PanelLeft size={16}/>
          </IconButton>
        </Tooltip>
      </div>

      <div className="flex w-full flex-col items-center gap-1 py-2">
        <SearchButton variant="icon" />
        <RailButton label={t("common.command_palette")} combo={APP_SHORTCUTS.command} icon={<SquareChevronRight size={16}/>} active={panel === 'command'} onClick={() => togglePanel('command')}/>
        <OmnisearchRailButton/>
        <RailButton label={t("navigation.all_notes")} active={view === 'all'} icon={<FileText size={16}/>} onClick={() => openView('all')}/>
        <RailButton label={t("navigation.favorites")} active={view === 'starred'} icon={<Star size={16}/>} onClick={() => openView('starred')}/>
        <RailButton label={t("navigation.trash")} active={view === 'trash'} icon={<Trash2 size={16}/>} onClick={() => openView('trash')}/>
        <div className="my-1 h-px w-6 bg-[var(--border-subtle)]"/>
        {quickAddOn && <RailButton label={t('quickadd.launcher_title')} combo={APP_SHORTCUTS.quickadd} icon={<Zap size={16}/>} active={panel === 'quickadd'} onClick={() => togglePanel('quickadd')}/>}
        <RailButton label={t("templates.new_note_from_template")} combo={APP_SHORTCUTS.templates} icon={<LayoutTemplate size={16}/>} active={panel === 'templates'} onClick={() => togglePanel('templates')}/>
        <RailButton label={t("common.new_note")} combo={APP_SHORTCUTS.newNote} accent icon={<FilePlus2 size={16}/>} onClick={() => void createContextualNote()}/>
        <RailButton label={t("common.new_drawing")} icon={<Brush size={16}/>} onClick={() => void useNotes.getState().createExcalidrawNote()}/>
        <RailButton label={t("common.new_ink")} icon={<PenLine size={16}/>} onClick={() => void useNotes.getState().createInkNote()}/>
        <RailButton label={t("common.new_mindmap")} icon={<Network size={16}/>} onClick={() => void useNotes.getState().createMindmapNote()}/>
      </div>

      <span className="flex-1"/>

      <div className="flex w-full shrink-0 justify-center border-t border-[var(--border-subtle)] py-2">
        <SidebarAccount rail/>
      </div>
    </aside>);
}
/**
 * The collapsed rail's Omnisearch entry. It has to be a `RailButton` so it lines up with the other
 * icons, which is the one shape {@link OmnisearchEntry} does not draw.
 */
function OmnisearchRailButton() {
  const enabled = useOmnisearchEntryEnabled();
  if (!enabled) return null;
  return <RailButton label={t('shell.omnisearch')} combo={APP_SHORTCUTS.omnisearch} icon={<ScanSearch size={16}/>} onClick={() => openOmnisearch({
        mode: 'vault',
    })}/>;

}

function CommandPaletteEntry() {
    const panel = useUi((s) => s.panel);
    const togglePanel = useUi((s) => s.togglePanel);
    const label = t("common.command_palette");
    return (<Tooltip label={label} side="bottom" combo={APP_SHORTCUTS.command}>
        <IconButton label={label} size="sm" active={panel === 'command'} onClick={() => togglePanel('command')}>
          <SquareChevronRight size={15}/>
        </IconButton>
      </Tooltip>);
}

function RailButton({ label, combo, icon, active, accent, onClick, }: {
    label: string;
    combo?: string;
    icon: React.ReactNode;
    active?: boolean;
    accent?: boolean;
    onClick: () => void;
}) {
    return (<Tooltip label={label} combo={combo} side="right">
      <IconButton label={label} active={active} onClick={onClick} className={accent ? 'text-[var(--accent)]' : undefined}>
        {icon}
      </IconButton>
    </Tooltip>);
}
function SidebarAccount({ rail = false }: {
    rail?: boolean;
}) {
    const user = useSession((s) => s.user);
    const theme = useSession((s) => s.settings.appearance.theme);
    const updateSettings = useSession((s) => s.updateSettings);
    const logout = useSession((s) => s.logout);
    const openPanel = useUi((s) => s.openPanel);
    const updateAvailable = useUpdate((s) => s.available);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    if (!user)
        return null;
    const isDark = theme === 'dark' ||
        (theme === 'system' && document.documentElement.dataset.theme === 'dark');
    const displayName = user.name || user.username;
    const items: MenuItem[] = [
        {
            id: 'settings',
            label: t("common.settings"),
            icon: <SettingsIcon size={13} showDot={user.role === 'owner' && updateAvailable}/>,
            combo: APP_SHORTCUTS.settings,
            onSelect: () => openPanel('settings'),
        },
        {
            id: 'graph',
            label: t("common.graph"),
            icon: <Waypoints size={13}/>,
            combo: APP_SHORTCUTS.graph,
            onSelect: () => openPanel('graph'),
        },
        {
            id: 'theme',
            label: isDark ? t("sidebar.switch_to_light") : t("sidebar.switch_to_dark"),
            icon: isDark ? <Sun size={13}/> : <Moon size={13}/>,
            separatorBefore: true,
            onSelect: () => {
                const rect = buttonRef.current?.getBoundingClientRect();
                const next = isDark ? 'light' : 'dark';
                switchThemeWithTransition(next, rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : undefined, () => updateSettings({ appearance: { theme: next } }));
            },
        },
        {
            id: 'logout',
            label: t("sidebar.log_out"),
            icon: <LogOut size={13}/>,
            tone: 'danger',
            separatorBefore: true,
            onSelect: () => void logout(),
        },
    ];
    return (<>
      {rail ? (<Tooltip label={`${t("sidebar.account_and_settings")} · ${displayName}`} side="right">
          <button ref={buttonRef} type="button" onClick={() => setMenuOpen(true)} aria-label={t("sidebar.account_and_settings")} className="rounded-full transition-transform duration-[var(--dur-fast)] hover:scale-105 active:scale-95">
            <Avatar src={user.avatarUrl} name={displayName} size={28}/>
          </button>
        </Tooltip>) : (<div className="group flex h-11 w-full items-center rounded-[var(--r-md)] transition-colors hover:bg-[var(--bg-hover)]">
          <button ref={buttonRef} type="button" onClick={() => setMenuOpen(true)} aria-label={t("sidebar.account_and_settings")} className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-l-[var(--r-md)] pl-2 text-left">
            <Avatar src={user.avatarUrl} name={displayName} size={28}/>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">
                {displayName}
              </span>
              <span className="block truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                @{user.username}
              </span>
            </span>
          </button>
          <Tooltip label={t("common.settings")} side="top">
            <IconButton label={t("common.settings")} size="sm" onClick={() => openPanel('settings')} className="mr-1 shrink-0 text-[var(--text-quaternary)] group-hover:text-[var(--text-tertiary)]">
              <SettingsIcon size={14} showDot={user.role === 'owner' && updateAvailable}/>
            </IconButton>
          </Tooltip>
        </div>)}

      <Menu anchor={buttonRef} open={menuOpen} onClose={() => setMenuOpen(false)} items={items} width={252}/>
    </>);
}
function SettingsIcon({ size, showDot }: {
    size: number;
    showDot: boolean;
}) {
    return (<span className="relative inline-flex">
      <Settings size={size}/>
      {showDot && (<span data-update-dot aria-hidden="true" className="absolute -top-1 -right-1 size-2 rounded-full border border-[var(--bg-sunken)] bg-[var(--danger)]"/>)}
    </span>);
}
function ViewItem({ icon, label, view, count, active, onSelect, }: {
    icon: React.ReactNode;
    label: string;
    view: ViewKind;
    count?: number;
    active: boolean;
    onSelect: (view: ViewKind) => void;
}) {
    const [dropping, setDropping] = useDropState(false);
    const patchNote = useNotes((s) => s.patchNote);
    const acceptsDrop = view === 'starred' || view === 'archived' || view === 'trash';
    const deleteNote = useNotes((s) => s.deleteNote);
    return (<button type="button" aria-current={active ? 'page' : undefined} onClick={() => onSelect(view)} onDragOver={(e) => {
            if (!acceptsDrop || !isNoteDrag(e))
                return;
            e.preventDefault();
            setDropping(true);
        }} onDragLeave={(e) => {
            if (leftDropTarget(e))
                setDropping(false);
        }} onDrop={(e) => {
            setDropping(false);
            const ids = readDraggedNoteIds(e);
            if (ids.length === 0)
                return;
            e.preventDefault();
            void (async () => {
                for (const id of ids) {
                    if (view === 'starred')
                        await patchNote(id, { isStarred: true });
                    else if (view === 'archived')
                        await patchNote(id, { isArchived: true });
                    else if (view === 'trash')
                        await deleteNote(id);
                }
            })();
        }} className={cn('group relative flex h-10 w-full items-center gap-2.5 rounded-[var(--r-md)] px-2 text-left md:h-[30px]', 'transition-colors duration-[var(--dur-fast)]', active
            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]', dropping && 'ring-1 ring-[var(--accent)]')}>
      <span className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}>
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)] font-medium">{label}</span>
      {count != null && count > 0 && (<span className="shrink-0 text-[length:var(--text-11)] tabular text-[var(--text-quaternary)]">{count}</span>)}
    </button>);
}
function CollectionCell({ icon, label, active, onSelect, count }: {
    icon: React.ReactNode;
    label: string;
    active: boolean;
    onSelect: () => void;
    count?: number;
}) {
    // A third of the panel is not a full-width row: "Favorites" beside a 14px icon asks for more than
    // these cells have, so the name sits under the icon, at the size the narrowest cell can hold in
    // either language. The counts live where the room is — the phone's view sheet lists them.
    return (<button type="button" aria-current={active ? 'page' : undefined} onClick={onSelect} className={cn('relative flex h-11 min-w-0 flex-1 flex-col items-center justify-center gap-[var(--sp-0-5)] rounded-[var(--r-md)] px-0.5 md:h-10', 'transition-colors duration-[var(--dur-fast)]', active
        ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]')}>
      {typeof count === 'number' && (<span aria-hidden="true" className={cn('absolute top-0.5 right-1 flex h-[14px] min-w-[14px] items-center justify-center rounded-full px-1 text-[length:9px] font-semibold leading-none tabular', count > 0 ? 'bg-[var(--danger)] text-[var(--danger-contrast)]' : 'bg-[var(--bg-inset)] text-[var(--text-quaternary)]')}>{count > 99 ? '99+' : count}</span>)}
      <span className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}>{icon}</span>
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
        if (creatingRef.current)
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
        if (movingIdsRef.current.has(id))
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
        const collator = numericCollator(locale);
        const target = ordered.toSorted((a, b) => collator.compare(a.name, b.name) || a.id.localeCompare(b.id));
        if (target.every((node, index) => node.id === ordered[index]?.id))
            return;
        for (const node of target)
            patchFolder(node.id, { beforeId: null });
        toast({ title: t("folders.sorted_by_name"), tone: 'success' });
    };
    const dropNotes = (noteIds: string[], folderId: string | null) => {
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
        { id: 'new-folder', label: t("common.new_folder"), icon: <FolderPlus size={13}/>, onSelect: () => void create(null) },
        { id: 'manage', label: t("folders.manage_folders"), icon: <Settings2 size={13}/>, onSelect: () => openPanel('folders') },
        ...(IS_DEMO_MODE ? [] : [{ id: 'lock-vault', label: t("notelock.vault_lock_title"), icon: <Lock size={13}/>, separatorBefore: true, onSelect: () => void lockVaultFromMenu() }]),
        { id: 'expand-all', label: allExpanded ? t("folders.collapse_all") : t("folders.expand_all"), icon: allExpanded ? <ChevronsDownUp size={13}/> : <ChevronsUpDown size={13}/>, disabled: parentFolderIds.length === 0, onSelect: toggleAllExpanded },
        { id: 'sort', label: t("folders.sort_by_name"), icon: <SortAsc size={13}/>, disabled: tree.length < 2, onSelect: () => sortSiblings(tree) },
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
        <Tooltip label={t("common.new_drawing")}>
          <IconButton label={t("common.new_drawing")} size="sm" onClick={() => void useNotes.getState().createExcalidrawNote()}><Brush size={13}/></IconButton>
        </Tooltip>
        <Tooltip label={t("common.new_ink")}>
          <IconButton label={t("common.new_ink")} size="sm" onClick={() => void useNotes.getState().createInkNote()}><PenLine size={13}/></IconButton>
        </Tooltip>
        <Tooltip label={t("common.new_mindmap")}>
          <IconButton label={t("common.new_mindmap")} size="sm" onClick={() => void useNotes.getState().createMindmapNote()}><Network size={13}/></IconButton>
        </Tooltip>
        <Tooltip label={t("common.new_folder")}>
          <IconButton label={t("common.new_folder")} size="sm" disabled={creating} onClick={() => void create(null)}>
            <FolderPlus size={13}/>
          </IconButton>
        </Tooltip>
        <Tooltip label={t("common.more_actions")}>
          <IconButton label={t("common.more_actions")} size="sm" onClick={() => setHeaderMenuOpen(true)} className="opacity-100 transition-opacity md:opacity-0 md:group-hover/head:opacity-100 md:focus-visible:opacity-100">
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
        {filtering && (searchedFolders.shown > 0 || notesMatched > 0) && (<p data-folder-match-count className="px-2 pt-1 text-[length:var(--text-10-5)] tabular text-[var(--text-quaternary)]">{notesMatched > 0 ? t("folders.note_match_count", { value0: searchedFolders.shown, value1: notesMatched }) : t("folders.match_count", { value0: searchedFolders.shown })}</p>)}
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
        <div className="max-h-[var(--sidebar-trees-max)] overflow-y-auto overscroll-contain">
          <CalendarTree />
          <InboxTree />
        </div>
      </>)}
      </div>
      {tree.length === 0 && !filtering ? <FolderTreePlaceholder creating={creating} onCreate={() => void create(null)}/> : null}
      {filtering && searchedFolders.nodes.length === 0 && unfiledMatches.length === 0 ? (<p data-folder-no-match className="px-2 py-2 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t("folders.no_match")}</p>) : null}
        <div ref={treeRef} role="tree" aria-label={t("navigation.folder")} className="mt-0.5 space-y-px">
          {searchedFolders.nodes.map((node, index) => (<FolderRow key={node.id} node={node} notesByFolder={notesByFolder} mobile={mobile} canOpenToSide={canOpenToSide} siblings={searchedFolders.nodes} index={index} parentNode={null} parentSiblings={[]} onCreateChild={create} onMove={move} onChooseParent={setMovingId} rootTree={tree} onSortSiblings={sortSiblings} onExportZip={exportZip} onDropNotes={dropNotes} onToggleInbox={toggleInbox} createdFolderId={createdFolderId} renamingId={renamingId} onStartRename={setRenamingId} onFinishRename={() => setRenamingId(null)} search={folderSearch}/>))}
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
/**
 * The folder's own name, with the letters the query reached underlined.
 *
 * A reading-based hit (the pinyin initials of a Chinese name) has no letters in the label to
 * mark, so it renders as plain text rather than underlining the wrong characters.
 */
/** What the folder filter leaves on screen, in the shape every row of the tree reads. */
interface FolderRowSearch {
    open: boolean;
    matched: ReadonlySet<string>;
    whole: ReadonlySet<string>;
    notes: ReadonlySet<string>;
    query: Query;
}
function FolderNameText({ name, search }: { name: string; search: FolderRowSearch }) {
    if (!search.open)
        return name;
    const match = queryMatches(search.query, name);
    if (!match)
        return name;
    return splitByRanges(name, match.ranges).map((part, index) => part.hit
        ? <span key={index} className="font-semibold text-[var(--accent)]">{part.text}</span>
        : <span key={index}>{part.text}</span>);
}
function FolderRow({ node, notesByFolder, mobile, canOpenToSide, siblings, index, parentNode, parentSiblings, onCreateChild, onMove, onChooseParent, rootTree, onSortSiblings, onExportZip, onDropNotes, onToggleInbox, createdFolderId, renamingId, onStartRename, onFinishRename, search, }: {
    node: FolderNode;
    notesByFolder: Map<string | null, NoteSummary[]>;
    mobile: boolean;
    canOpenToSide: boolean;
    siblings: FolderNode[];
    index: number;
    parentNode: FolderNode | null;
    parentSiblings: FolderNode[];
    onCreateChild: (parentId: string | null) => void;
    onMove: (id: string, parentId: string | null, beforeId: string | null) => boolean;
    onChooseParent: (id: string) => void;
    rootTree: FolderNode[];
    onSortSiblings: (siblings: FolderNode[]) => void;
    onExportZip: (node: FolderNode) => void;
    onDropNotes: (noteIds: string[], folderId: string | null) => void;
    onToggleInbox: (node: FolderNode) => void;
    createdFolderId: string | null;
    renamingId: string | null;
    onStartRename: (id: string) => void;
    onFinishRename: () => void;
    search: FolderRowSearch;
}) {
    const view = useUi((s) => s.view);
    const activeFolderId = useUi((s) => s.folderId);
    const storedExpanded = useUi((s) => s.expandedFolders.includes(node.id));
    const expanded = search.open || storedExpanded;
    const toggleFolder = useUi((s) => s.toggleFolder);
    const folders = useNotes((s) => s.folders ?? []);
    const patchFolder = useNotes((s) => s.patchFolder);
    const deleteFolder = useNotes((s) => s.deleteFolder);
    const { inboxFolderId } = useFolderPreferences();
    const isInbox = inboxFolderId === node.id;
    const directNoteCount = node.directNotes;
    const [dropState, setDropState] = useDropState<'none' | 'before' | 'inside' | 'after'>('none');
    const menu = useContextMenu();
    const lintItems = useLintFolderMenuItems(node.id);
    const buttonRef = useRef<HTMLDivElement>(null);
    const removingRef = useRef(false);
    const renamingRef = useRef(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const active = view === 'folder' && activeFolderId === node.id;
    // A folder the query named shows what it holds; one the query only walks through shows the note
    // it walked through, and nothing else.
    const folderNotes = notesByFolder.get(node.id) ?? [];
    const visibleNotes = search.open && !search.whole.has(node.id)
        ? folderNotes.filter((note) => search.notes.has(note.id))
        : folderNotes;
    const hasChildren = node.children.length > 0 || visibleNotes.length > 0;
    const justCreated = createdFolderId === node.id;
    const renaming = renamingId === node.id;
    const canCreateChild = node.depth + 1 < LIMITS.folderDepthMax;
    const { childrenMounted, childrenVisible } = useTreeChildrenMount(expanded, hasChildren);
    const rename = (name: string) => {
        const trimmed = name.trim();
        if (!trimmed || trimmed === node.name) {
            onFinishRename();
            return;
        }
        if (renamingRef.current)
            return;
        renamingRef.current = true;
        onFinishRename();
        patchFolder(node.id, { name: trimmed });
        queueMicrotask(() => {
            renamingRef.current = false;
        });
    };
    const remove = async () => {
        if (removingRef.current)
            return;
        removingRef.current = true;
        try {
            const hasContent = directNoteCount > 0 || hasChildren;
            const ok = await confirm({
                title: t("sidebar.delete_folder_value0", { value0: node.name }),
                description: hasContent
                    ? t("folders.delete_contents_move_up", { value0: directNoteCount, value1: node.children.length }) : t("sidebar.this_folder_is_empty"),
                confirmLabel: t("common.delete"),
                tone: 'danger',
            });
            if (!ok)
                return;
            deleteFolder(node.id);
        }
        finally {
            removingRef.current = false;
        }
    };
    const moveEarlier = () => {
        const previous = siblings[index - 1];
        if (previous)
            void onMove(node.id, node.parentId, previous.id);
    };
    const moveLater = () => {
        if (index >= siblings.length - 1)
            return;
        void onMove(node.id, node.parentId, siblings[index + 2]?.id ?? null);
    };
    const moveOut = () => {
        if (!parentNode)
            return;
        const parentIndex = parentSiblings.findIndex((folder) => folder.id === parentNode.id);
        if (parentIndex < 0)
            return;
        void onMove(node.id, parentNode.parentId, parentSiblings[parentIndex + 1]?.id ?? null);
    };
    const menuItems: MenuItem[] = [
        { id: 'rename', label: t("sidebar.rename"), icon: <Pencil size={13}/>, onSelect: () => onStartRename(node.id) },
        { id: 'new-note', label: t("sidebar.create_new_note_here"), icon: <FilePlus2 size={13}/>, onSelect: () => {
            useUi.getState().openExplorer(node.id);
            useUi.getState().expandFolder(node.id);
            void useNotes.getState().createNote({ folderId: node.id });
        } },
        { id: 'new-from-template', label: t("templater.cmd.create"), icon: <FilePlus2 size={13}/>, onSelect: () => openTemplaterPickerForFolder('create', node.id) },
        { id: 'new-drawing', label: t("sidebar.create_new_drawing_here"), icon: <Brush size={13}/>, onSelect: () => {
            useUi.getState().openExplorer(node.id);
            useUi.getState().expandFolder(node.id);
            void useNotes.getState().createExcalidrawNote(node.id);
        } },
        { id: 'new-ink', label: t("sidebar.create_new_ink_here"), icon: <PenLine size={13}/>, onSelect: () => {
            useUi.getState().openExplorer(node.id);
            useUi.getState().expandFolder(node.id);
            void useNotes.getState().createInkNote(node.id);
        } },
        { id: 'new-mindmap', label: t("sidebar.create_new_mindmap_here"), icon: <Network size={13}/>, onSelect: () => {
            useUi.getState().openExplorer(node.id);
            useUi.getState().expandFolder(node.id);
            void useNotes.getState().createMindmapNote(node.id);
        } },
        { id: 'new-child', label: t("sidebar.new_subfolder"), icon: <FolderPlus size={13}/>, disabled: !canCreateChild, onSelect: () => onCreateChild(node.id) },
        { id: 'color', label: t("folders.color"), icon: <Palette size={13}/>, separatorBefore: true, submenu: ({ closeMenu }) => (<FolderColorMenu color={node.color} onSelectColor={(color) => {
                patchFolder(node.id, { color });
                closeMenu();
            }} onManageFolders={() => {
                closeMenu();
                useUi.getState().openPanel('folders');
            }}/>) },
        { id: 'icon', label: t("folders.icon"), icon: <Smile size={13}/>, submenu: ({ closeMenu }) => (<FolderIconMenu icon={node.icon} onSelectIcon={(icon) => {
                patchFolder(node.id, { icon });
                closeMenu();
            }}/>) },
        { id: 'inbox', label: isInbox ? t("folders.unset_inbox") : t("folders.set_as_inbox"), icon: <Inbox size={13}/>, onSelect: () => onToggleInbox(node) },
        { id: 'move-to', label: t("folders.move_to"), icon: <FolderInput size={13}/>, separatorBefore: true, ...(mobile ? { onSelect: () => onChooseParent(node.id) } : { submenu: ({ closeMenu }) => (<FolderMoveMenu tree={rootTree} subject={node} currentParentId={node.parentId} excludedIds={folderMoveExclusions(folders, node.id)} inboxFolderId={inboxFolderId} onSelect={(parentId) => {
                    void onMove(node.id, parentId, null);
                    closeMenu();
                }}/>) }) },
        { id: 'arrange', label: t("folders.group_arrange"), icon: <ArrowUpDown size={13}/>, separatorBefore: true, submenu: ({ closeMenu }) => (<MenuSubmenuList label={t("folders.group_arrange")} items={[
                { id: 'move-earlier', label: t("sidebar.move_earlier"), icon: <ArrowUp size={13}/>, disabled: index === 0, onSelect: () => {
                    moveEarlier();
                    closeMenu();
                } },
                { id: 'move-later', label: t("sidebar.move_later"), icon: <ArrowDown size={13}/>, disabled: index === siblings.length - 1, onSelect: () => {
                    moveLater();
                    closeMenu();
                } },
                { id: 'move-out', label: t("sidebar.move_out_one_level"), icon: <CornerUpLeft size={13}/>, disabled: !parentNode, onSelect: () => {
                    moveOut();
                    closeMenu();
                } },
                { id: 'sort', label: t("folders.sort_by_name"), icon: <SortAsc size={13}/>, disabled: siblings.length < 2, separatorBefore: true, onSelect: () => {
                    onSortSiblings(siblings);
                    closeMenu();
                } },
            ]}/>) },
        { id: 'archive', label: t("folders.group_archive"), icon: <Archive size={13}/>, submenu: ({ closeMenu }) => (<MenuSubmenuList label={t("folders.group_archive")} items={[
                { id: 'export-zip', label: t("folders.export_zip"), icon: <Download size={13}/>, onSelect: () => {
                    onExportZip(node);
                    closeMenu();
                } },
                { id: 'manage', label: t("folders.manage_folders"), icon: <Settings2 size={13}/>, onSelect: () => {
                    useUi.getState().openPanel('folders');
                    closeMenu();
                } },
            ]}/>) },
        ...lintItems,
        {
            id: 'ask-about',
            label: t("assistant.scope.about_folder"),
            icon: <Sparkles size={13}/>,
            separatorBefore: true,
            onSelect: () => startChatAboutFolder(node.id),
        },
        {
            id: 'summarize',
            label: t("assistant.folder_summary.command"),
            icon: <WandSparkles size={13}/>,
            onSelect: () => void summarizeFolder(node.id),
        },
        ...(IS_DEMO_MODE ? [] : [
            {
                id: 'lock-folder',
                label: t('notelock.menu_folder_lock'),
                icon: <Lock size={13}/>,
                separatorBefore: true,
                onSelect: () => void lockFolderFromMenu(node.id, node.name),
            },
            {
                id: 'unlock-folder',
                label: t('notelock.menu_folder_remove'),
                icon: <KeyRound size={13}/>,
                onSelect: () => void decryptFolderFromMenu(node.id, node.name),
            },
        ]),
        { id: 'delete', label: t("sidebar.delete_folder"), icon: <Trash2 size={13}/>, tone: 'danger', separatorBefore: true, onSelect: () => void remove() },
    ];
    const onKeyDown = useTreeKeyboard({
        onKey: (event) => {
            if (event.key === 'F2') {
                onStartRename(node.id);
                return true;
            }
            if (event.key === 'Delete') {
                void remove();
                return true;
            }
            return false;
        },
    });
    return (<div {...treeItemProps({ level: node.depth + 1, expanded: hasChildren ? expanded : undefined, selected: active, setSize: siblings.length, posInSet: index + 1 })} className={cn(justCreated && 'anim-tree-item-enter')} data-new-folder={justCreated || undefined}>
      <div ref={buttonRef} data-folder-drop-target onContextMenu={(event) => {
            setMenuOpen(false);
            menu.onContextMenu(event);
        }} onDragOver={(e) => {
            if (!isNoteDrag(e) && !e.dataTransfer.types.includes(FOLDER_DRAG_TYPE))
                return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'move';
            if (isNoteDrag(e)) {
                setDropState('inside');
                return;
            }
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = rect.height ? (e.clientY - rect.top) / rect.height : 0.5;
            setDropState(ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'inside');
        }} onDragLeave={(e) => {
            if (leftDropTarget(e))
                setDropState('none');
        }} onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDropState('none');
            const noteIds = readDraggedNoteIds(e);
            if (noteIds.length > 0) {
                onDropNotes(noteIds, node.id);
                return;
            }
            const folderId = e.dataTransfer.getData(FOLDER_DRAG_TYPE);
            if (folderId && folderId !== node.id) {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = rect.height ? (e.clientY - rect.top) / rect.height : 0.5;
                const placement = dropState === 'none'
                    ? ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'inside'
                    : dropState;
                if (placement === 'before')
                    void onMove(folderId, node.parentId, node.id);
                else if (placement === 'after')
                    void onMove(folderId, node.parentId, siblings[index + 1]?.id ?? null);
                else
                    void onMove(folderId, node.id, null);
            }
        }} draggable={!renaming} onDragStart={(e) => {
            e.dataTransfer.setData(FOLDER_DRAG_TYPE, node.id);
            e.dataTransfer.effectAllowed = 'move';
        }} className={cn('group relative flex h-11 items-center gap-1 rounded-[var(--r-md)] pr-1 md:h-[30px]', 'transition-colors duration-[var(--dur-fast)]', active
            ? 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]', dropState === 'inside' && 'ring-1 ring-[var(--accent)]')} style={{ paddingLeft: treeIndent(node.depth) }}>
        {dropState === 'before' && <span aria-hidden="true" className="pointer-events-none absolute top-0 right-1 left-1 h-px bg-[var(--accent)]"/>}
        {dropState === 'after' && <span aria-hidden="true" className="pointer-events-none absolute right-1 bottom-0 left-1 h-px bg-[var(--accent)]"/>}
        <Tooltip label={expanded ? t("sidebar.collapse") : t("sidebar.expand")} side="right">
          <button type="button" disabled={!hasChildren} aria-hidden={!hasChildren || undefined} tabIndex={hasChildren ? undefined : -1} data-tree-toggle aria-expanded={hasChildren ? expanded : undefined} onClick={(e) => {
                e.stopPropagation();
                toggleFolder(node.id);
            }} aria-label={expanded ? t("sidebar.collapse") : t("sidebar.expand")} className={cn('flex size-8 shrink-0 items-center justify-center rounded text-[var(--text-quaternary)] md:size-4', 'transition-transform duration-[var(--dur-base)] ease-[var(--ease-out)]', expanded && 'rotate-90', !hasChildren && 'invisible')}>
            <ChevronRight size={12}/>
          </button>
        </Tooltip>

        <span className={cn('shrink-0', active && !node.color ? 'text-[var(--accent)]' : !node.color && 'text-[var(--text-tertiary)]')} style={{ color: node.color ?? undefined }}>
          {node.icon ? (<span className={cn('text-[length:var(--text-13)] leading-none', justCreated && 'anim-mark-enter')}>{node.icon}</span>) : (<FolderMotionIcon open={expanded && hasChildren} drawing={justCreated}/>)}
        </span>

        {renaming ? (<input aria-label={t("sidebar.rename")} autoFocus defaultValue={node.name} onBlur={(e) => void rename(e.target.value)} onKeyDown={(e) => {
                if (isImeComposing(e))
                    return;
                commitOnEnter(e, () => void rename(e.currentTarget.value));
                if (e.key === 'Escape') {
                    e.currentTarget.value = node.name;
                    onFinishRename();
                }
                e.stopPropagation();
            }} className="min-w-0 flex-1 rounded-[var(--r-xs)] border border-[var(--accent)] bg-[var(--bg-surface)] px-1 py-px text-[length:var(--text-12-5)] outline-none"/>) : (<Tooltip label={folderPathLabel(folders, node.id)} side="right">
            <button data-navigation-item={mobile || undefined} data-tree-row tabIndex={-1} type="button" aria-label={node.name} aria-current={active ? 'page' : undefined} onClick={() => {
                if (mobile) openFolderView(folders, node.id);
                else {
                    useUi.getState().openExplorer(node.id);
                    toggleFolder(node.id);
                }
            }} onDoubleClick={() => onStartRename(node.id)} onKeyDown={onKeyDown} className="flex min-w-0 flex-1 items-center gap-1.5 truncate py-1 pl-1 text-left text-[length:var(--text-12-5)] font-medium">
              <span className="min-w-0 truncate"><FolderNameText name={node.name} search={search}/></span>
              {isInbox && (<Tooltip label={t("folders.inbox")} side="right">
                <Inbox size={11} role="img" aria-label={t("folders.inbox")} className="shrink-0 text-[var(--accent)]"/>
              </Tooltip>)}
            </button>
          </Tooltip>)}

        {!renaming && (<>
            <span className="shrink-0 text-[length:var(--text-11)] tabular text-[var(--text-quaternary)] transition-opacity md:group-hover:opacity-0">
              {node.totalNotes > 0 ? node.totalNotes : ''}
            </span>
            <Tooltip label={t("common.more_actions")} side="left">
              <IconButton label={t("common.more_actions")} size="sm" onClick={(e) => {
                    e.stopPropagation();
                    menu.close();
                    setMenuOpen(true);
                }} className="shrink-0 opacity-100 transition-opacity md:absolute md:right-1 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100">
                <MoreHorizontal size={13}/>
              </IconButton>
            </Tooltip>
          </>)}
      </div>

      {childrenMounted && (<div role="group" aria-hidden={!childrenVisible} inert={!childrenVisible} className={cn('folder-children-grid', childrenVisible && 'is-expanded')}>
          <div className="min-h-0 space-y-px overflow-hidden">
            {node.children.map((child, childIndex) => (<FolderRow key={child.id} node={child} notesByFolder={notesByFolder} mobile={mobile} canOpenToSide={canOpenToSide} siblings={node.children} index={childIndex} parentNode={node} parentSiblings={siblings} onCreateChild={onCreateChild} onMove={onMove} onChooseParent={onChooseParent} rootTree={rootTree} onSortSiblings={onSortSiblings} onExportZip={onExportZip} onDropNotes={onDropNotes} onToggleInbox={onToggleInbox} createdFolderId={createdFolderId} renamingId={renamingId} onStartRename={onStartRename} onFinishRename={onFinishRename} search={search}/>))}
            {visibleNotes.length > 0 && (<WindowedNoteRows notes={visibleNotes} resetKey={visibleNotes.map((note) => note.id).join('|')} renderNote={(note) => <ExplorerNote key={note.id} note={note} depth={node.depth + 1} canOpenToSide={canOpenToSide} highlight={search.open ? search.query : undefined}/>}/>)}
          </div>
        </div>)}

      <Menu anchor={buttonRef} open={menuOpen} onClose={() => setMenuOpen(false)} items={menuItems}/>
      {menu.point && (<Menu anchor={menu.point} open onClose={menu.close} items={menuItems}/>)}
    </div>);
}
