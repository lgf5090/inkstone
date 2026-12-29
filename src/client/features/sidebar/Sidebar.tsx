import { SidebarDensityContext, type SidebarDensity } from './sidebar-density';
import { APP_SHORTCUTS } from '../../lib/shortcuts';
import { lazy, Suspense, useRef, useState } from 'react';
import { Archive, Brush, FilePlus2, FileText, LayoutTemplate, LogOut, Moon, Network, PanelLeft, PanelLeftClose, PenLine, ScanSearch, Settings, SquareChevronRight, Star, Sun, Trash2, Waypoints, Zap } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Avatar, IconButton, Logo, SectionLabel } from '../../components/primitives';
import { Menu, Tooltip, type MenuItem } from '../../components/overlay';
import { switchThemeWithTransition, useUi } from '../../store/ui';
import { useQuickAdd } from '../../store/quickadd';
import { useSession } from '../../store/session';
import { useUpdate } from '../../store/update';
import { createContextualNote, useNotes } from '../../store/notes';
import { useNavigationCounts } from '../../store/notes-selectors';
import { SidebarTags } from "@/features/tags/SidebarTags";
import { SidebarRecent } from './SidebarRecent';
import { SidebarVersions } from './SidebarVersions';
import { SidebarOutlinks } from './SidebarOutlinks';
import { SidebarBookmarks } from './SidebarBookmarks';
import { BacklinksPanel } from "@/features/workspace/BacklinksPanel";
import { SIDEBAR_PANEL_ID, SidebarTabStrip, tabId } from './SidebarTabs';
import { t } from "../../lib/i18n";
import { SearchButton } from "@/features/shell/SearchButton";
import { OmnisearchEntry, useOmnisearchEntryEnabled } from "@/features/omnisearch/OmnisearchEntry";
import { openOmnisearch } from "@/features/omnisearch/store";
import { SidebarCalendar } from './sidebar-calendar';
import { FolderSection } from './FolderSection';
import { ViewItem } from './ViewItem';
export { FolderSection } from './FolderSection';
// The graph canvas and its scene maths are only needed once a reader opens that tab, and the
// sidebar rides in the first bundle.
const LocalGraphPanel = lazy(() => import("@/features/graph/LocalGraphPanel").then((m) => ({ default: m.LocalGraphPanel })));



export function Sidebar({ collapsed = false, onCollapse, density = 'compact', }: {
    collapsed?: boolean;
    onCollapse?: () => void;
    density?: SidebarDensity;
}) {
    const view = useUi((s) => !s.listCollapsed && !s.searchList ? s.view : null);
    const openView = useUi((s) => s.openView);
    const sidebarTab = useUi((s) => s.sidebarTab);
    const activeNoteId = useUi((s) => s.activeNoteId);
    const openPanel = useUi((s) => s.openPanel);
    const counts = useNavigationCounts();
    return (<SidebarDensityContext.Provider value={density}>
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
        {sidebarTab === 'bookmarks' && <SidebarBookmarks />}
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
    </SidebarDensityContext.Provider>);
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
