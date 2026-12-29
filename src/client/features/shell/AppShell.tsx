import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Eye, FileText, Info, PanelLeft, PencilLine, UserRound } from 'lucide-react';
import { cn } from '../../lib/cn';
import { registerAll, type Hotkey } from '../../lib/hotkeys';
import { PRESENTATION_HOTKEYS } from "@/features/presentation/index";
import { APP_SHORTCUTS } from '../../lib/shortcuts';
import { useBreakpoint } from '../../lib/hooks';
import { useDraggerPresentation } from "@/editor/dragger/index";
import { preloadPinyin, textNeedsReading } from '../../lib/pinyin';
import { Drawer } from '../../components/overlay';
import { Button, IconButton } from '../../components/primitives';
import { InlineErrorBoundary } from '../../components/ErrorBoundary';
import { EditorSkeleton } from '../../components/feedback';
import { PANEL_WIDTHS, useUi } from '../../store/ui';
import { createContextualNote, useNotes } from '../../store/notes';
import { usePresentation } from '../../store/presentation';
import { useSession } from '../../store/session';
import { useUpdate } from '../../store/update';
import { openEmojiPicker, useEmojiPicker } from '../../store/emoji-picker';
import { useLinkEditor } from "@/features/links/store";
import { useTaskEditor } from "@/features/tasks/store";
import { usePostponeMenu } from "@/features/tasks/postpone-store";
import { isOmnisearchOpen, openOmnisearch, useOmnisearch } from "@/features/omnisearch/store";
import { omnisearchIndexer } from "@/features/omnisearch/indexer";
import { useQuickAddBridge } from "@/features/quickadd/bridge";
import { useQuickAdd } from '../../store/quickadd';
import { Sidebar } from "@/features/sidebar/Sidebar";
import { AssistantDock } from "@/features/chat/AssistantDock";
import { NoteList } from "@/features/list/NoteList";
import { SearchButton } from './SearchButton';
import { MobileAccount } from './MobileAccount';import { Resizer, SplitResizer } from './Resizer';
import { t } from "../../lib/i18n";
import { PinnedWindowsLayer } from "@/features/preview/pinned-windows-layer";
import { scheduleSettingsWarmup } from "@/features/settings/sections";
import { FileOpenHandler } from './FileOpenHandler';
import { prefetchOfflineNotes } from "@/features/notes/offline-notes";
import { loadOfflineAttachmentIndex } from '../../lib/offline-attachments';
import { computeNotesShellLayout, notesShellWidthHint } from './notes-shell-layout';
const Workspace = lazy(() => import("@/features/workspace/Workspace").then((m) => ({ default: m.Workspace })));
const importCommandPalette = () => import("@/features/command/CommandPalette").then((m) => ({ default: m.CommandPalette }));
const CommandPalette = lazy(importCommandPalette);
const OmnisearchPrompt = lazy(() => import("@/features/omnisearch/OmnisearchPrompt").then((m) => ({ default: m.OmnisearchPrompt })));
const ShortcutsPanel = lazy(() => import("@/features/command/ShortcutsPanel").then((m) => ({ default: m.ShortcutsPanel })));
const GraphPanel = lazy(() => import("@/features/graph/GraphPanel").then((m) => ({ default: m.GraphPanel })));
const NotesPropertyTable = lazy(() => import("@/features/notes/NotesPropertyTable").then((m) => ({ default: m.NotesPropertyTable })));
const ManageFoldersPanel = lazy(() => import("@/features/folders/ManageFoldersPanel").then((m) => ({ default: m.ManageFoldersPanel })));
const TemplateGallery = lazy(() => import("@/features/templates/index").then((m) => ({ default: m.TemplateGallery })));
const SharePanel = lazy(() => import("@/features/share/SharePanel").then((m) => ({ default: m.SharePanel })));
const ShareHubModal = lazy(() => import("@/features/share/hub/share-hub-modal").then((m) => ({ default: m.ShareHubModal })));
const VersionsPanel = lazy(() => import("@/features/workspace/VersionsPanel").then((m) => ({ default: m.VersionsPanel })));
const UpdateDialog = lazy(() => import("@/features/update/UpdateDialog").then((m) => ({ default: m.UpdateDialog })));
const EmojiPickerHost = lazy(() => import("@/features/emoji/EmojiPickerHost").then((m) => ({ default: m.EmojiPickerHost })));
const LinkEditorPopover = lazy(() => import("@/features/links/LinkEditorPopover").then((m) => ({ default: m.LinkEditorPopover })));
const TaskEditorHost = lazy(() => import("@/features/tasks/TaskEditorHost").then((m) => ({ default: m.TaskEditorHost })));
const PostponeMenuHost = lazy(() => import("@/features/tasks/PostponeMenuHost").then((m) => ({ default: m.PostponeMenuHost })));
const QuickAddLauncher = lazy(() => import("@/features/quickadd/launcher").then((m) => ({ default: m.default })));
/** The account the outline's opening was seeded from, which outlives a mount because the shell does. */
let outlineSeededFor: string | null | undefined;
export function AppShell() {
    const breakpoint = useBreakpoint();
    const role = useSession((s) => s.user?.role);
    const userId = useSession((s) => s.user?.id);
    // The dragger paints from custom properties on the document root, so the settings panel's own
    // sample of a grip shows exactly what the editor will draw.
    useDraggerPresentation(useSession((s) => s.settings.editor), useUi((s) => s.draggerDragMode));
    useEffect(() => {
      // Keep settings prewarming out of the boot + first-sync window.
      const timer = window.setTimeout(() => {
        if (typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(() => scheduleSettingsWarmup(0), { timeout: 15_000 });
        } else {
          scheduleSettingsWarmup(0);
        }
      }, 4_000);
      return () => window.clearTimeout(timer);
    }, [userId]);
    useEffect(() => {
      // Ctrl+Shift+P is the first thing a returning user presses, and a cold chunk plus
      // `fallback={null}` reads as the shortcut being ignored.
      const warm = () => {
        void importCommandPalette();
      };
      if (typeof window.requestIdleCallback === 'function') {
        const handle = window.requestIdleCallback(warm, { timeout: 3_000 });
        return () => window.cancelIdleCallback(handle);
      }
      const timer = window.setTimeout(warm, 1_200);
      return () => window.clearTimeout(timer);
    }, []);
    const checkForUpdates = useUpdate((s) => s.check);
    useGlobalHotkeys();
    useQuickAddBridge(userId);
    const hydrated = useNotes((s) => s.hydrated);
    const loading = useNotes((s) => s.loading);
    useEffect(() => {
        if (!hydrated || loading)
            return;
        // A vault whose titles are all latin has no reading left to find, and the table that would
        // supply one is a tenth of a megabyte. The first query that really needs a reading asks for
        // the chunk anyway, so this is only a head start for the sessions that will use it.
        if (!Object.values(useNotes.getState().notes).some((note) => textNeedsReading(note.title)))
            return;
        const warm = () => { void preloadPinyin(); };
        if (typeof window.requestIdleCallback === 'function') {
            const handle = window.requestIdleCallback(warm, { timeout: 3_000 });
            return () => window.cancelIdleCallback(handle);
        }
        const timer = window.setTimeout(warm, 1_200);
        return () => window.clearTimeout(timer);
    }, [hydrated, loading]);
    const openNote = useNotes((s) => s.openNote);
    const deepLinkHandled = useRef(false);
    useEffect(() => {
        if (!hydrated || loading || deepLinkHandled.current)
            return;
        deepLinkHandled.current = true;
        const match = /^\/n\/([0-9a-hjkmnp-tv-z]{26})\/?$/.exec(location.pathname);
        if (!match)
            return;
        useUi.getState().openExplorer();
        void openNote(match[1]!);
    }, [hydrated, loading, openNote]);
    useEffect(() => {
        if (role === 'owner')
            void checkForUpdates();
    }, [role, checkForUpdates]);
    const indexReady = hydrated && !loading;
    const offlineNoteIds = useSession((s) => s.settings.notes.offlineNoteIds);
    useEffect(() => {
        if (!indexReady || !userId || !offlineNoteIds.length) return;
        void prefetchOfflineNotes(offlineNoteIds);
    }, [indexReady, userId, offlineNoteIds]);
    useEffect(() => {
        if (!userId) return;
        void loadOfflineAttachmentIndex();
    }, [userId]);
    useEffect(() => {
        // The in-memory index belongs to an account, so signing out has to drop it rather than let the
        // next reader search the previous one's notes from cache.
        if (!userId) {
            omnisearchIndexer.dispose();
            return;
        }
        if (!indexReady)
            return;
        void omnisearchIndexer.start();
    }, [indexReady, userId]);

    useEffect(() => {
        // Seeded once per account rather than once per mount: the app tabs can bring this shell back,
        // and a reader who closed the outline before visiting another notebook does not want it
        // reopened by coming back.
        if (outlineSeededFor === userId)
            return;
        outlineSeededFor = userId;
        const ui = useUi.getState();
        useUi.setState({
            outlineOpen: ui.workspaceSecondaryNoteId
                ? false
                : useSession.getState().settings.preview.showToc,
        });
    }, [userId]);
    const navWidth = useUi((s) => s.navWidth);
    const listWidth = useUi((s) => s.listWidth);
    const navCollapsed = useUi((s) => s.navCollapsed);
    const listCollapsed = useUi((s) => s.listCollapsed);
    const navDrawerOpen = useUi((s) => s.navDrawerOpen);
    const workspaceSecondaryNoteId = useUi((s) => s.workspaceSecondaryNoteId);
    const assistantDockOpen = useUi((s) => s.assistantDockOpen);
    const assistantDockWidth = useUi((s) => s.assistantDockWidth);
    const workspaceSplitRatio = useUi((s) => s.workspaceSplitRatio);
    const toggleNav = useUi((s) => s.toggleNav);
    const toggleNavDrawer = useUi((s) => s.toggleNavDrawer);
    const toggleList = useUi((s) => s.toggleList);
    const closeSecondaryNote = useUi((s) => s.closeSecondaryNote);
    const setAssistantDock = useUi((s) => s.setAssistantDock);
    const setLayout = useUi((s) => s.setLayout);
    const workspaceGroupsRef = useRef<HTMLElement>(null);
    const shellRowRef = useRef<HTMLDivElement>(null);
    const [shellWidth, setShellWidth] = useState(() => window.innerWidth);
    useLayoutEffect(() => {
      const row = shellRowRef.current;
      if (!row) return;
      const measure = () => setShellWidth(row.getBoundingClientRect().width);
      measure();
      if (typeof ResizeObserver === 'undefined') {
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
      }
      const observer = new ResizeObserver(measure);
      observer.observe(row);
      return () => observer.disconnect();
    }, [breakpoint]);
    const isMobile = breakpoint === 'mobile';
    const isTablet = breakpoint === 'tablet';

    const showNav = !isMobile && !isTablet;
    const navAsDrawer = isTablet && navDrawerOpen;
    const navWidthUsed = showNav ? (navCollapsed ? 48 : navWidth) : 0;
    const listRequested = !listCollapsed && !isMobile;
    const { showList, showAssistant: showAssistantDock, showWorkspaceSplit } = computeNotesShellLayout({
      width: shellWidth,
      navVisible: showNav,
      navWidth: navWidthUsed,
      listRequested,
      listWidth,
      assistantRequested: assistantDockOpen && !isMobile && !isTablet,
      assistantWidth: assistantDockWidth,
      splitRequested: Boolean(workspaceSecondaryNoteId),
      isDesktop: breakpoint === 'desktop',
    });
    const effectiveWorkspaceSplitRatio = workspaceSplitRatio ?? 0.5;
    // Narrow widths used to swallow the assistant dock or the note list without a word, so the
    // toggle looked broken. Say which column gave way, and offer the cheapest way to get it back.
    const widthHint = notesShellWidthHint({
      dockRequested: assistantDockOpen && !isMobile && !isTablet,
      dockShown: showAssistantDock,
      listRequested,
      listShown: showList,
      splitActive: Boolean(workspaceSecondaryNoteId),
    });
    const widthHintAction = widthHint && {
        'close-split': { label: t('shell.close_split_view'), run: closeSecondaryNote },
        'hide-list': { label: t('shell.hide_note_list'), run: toggleList },
        'reset-dock': {
            label: t('shell.reset_assistant_width'),
            run: () => setLayout({ assistantDockWidth: PANEL_WIDTHS.assistantDock.min }),
        },
        'hide-dock': { label: t('shell.hide_assistant_dock'), run: () => setAssistantDock(false) },
    }[widthHint.action];
    if (isMobile)
        return <MobileShell />;
    return (<div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-base)]">
      {isTablet && (<div className="flex h-11 shrink-0 items-center gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3">
        <IconButton label={t('common.navigation')} onClick={() => toggleNavDrawer(true)}><PanelLeft size={16}/></IconButton>
        <div className="w-full max-w-sm"><SearchButton /></div>
      </div>)}
      {widthHintAction && widthHint && (<div role="status" className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          <Info size={12} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden="true"/>
          <span className="min-w-0 flex-1 truncate">{widthHint.blocked === 'dock' ? t('shell.assistant_dock_needs_room') : t('shell.note_list_hidden_for_width')}</span>
          <Button size="sm" variant="ghost" className="shrink-0 text-[var(--accent)]" onClick={widthHintAction.run}>{widthHintAction.label}</Button>
        </div>)}
      <div ref={shellRowRef} className="flex min-h-0 min-w-0 flex-1">
        {showNav && (<>
            <div style={{ width: navCollapsed ? 48 : navWidth }} className="shrink-0 overflow-hidden transition-[width] duration-[var(--dur-slow)] ease-[var(--ease-out)]">
              <Sidebar collapsed={navCollapsed} onCollapse={toggleNav}/>
            </div>
            {!navCollapsed && (<Resizer label={t("shell.resize_navigation_panel")} value={navWidth} min={PANEL_WIDTHS.navigation.min} max={PANEL_WIDTHS.navigation.max} onChange={(navWidth) => setLayout({ navWidth })} onReset={() => setLayout({ navWidth: PANEL_WIDTHS.navigation.min })}/>)}
          </>)}

        {showList && (<>
            <div style={{ width: listWidth }} className="anim-view-content shrink-0 overflow-hidden">
              <NoteList />
            </div>
            <Resizer label={t("shell.resize_note_list")} value={listWidth} min={PANEL_WIDTHS.noteList.min} max={PANEL_WIDTHS.noteList.max} onChange={(listWidth) => setLayout({ listWidth })} onReset={() => setLayout({ listWidth: PANEL_WIDTHS.noteList.min })}/>
          </>)}

        <main ref={workspaceGroupsRef} className="flex min-w-0 flex-1">
          <Suspense fallback={<WorkspaceFallback />}>
            {showWorkspaceSplit ? (<>
              <div className="min-w-0" style={{ width: `${effectiveWorkspaceSplitRatio * 100}%` }}>
                <InlineErrorBoundary><Workspace pane="primary" grouped/></InlineErrorBoundary>
              </div>
              <SplitResizer label={t("shell.resize_note_panes")} containerRef={workspaceGroupsRef} ratio={effectiveWorkspaceSplitRatio} onChange={(workspaceSplitRatio) => setLayout({ workspaceSplitRatio })} onReset={() => setLayout({ workspaceSplitRatio: null })}/>
              <div className="anim-view-content min-w-0 flex-1">
                <InlineErrorBoundary><Workspace pane="secondary" grouped/></InlineErrorBoundary>
              </div>
            </>) : (<div className="min-w-0 flex-1">
                <InlineErrorBoundary><Workspace /></InlineErrorBoundary>
              </div>)}
          </Suspense>
        </main>

        {/* The assistant's column belongs to the notebook's frame rather than to one pane, so it keeps
            its thread while the reader moves between notes — and it is not drawn on a phone, where the
            assistant has a tab of its own and a third column would be a slice of the page. */}
        {showAssistantDock && <AssistantDock />}
      </div>

      <Drawer open={navAsDrawer} onClose={() => toggleNavDrawer(false)} side="left" width={Math.min(NAV_DRAWER_MAX_WIDTH, Math.round(window.innerWidth * NAV_DRAWER_VIEWPORT_RATIO))} title={t("common.navigation")}>
        <Sidebar density="touch" onCollapse={() => toggleNavDrawer(false)}/>
      </Drawer>

      <OverlayHost />
    </div>);
}

const NAV_DRAWER_MAX_WIDTH = 320;
const NAV_DRAWER_VIEWPORT_RATIO = 0.85;

function MobileShell() {
    const pane = useUi((s) => s.mobilePane);
    const setPane = useUi((s) => s.setMobilePane);
    const activeNoteId = useUi((s) => s.activeNoteId);
    const notePane = pane === 'editor' || pane === 'preview';
    useEffect(() => {
        if (pane === 'nav' || (!activeNoteId && notePane))
            setPane('list');
    }, [activeNoteId, notePane, pane, setPane]);
    const tabs = [
        { id: 'list' as const, icon: <FileText size={19}/>, label: t("common.note") },
        { id: 'editor' as const, icon: <PencilLine size={19}/>, label: t("common.edit") },
        { id: 'preview' as const, icon: <Eye size={19}/>, label: t('mobile.view') },
        { id: 'account' as const, icon: <UserRound size={19}/>, label: t('mobile.account') },
    ];
    return (<div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)] pt-[env(safe-area-inset-top)]">
      <div className="relative min-h-0 flex-1">
        <div aria-hidden={pane !== 'account'} inert={pane !== 'account'} data-active={pane === 'account' || undefined} className="mobile-pane-layer absolute inset-0">
          {pane === 'account' && <MobileAccount />}
        </div>
        <div aria-hidden={pane !== 'list'} inert={pane !== 'list'} data-active={pane === 'list' || undefined} className="mobile-pane-layer absolute inset-0">
          <NoteList />
        </div>
        <div aria-hidden={!notePane} inert={!notePane} data-active={notePane || undefined} data-from="right" className="mobile-pane-layer absolute inset-0">
          {notePane && activeNoteId && (<Suspense fallback={<WorkspaceFallback />}><Workspace onMobileBack={() => setPane('list')}/></Suspense>) }
        </div>
      </div>

      <nav aria-label={t("shell.mobile_navigation")} className="mobile-bottom-nav flex h-[calc(64px+env(safe-area-inset-bottom))] shrink-0 items-stretch justify-around border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] pb-[env(safe-area-inset-bottom)]">
        {tabs.map((tab) => (<button key={tab.id} type="button" disabled={!activeNoteId && (tab.id === 'editor' || tab.id === 'preview')} aria-current={pane === tab.id ? 'page' : undefined} onClick={() => setPane(tab.id)} className={cn('flex min-w-0 flex-1 items-center justify-center text-[length:var(--text-12)] transition-colors disabled:opacity-40', pane === tab.id ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}>
            <span className="mobile-tab-content">{tab.icon}<span>{tab.label}</span></span>
          </button>))}
      </nav>

      <OverlayHost />
    </div>);
}
function WorkspaceFallback() {
    return (
        <div
            className="h-full min-w-0 flex-1 overflow-hidden bg-[var(--bg-editor)]"
            aria-busy="true"
            aria-label={t("workspace.loading_note_content")}
        >
            <EditorSkeleton />
        </div>
    );
}

function OverlayHost() {
    const breakpoint = useBreakpoint();
    const panel = useUi((s) => s.panel);
    const emojiOpen = useEmojiPicker((s) => s.open);
    const linkEditOpen = useLinkEditor((s) => s.request !== null);
    const taskEditOpen = useTaskEditor((s) => s.request !== null);
    const postponeOpen = usePostponeMenu((s) => s.request !== null);
    const omnisearch = useOmnisearch();
    const closePanel = useUi((s) => s.closePanel);
    const role = useSession((s) => s.user?.role);
    const updateDialogOpen = useUpdate((s) => s.dialogOpen);
    return (<>
      <Suspense fallback={null}>
        {panel === 'command' && <CommandPalette initialQuery="> " onClose={closePanel}/>}
        {panel === 'shortcuts' && <ShortcutsPanel onClose={closePanel}/>}
        {panel === 'graph' && <GraphPanel onClose={closePanel}/>}
        {panel === 'notes-table' && <NotesPropertyTable onClose={closePanel}/>}
        {panel === 'folders' && <ManageFoldersPanel onClose={closePanel}/>}
        {panel === 'templates' && <TemplateGallery onClose={closePanel}/>}
        {panel === 'share' && <SharePanel onClose={closePanel}/>}
        {panel === 'share-hub' && <ShareHubModal open onClose={closePanel} initialView={breakpoint === 'desktop' ? 'table' : 'grid'}/>}
        {panel === 'versions' && <VersionsPanel onClose={closePanel}/>}
        {omnisearch.open && <OmnisearchPrompt mode={omnisearch.mode} seed={omnisearch.seed} noteId={omnisearch.noteId}/>}
        {emojiOpen && <EmojiPickerHost />}
        {linkEditOpen && <LinkEditorPopover />}
        {taskEditOpen && <TaskEditorHost />}
        {postponeOpen && <PostponeMenuHost />}
      {panel === 'quickadd' && <QuickAddLauncher onClose={closePanel}/>}
      </Suspense>
      {role === 'owner' && updateDialogOpen && (<Suspense fallback={null}>
        <UpdateDialog />
      </Suspense>)}
      <PinnedWindowsLayer />
      <FileOpenHandler />
    </>);
}

const ui = () => useUi.getState();
const notes = () => useNotes.getState();
const hasNote = () => {
    const id = ui().activeNoteId;
    return Boolean(id && notes().notes[id] && !notes().notes[id].deletedAt);
};

// The shell's keys as data rather than as an argument to `registerAll`: the shortcut reference has to
// list them, and a key one surface owes to another (the projector owns `?` while a show is up) can
// only be tested against a list somebody can read.
export const GLOBAL_HOTKEYS: Hotkey[] = [
    {
        id: 'command',
        combo: APP_SHORTCUTS.command,
        description: () => t("common.command_palette"),
        group: () => t("shell.global"),
        allowInInput: true,
        allowInOverlay: true,
        handler: () => ui().togglePanel('command'),
    },
    {
        id: 'new-note',
        combo: APP_SHORTCUTS.newNote,
        description: () => t("common.new_note"),
        group: () => t("shell.global"),
        allowInInput: true,
        handler: () => void createContextualNote(),
    },
    {
        id: 'new-note-from-template',
        combo: APP_SHORTCUTS.templates,
        description: () => t("templates.new_note_from_template"),
        group: () => t("shell.global"),
        allowInInput: true,
        allowInOverlay: true,
        handler: () => ui().togglePanel('templates'),
    },
    {
        id: 'quickadd',
        combo: APP_SHORTCUTS.quickadd,
        description: () => t("quickadd.launcher_title"),
        group: () => t("shell.global"),
        allowInInput: true,
        allowInOverlay: true,
        enabled: () => useQuickAdd.getState().settings.enabled,
        handler: () => ui().togglePanel('quickadd'),
    },
    {
        id: 'search',
        combo: APP_SHORTCUTS.search,
        description: () => t("shell.search_all_notes"),
        group: () => t("shell.global"),
        allowInInput: true,
        allowInOverlay: true,
        handler: () => ui().openSearchList(),
    },
    {
        id: 'omnisearch',
        combo: APP_SHORTCUTS.omnisearch,
        description: () => t('shell.omnisearch'),
        group: () => t('shell.global'),
        allowInInput: true,
        allowInOverlay: true,
        // Pressing the key again while the prompt is up must not wipe what the reader typed.
        enabled: () => !isOmnisearchOpen(),
        handler: () => openOmnisearch({ mode: 'vault' }),
    },
    {
        id: 'omnisearch-in-file',
        combo: APP_SHORTCUTS.omnisearchInFile,
        description: () => t('omnisearch.scope_file'),
        group: () => t('shell.global'),
        allowInInput: true,
        allowInOverlay: true,
        enabled: () => !isOmnisearchOpen() && hasNote(),
        handler: () => openOmnisearch({ mode: 'file' }),
    },
    {
        id: 'graph',
        combo: APP_SHORTCUTS.graph,
        description: () => t("common.graph"),
        group: () => t("shell.global"),
        allowInInput: true,
        allowInOverlay: true,
        handler: () => ui().togglePanel('graph'),
    },
    {
        id: 'settings',
        combo: APP_SHORTCUTS.settings,
        description: () => t("common.open_settings"),
        group: () => t("shell.global"),
        allowInInput: true,
        handler: () => ui().openPanel('settings'),
    },
    {
        id: 'toggle-list',
        combo: APP_SHORTCUTS.toggleList,
        description: () => t("shell.collapse_expand_list"),
        group: () => t("common.interface"),
        allowInInput: true,
        handler: () => ui().toggleList(),
    },
    {
        id: 'cycle-layout',
        combo: APP_SHORTCUTS.cycleLayout,
        description: () => t("shell.cycle_editor_split_preview"),
        group: () => t("common.interface"),
        allowInInput: true,
        enabled: hasNote,
        handler: () => {
            const order = ['live', 'split', 'preview'] as const;
            const uiState = ui();
            if (uiState.workspaceSecondaryNoteId) {
                const pane = uiState.activeWorkspacePane;
                const current = order.indexOf(uiState.workspacePaneLayouts[pane]);
                uiState.setWorkspacePaneLayout(pane, order[(current + 1) % order.length]);
                return;
            }
            const session = useSession.getState();
            const current = order.indexOf(session.settings.preview.layout);
            void session.updateSettings({
                preview: { layout: order[(current + 1) % order.length] },
            });
        },
    },
    {
        id: 'shortcuts',
        combo: APP_SHORTCUTS.shortcuts,
        description: () => t("shell.keyboard_shortcuts"),
        group: () => t("shell.global"),
        allowInInput: true,
        allowInOverlay: true,
        // While a show is up, `?` belongs to the projector: it opens the show's own key card
        // there, and an app-wide modal stacked over the talk would be the third thing on the
        // screen. The registry runs before the overlay's own listener and swallows the
        // keystroke it answers, so this is the gate.
        enabled: () => !usePresentation.getState().open,
        handler: () => ui().togglePanel('shortcuts'),
    },
    {
        id: 'save',
        combo: APP_SHORTCUTS.save,
        description: () => t("shell.save_now"),
        group: () => t("common.edit"),
        allowInInput: true,
        allowInOverlay: true,
        handler: () => void notes().flush({ immediate: true }),
    },
    {
        id: 'star',
        combo: APP_SHORTCUTS.star,
        description: () => t("shell.add_to_remove_from_favorites"),
        group: () => t("common.note"),
        allowInInput: true,
        enabled: hasNote,
        handler: () => {
            const id = ui().activeNoteId;
            const note = id ? notes().notes[id] : null;
            if (id && note)
                void notes().patchNote(id, { isStarred: !note.isStarred });
        },
    },
    {
        id: 'outline',
        combo: APP_SHORTCUTS.outline,
        description: () => t("shell.show_hide_outline"),
        group: () => t("common.interface"),
        allowInInput: true,
        enabled: hasNote,
        handler: () => ui().toggleOutline(),
    },
    {
        id: 'emoji',
        combo: APP_SHORTCUTS.emoji,
        description: () => t("command.open_emoji_picker"),
        group: () => t("common.edit"),
        // The editor is where the pick lands, so the key has to reach past the caret. An open overlay
        // already owns Escape and the tab order, so it does not also have to own this one.
        allowInInput: true,
        handler: () => openEmojiPicker(),
    },
    {
        id: 'lint-note',
        combo: APP_SHORTCUTS.lintNote,
        description: () => t('linter.command.lint_note'),
        group: () => t('linter.group'),
        // The key formats the note the reader is typing in, so it has to reach the caret; a linter
        // switched off must not answer it, or the chord would swallow the keystroke for nothing.
        allowInInput: true,
        enabled: () => hasNote() && useSession.getState().settings.linter.enabled,
        handler: () => void import('../../lib/linter/drive').then((drive) => drive.lintCurrentNote()),
    },
];

function useGlobalHotkeys(): void {
    useEffect(() => registerAll([...GLOBAL_HOTKEYS, ...PRESENTATION_HOTKEYS]), []);
}
