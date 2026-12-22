
import { Bot, ChevronRight, Cloud, ChevronsDown, ChevronsUp, Copy, FolderCog, GripVertical, History, LayoutGrid, List, Lock, MoreHorizontal, PanelLeft, Pin, Plus, Rows3, Search, Settings, Trash2, TrendingUp, Unplug, Upload } from 'lucide-react'
import { type Query } from '../../lib/query-match'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { Button, IconButton, Kbd } from '../../components/primitives'
import { Input, Segmented, Select } from '../../components/form'
import { Empty, LoadingBlock } from '../../components/feedback'
import { FilterInput } from '../../components/FilterInput'
import { Drawer, Menu, type MenuItem } from '../../components/overlay'
import { SelectMenu } from '../../components/select-menu'
import { AssistantDock } from '../chat'
import { type NavCategory, type NavLink } from '@shared/nav/model'
import type { NavAssistantContext } from '@shared/nav/assistant-context'
import { categoryDisplayName } from './api'
import { useNavStore } from './nav-store'
import { NavIcon } from './nav-icons'
import { NavLinkEditor } from './NavLinkEditor'
import { LinkCard } from './NavLinkCard'
import { NavLinkGrid } from './NavLinkGrid'
import { NavSettingsModal } from './NavSettings'
import { NavBackupModal } from './NavBackupPanel'
import { CategoryManagerModal, UnlockModal } from './NavCategories'
import { LinkCheckerModal } from './NavChecker'
import { NavDuplicatesModal } from './NavDuplicatesModal'
import { NavTrashModal } from './NavTrashModal'
import { NavArchiveModal } from './NavArchiveModal'
import { ImportExportModal, QrModal } from './NavImport'
import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, SectionTitle, SyncBadge, clampSidebarWidth } from './nav-app-support'
import type { SearchSuggestion } from './nav-app-support'

import type { Dispatch, SetStateAction, RefObject, JSX } from 'react'
import type { NavSettings, NavSearchSource } from '@shared/nav/model'
import type { NavSyncState } from './nav-store'
export interface NavAppViewProps {
  setMobileOpen: Dispatch<SetStateAction<boolean>>;
  sidebarHidden: boolean;
  setSidebarHidden: Dispatch<SetStateAction<boolean>>;
  settings: NavSettings;
  submitSearch: (event: React.FormEvent) => Promise<void>;
  changeMode: (mode: "internal" | "external") => void;
  activeSearchSource: NavSearchSource | null;
  changeEngine: (id: string) => void;
  tags: string[];
  tagFilter: string | null;
  setTagFilter: Dispatch<SetStateAction<string | null>>;
  searchContainerRef: RefObject<HTMLDivElement | null>;
  suggestions: SearchSuggestion[];
  setSuggestionsOpen: Dispatch<SetStateAction<boolean>>;
  setSuggestionIndex: Dispatch<SetStateAction<number>>;
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  setQuery: (query: string) => void;
  handleSearchKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  compiledQuery: Query;
  suggestionsOpen: boolean;
  suggestionIndex: number;
  applySuggestion: (suggestion: SearchSuggestion) => void;
  sync: NavSyncState;
  openCategoryManager: (target?: { editId?: string | null; parentId?: string | null; deleteId?: string | null; } | null) => void;
  setBackupOpen: Dispatch<SetStateAction<boolean>>;
  detailed: boolean;
  toggleCardStyle: () => void;
  setCheckerOpen: Dispatch<SetStateAction<boolean>>;
  setDuplicatesOpen: Dispatch<SetStateAction<boolean>>;
  setTrashOpen: Dispatch<SetStateAction<boolean>>;
  openEditor: (link?: NavLink | null, initial?: { title: string; url: string; } | null) => void;
  assistantDockOpen: boolean;
  setAssistantDock: (open: boolean) => void;
  settingsAnchor: RefObject<HTMLButtonElement | null>;
  setSettingsMenuOpen: Dispatch<SetStateAction<boolean>>;
  error: string | null;
  loadMoreError: string | null;
  loadMore: () => Promise<void>;
  selectedLinks: Set<string>;
  bulkTags: string;
  setBulkTags: Dispatch<SetStateAction<string>>;
  bulkTag: () => Promise<void>;
  bulkCategory: string;
  setBulkCategory: Dispatch<SetStateAction<string>>;
  categories: NavCategory[];
  bulkMove: () => Promise<void>;
  bulkDelete: () => Promise<void>;
  setSelectedLinks: Dispatch<SetStateAction<Set<string>>>;
  sidebarWidth: number;
  openCategoryMenu: (event: React.MouseEvent, category: NavCategory | null) => void;
  expandableRoots: NavCategory[];
  allRootsExpanded: boolean;
  setExpanded: Dispatch<SetStateAction<Set<string>>>;
  sidebar: () => JSX.Element;
  setSidebarWidth: Dispatch<SetStateAction<number>>;
  handleSidebarResizeKey: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  sidebarResizeRef: RefObject<{ pointerId: number; startX: number; startWidth: number; } | null>;
  mainRef: RefObject<HTMLElement | null>;
  subcategories: NavCategory[];
  rootScope: "all" | "self";
  setRootScope: Dispatch<SetStateAction<"all" | "self">>;
  selectCategory: (categoryId: string | null, subcategoryId?: string | null) => void;
  selectedRoot: NavCategory | null;
  selectedSubcategory: string | null;
  categoryCount: (category: NavCategory) => number | null;
  chooseCategory: (category: NavCategory | null, subcategory?: string | null) => void;
  isLocked: (category: NavCategory) => boolean;
  showSmart: boolean;
  recent: NavLink[];
  recordOpen: (link: NavLink) => void;
  removeLink: (link: NavLink) => Promise<void>;
  openMenu: (link: NavLink, point: { x: number; y: number; }) => void;
  frequent: { link: NavLink; count: number; }[];
  paged: boolean;
  remoteFilter: boolean;
  searchError: string | null;
  remoteNextOffset: number | null;
  loadMoreSearch: () => Promise<void>;
  setSearchAttempt: Dispatch<SetStateAction<number>>;
  searchLoading: boolean;
  remoteLinks: NavLink[];
  pinned: NavLink[];
  displayPinnedTotal: number;
  canSortPinned: boolean;
  sortingPinned: boolean;
  setSortingPinned: Dispatch<SetStateAction<boolean>>;
  pageKey: string;
  toggleLinkSelection: (link: NavLink) => void;
  moveWithin: (list: NavLink[], link: NavLink, direction: -1 | 1, categoryId: string | null, trigger: HTMLButtonElement) => Promise<void>;
  dropOn: (list: NavLink[], target: NavLink, categoryId: string | null) => void;
  setDragId: Dispatch<SetStateAction<string | null>>;
  hasMorePinned: boolean;
  pageLoading: boolean;
  advancePinned: () => void;
  displayNormalTotal: number;
  canSortNormal: boolean;
  sortingNormal: boolean;
  setSortingNormal: Dispatch<SetStateAction<boolean>>;
  normal: NavLink[];
  hasMoreNormal: boolean;
  setImportOpen: Dispatch<SetStateAction<boolean>>;
  normalScopeId: string | null;
  loadMoreRef: RefObject<HTMLDivElement | null>;
  advanceNormal: () => void;
  navContext: NavAssistantContext;
  mobileOpen: boolean;
  editor: { open: boolean; link: NavLink | null; initial: { title: string; url: string; } | null; defaultCategoryId?: string; };
  setEditor: Dispatch<SetStateAction<{ open: boolean; link: NavLink | null; initial: { title: string; url: string; } | null; defaultCategoryId?: string; }>>;
  categoryManagerOpen: boolean;
  closeCategoryManager: () => void;
  categoryManagerTarget: { editId?: string | null; parentId?: string | null; deleteId?: string | null; } | null;
  unlockCategory: NavCategory | null;
  setUnlockCategory: Dispatch<SetStateAction<NavCategory | null>>;
  checkerOpen: boolean;
  duplicatesOpen: boolean;
  trashOpen: boolean;
  archiveLink: NavLink | null;
  setArchiveLink: Dispatch<SetStateAction<NavLink | null>>;
  importOpen: boolean;
  qr: { url: string; title: string; } | null;
  setQr: Dispatch<SetStateAction<{ url: string; title: string; } | null>>;
  settingsOpen: boolean;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  backupOpen: boolean;
  settingsMenuOpen: boolean;
  context: { point: { x: number; y: number; } | null; close: () => void; openAt: (at: { x: number; y: number; }) => void; onContextMenu: (event: React.MouseEvent) => void; };
  menuLink: NavLink | null;
  setMenuLink: Dispatch<SetStateAction<NavLink | null>>;
  menuItems: MenuItem[];
  categoryMenu: { category: NavCategory | null; point: { x: number; y: number; }; } | null;
  setCategoryMenu: Dispatch<SetStateAction<{ category: NavCategory | null; point: { x: number; y: number; }; } | null>>;
  categoryMenuItemsFor: (category: NavCategory | null) => MenuItem[];
}

export function NavAppView({
  setMobileOpen,
  sidebarHidden,
  setSidebarHidden,
  settings,
  submitSearch,
  changeMode,
  activeSearchSource,
  changeEngine,
  tags,
  tagFilter,
  setTagFilter,
  searchContainerRef,
  suggestions,
  setSuggestionsOpen,
  setSuggestionIndex,
  searchRef,
  query,
  setQuery,
  handleSearchKeyDown,
  compiledQuery,
  suggestionsOpen,
  suggestionIndex,
  applySuggestion,
  sync,
  openCategoryManager,
  setBackupOpen,
  detailed,
  toggleCardStyle,
  setCheckerOpen,
  setDuplicatesOpen,
  setTrashOpen,
  openEditor,
  assistantDockOpen,
  setAssistantDock,
  settingsAnchor,
  setSettingsMenuOpen,
  error,
  loadMoreError,
  loadMore,
  selectedLinks,
  bulkTags,
  setBulkTags,
  bulkTag,
  bulkCategory,
  setBulkCategory,
  categories,
  bulkMove,
  bulkDelete,
  setSelectedLinks,
  sidebarWidth,
  openCategoryMenu,
  expandableRoots,
  allRootsExpanded,
  setExpanded,
  sidebar,
  setSidebarWidth,
  handleSidebarResizeKey,
  sidebarResizeRef,
  mainRef,
  subcategories,
  rootScope,
  setRootScope,
  selectCategory,
  selectedRoot,
  selectedSubcategory,
  categoryCount,
  chooseCategory,
  isLocked,
  showSmart,
  recent,
  recordOpen,
  removeLink,
  openMenu,
  frequent,
  paged,
  remoteFilter,
  searchError,
  remoteNextOffset,
  loadMoreSearch,
  setSearchAttempt,
  searchLoading,
  remoteLinks,
  pinned,
  displayPinnedTotal,
  canSortPinned,
  sortingPinned,
  setSortingPinned,
  pageKey,
  toggleLinkSelection,
  moveWithin,
  dropOn,
  setDragId,
  hasMorePinned,
  pageLoading,
  advancePinned,
  displayNormalTotal,
  canSortNormal,
  sortingNormal,
  setSortingNormal,
  normal,
  hasMoreNormal,
  setImportOpen,
  normalScopeId,
  loadMoreRef,
  advanceNormal,
  navContext,
  mobileOpen,
  editor,
  setEditor,
  categoryManagerOpen,
  closeCategoryManager,
  categoryManagerTarget,
  unlockCategory,
  setUnlockCategory,
  checkerOpen,
  duplicatesOpen,
  trashOpen,
  archiveLink,
  setArchiveLink,
  importOpen,
  qr,
  setQr,
  settingsOpen,
  setSettingsOpen,
  backupOpen,
  settingsMenuOpen,
  context,
  menuLink,
  setMenuLink,
  menuItems,
  categoryMenu,
  setCategoryMenu,
  categoryMenuItemsFor,
}: NavAppViewProps) {
  const offlineDiscarded = useNavStore((state) => state.offlineDiscarded)
  const offlineDiscardError = useNavStore((state) => state.offlineDiscardError)
  const clearOfflineQueue = useNavStore((state) => state.clearOfflineQueue)
  const dismissOfflineDiscarded = useNavStore((state) => state.dismissOfflineDiscarded)
  const pinnedIds = new Set(pinned.map((link) => link.id))
  const recentVisible = recent.filter((link) => !pinnedIds.has(link.id))
  const recentIds = new Set(recentVisible.map((link) => link.id))
  const frequentVisible = frequent.filter(({ link }) => !pinnedIds.has(link.id) && !recentIds.has(link.id))
  return (<div className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]" data-nav-app="">
      <header className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-2 sm:px-3">
        <div className="flex flex-wrap items-center gap-2">
          <IconButton label={t('nav.categories')} className="min-h-11 min-w-11 md:hidden" onClick={() => setMobileOpen(true)}><PanelLeft size={16} /></IconButton>
          {sidebarHidden && <IconButton label={t('nav.expand_sidebar')} className="hidden md:inline-flex" onClick={() => setSidebarHidden(false)}><PanelLeft size={16} /></IconButton>}
          <h1 className="min-w-0 max-w-[var(--nav-title-max-width)] truncate text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">{settings.display.navTitle || t('nav.title')}</h1>
          <form onSubmit={(event) => void submitSearch(event)} className="flex min-w-[var(--nav-search-min-width)] flex-1 flex-wrap items-center gap-1.5">
            {/* Named for what it actually switches: which search Enter submits to. Filtering the list is
                always on, so the old pair read as a scope filter over the bookmarks themselves. */}
            <Segmented size="sm" value={settings.search.mode} onChange={(value) => changeMode(value as 'internal' | 'external')} options={[{ value: 'internal', label: t('nav.search.internal') }, { value: 'external', label: t('nav.search.external') }]} label={t('nav.settings.mode')} />
            {settings.search.mode === 'external' && (
              <SelectMenu
                size="sm"
                label={t('nav.search.engine')}
                value={activeSearchSource?.id ?? ''}
                options={settings.search.sources.filter((source) => source.enabled).map((source) => ({ value: source.id, label: source.name }))}
                onChange={changeEngine}
                placeholder={t('nav.search.engine')}
                className="max-w-[var(--nav-engine-max-width)]"
              />
            )}
            {tags.length > 0 && (
              <Select
                aria-label={t('nav.tags.filter')}
                value={tagFilter ?? ''}
                onChange={(event) => setTagFilter(event.target.value || null)}
                className="max-w-[var(--nav-tag-filter-max-width)]"
              >
                <option value="">{t('nav.tags.all')}</option>
                {tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
              </Select>
            )}
            <div
              ref={searchContainerRef}
              className="relative min-w-[var(--nav-search-field-min-width)] flex-1"
              onFocus={() => { if (suggestions.length > 0) setSuggestionsOpen(true) }}
              onBlur={(event) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
                setSuggestionsOpen(false)
                setSuggestionIndex(-1)
              }}
            >
              <FilterInput
                inputRef={searchRef}
                value={query}
                onChange={(value) => { setQuery(value); setSuggestionsOpen(Boolean(value.trim())) }}
                onKeyDown={handleSearchKeyDown}
                query={compiledQuery}
                label={t('nav.search.placeholder')}
                placeholder={activeSearchSource && settings.search.mode === 'external' ? t('nav.search.use_engine', { name: activeSearchSource.name }) : t('nav.search.placeholder')}
                size="panel"
                className="mt-0 w-full"
                role="combobox"
                aria-expanded={suggestionsOpen && suggestions.length > 0}
                aria-controls={suggestionsOpen && suggestions.length > 0 ? 'nav-search-suggestions' : undefined}
                aria-activedescendant={suggestionsOpen && suggestionIndex >= 0 ? `nav-search-suggestion-${suggestionIndex}` : undefined}
                trailing={!query ? <span className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 md:inline-flex"><Kbd keys={['/']} /></span> : undefined}
              />
              {suggestionsOpen && suggestions.length > 0 && (
                <div id="nav-search-suggestions" role="listbox" className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 shadow-[var(--shadow-pop)]">
                  {suggestions.map((suggestion, index) => (
                    <Button
                      key={suggestion.id}
                      id={`nav-search-suggestion-${index}`}
                      role="option"
                      aria-selected={suggestionIndex === index}
                      tabIndex={-1}
                      variant="ghost"
                      size="sm"
                      block
                      className={cn('justify-start text-left', suggestionIndex === index && 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]')}
                      onMouseEnter={() => setSuggestionIndex(index)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applySuggestion(suggestion)}
                    >
                      {suggestion.kind === 'category' ? <FolderCog size={13} /> : <Search size={13} />}
                      <span className="truncate">{suggestion.label}</span>
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </form>
          <SyncBadge status={sync} />
          <div className="ml-auto flex items-center gap-1">
            <Button size="sm" variant="secondary" className="min-h-11 md:min-h-0" icon={detailed ? <Rows3 size={14} /> : <LayoutGrid size={14} />} onClick={toggleCardStyle} title={!detailed && settings.display.density === 'compact' ? t('nav.card_switch_detailed_hint') : t('nav.card_style')} aria-label={detailed ? t('nav.card_switch_simple') : t('nav.card_switch_detailed')}>{detailed ? t('nav.card_switch_simple') : t('nav.card_switch_detailed')}</Button>
            <Button size="sm" variant="primary" className="min-h-11 md:min-h-0" icon={<Plus size={14} />} trailing={<span className="hidden md:inline-flex"><Kbd keys={['n']} /></span>} onClick={() => openEditor()}>{t('nav.add')}</Button>
            <Button ref={settingsAnchor} size="sm" variant="secondary" className="min-h-11 md:min-h-0" icon={<MoreHorizontal size={14} />} onClick={() => setSettingsMenuOpen(true)}>{t('nav.more')}</Button>
          </div>
        </div>
      </header>
      {(error === 'offline' || error === 'offline_queue') && (
        <div role="status" className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--warning-soft)] px-3 py-1.5 text-center text-[length:var(--text-11-5)] text-[var(--warning)]">
          <span>{t(error === 'offline' ? 'nav.offline.active' : 'nav.offline.queued')}</span>
          {error === 'offline_queue' && (
            <Button size="sm" variant="ghost" onClick={clearOfflineQueue}>{t('nav.offline.clear_queue')}</Button>
          )}
        </div>
      )}
      {offlineDiscarded > 0 && (
        <div role="status" className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--danger-soft)] px-3 py-1.5 text-center text-[length:var(--text-11-5)] text-[var(--danger)]">
          <span>
            {t('nav.offline.discarded', { count: offlineDiscarded })}
            {offlineDiscardError ? ` · ${offlineDiscardError}` : ''}
          </span>
          <Button size="sm" variant="ghost" onClick={dismissOfflineDiscarded}>{t('nav.close')}</Button>
        </div>
      )}
      {loadMoreError && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-11-5)] text-[var(--danger)]">
          <span>{t('nav.load_more_failed')}</span>
          <Button size="sm" variant="ghost" onClick={() => void loadMore()}>{t('nav.retry')}</Button>
        </div>
      )}

      {selectedLinks.size > 0 && (
        <section aria-label={t('nav.bulk.title')} className="mx-2 mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 sm:mx-3">
          <span role="status" aria-live="polite" className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('nav.checker.selected', { count: selectedLinks.size })}</span>
          <Input value={bulkTags} onChange={(event) => setBulkTags(event.target.value)} placeholder={t('nav.bulk.tags_placeholder')} aria-label={t('nav.bulk.tags')} className="w-40" />
          <Button size="sm" variant="secondary" onClick={() => void bulkTag()}>{t('nav.bulk.tag')}</Button>
          <Select value={bulkCategory} onChange={(event) => setBulkCategory(event.target.value)} aria-label={t('nav.bulk.move')} className="w-40">
            <option value="">{t('nav.bulk.move')}</option>
            {categories.map((category) => <option key={category.id} value={category.id}>{categoryDisplayName(category.name, category.kind)}</option>)}
          </Select>
          <Button size="sm" variant="secondary" disabled={!bulkCategory} onClick={() => void bulkMove()}>{t('nav.bulk.move')}</Button>
          <Button size="sm" variant="danger" onClick={() => void bulkDelete()}>{t('nav.delete')}</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelectedLinks(new Set())}>{t('nav.bulk.clear')}</Button>
        </section>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {!sidebarHidden && (
          <>
            <aside style={{ width: sidebarWidth }} onContextMenu={(event) => { if (event.target === event.currentTarget) openCategoryMenu(event, null) }} className="hidden shrink-0 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] md:block">
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-[length:var(--text-10-5)] font-semibold uppercase tracking-wide text-[var(--text-quaternary)]">{t('nav.categories')}</span>
              <div className="flex items-center gap-0.5">
                {expandableRoots.length > 0 && (
                  <IconButton
                    label={allRootsExpanded ? t('nav.collapse_all') : t('nav.expand_all')}
                    size="sm"
                    onClick={() => setExpanded(allRootsExpanded ? new Set() : new Set(expandableRoots.map((category) => category.id)))}
                  >
                    {allRootsExpanded ? <ChevronsUp size={13} /> : <ChevronsDown size={13} />}
                  </IconButton>
                )}
                <IconButton label={t('nav.collapse_sidebar')} size="sm" onClick={() => setSidebarHidden(true)}><ChevronRight size={13} className="rotate-180" /></IconButton>
              </div>
            </div>
            {sidebar()}
          </aside>
          <div
            role="separator"
            aria-label={t('nav.sidebar.resize')}
            aria-orientation="vertical"
            aria-valuemin={SIDEBAR_MIN_WIDTH}
            aria-valuemax={SIDEBAR_MAX_WIDTH}
            aria-valuenow={sidebarWidth}
            tabIndex={0}
            onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
            onKeyDown={handleSidebarResizeKey}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              sidebarResizeRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: sidebarWidth }
            }}
            onPointerMove={(event) => {
              const resize = sidebarResizeRef.current
              if (!resize || resize.pointerId !== event.pointerId) return
              setSidebarWidth(clampSidebarWidth(resize.startWidth + event.clientX - resize.startX))
            }}
            onPointerUp={(event) => {
              if (sidebarResizeRef.current?.pointerId !== event.pointerId) return
              sidebarResizeRef.current = null
              if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
            }}
            onPointerCancel={() => { sidebarResizeRef.current = null }}
            className="group hidden w-2 shrink-0 cursor-col-resize touch-none items-center justify-center bg-[var(--bg-sunken)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] md:flex"
          >
            <span className="h-full w-px bg-[var(--border-subtle)] group-hover:bg-[var(--accent)]" aria-hidden="true" />
          </div>
          </>
        )}
        <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto p-2 sm:p-3">
          {subcategories.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] pb-2">
              <Segmented
                size="sm"
                label={t('nav.category.scope')}
                value={rootScope}
                onChange={(value) => { setRootScope(value as 'all' | 'self'); selectCategory(selectedRoot!.id, null) }}
                options={[{ value: 'all', label: t('nav.category.scope_all') }, { value: 'self', label: t('nav.category.scope_self') }]}
              />
              <Button variant={!selectedSubcategory ? 'secondary' : 'subtle'} size="sm" aria-current={!selectedSubcategory ? 'true' : undefined} onClick={() => selectCategory(selectedRoot!.id, null)} className={cn('min-h-11 rounded-full px-2.5 py-1 text-[length:var(--text-11-5)] md:min-h-0', !selectedSubcategory ? 'border-transparent bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)] hover:bg-[var(--accent-soft)]' : '')}>
                {t('nav.all')}<span className="ml-1 opacity-70">{categoryCount(selectedRoot!) ?? '—'}</span>
              </Button>
              {subcategories.map((sub) => (
                <Button key={sub.id} variant={selectedSubcategory === sub.id ? 'secondary' : 'subtle'} size="sm" aria-current={selectedSubcategory === sub.id ? 'true' : undefined} onClick={() => chooseCategory(selectedRoot, sub.id)} className={cn('flex min-h-11 items-center gap-1 rounded-full px-2.5 py-1 text-[length:var(--text-11-5)] md:min-h-0', selectedSubcategory === sub.id ? 'border-transparent bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)] hover:bg-[var(--accent-soft)]' : '')}>
                  <NavIcon name={sub.icon} size={12} />{categoryDisplayName(sub.name, sub.kind)}{isLocked(sub) && <Lock size={10} className="text-[var(--warning)]" aria-label={t('nav.locked')} role="img" />}<span className="opacity-70">{categoryCount(sub) ?? '—'}</span>
                </Button>
              ))}
            </div>
          )}

          {showSmart && recentVisible.length > 0 && (
            <section className="mb-5">
              <SectionTitle icon={<History size={14} />} title={t('nav.recent')} count={recentVisible.length} />
              <div className={cn('grid items-stretch [grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr))]', detailed ? 'gap-3' : 'gap-2')}>
                {recentVisible.map((link) => <LinkCard key={link.id} link={link} detailed={detailed} openInNewTab={settings.display.openInNewTab} sorting={false} hidePinnedBadge onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={() => {}} onDropOn={() => {}} />)}
              </div>
            </section>
          )}
          {showSmart && frequentVisible.length > 0 && (
            <section className="mb-5">
              <SectionTitle icon={<TrendingUp size={14} />} title={t('nav.frequent')} count={frequentVisible.length} />
              <div className={cn('grid items-stretch [grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr))]', detailed ? 'gap-3' : 'gap-2')}>
                {frequentVisible.map(({ link, count }) => <LinkCard key={link.id} link={link} detailed={detailed} openInNewTab={settings.display.openInNewTab} visitCount={count} sorting={false} hidePinnedBadge onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={() => {}} onDropOn={() => {}} />)}
              </div>
            </section>
          )}

          {paged && remoteFilter && searchError && (
            <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
              <span>{searchError}</span>
              <Button size="sm" variant="ghost" onClick={() => remoteNextOffset !== null ? void loadMoreSearch() : setSearchAttempt((value) => value + 1)}>{t('common.retry')}</Button>
            </div>
          )}
          {paged && remoteFilter && searchLoading && remoteLinks.length === 0 && <LoadingBlock label={t('common.loading')} />}

          {pinned.length > 0 && (
            <section className="mb-5">
              <SectionTitle
                icon={<Pin size={14} />}
                title={t('nav.pinned')}
                count={displayPinnedTotal}
                action={canSortPinned ? <Button size="sm" variant={sortingPinned ? 'primary' : 'ghost'} icon={<GripVertical size={13} />} onClick={() => setSortingPinned(!sortingPinned)}>{sortingPinned ? t('nav.sort_done') : t('nav.sort')}</Button> : undefined}
              />
              <NavLinkGrid
                links={pinned}
                detailed={detailed}
                sorting={sortingPinned}
                layout={settings.display.layout}
                columns={settings.display.columns}
                resetKey={`pinned:${pageKey}`}
                scrollRootRef={mainRef}
                renderLink={(link) => <LinkCard key={link.id} link={link} detailed={detailed} openInNewTab={settings.display.openInNewTab} sorting={sortingPinned} selected={selectedLinks.has(link.id)} onSelect={toggleLinkSelection} onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={(item, direction, trigger) => void moveWithin(pinned, item, direction, null, trigger)} onDropOn={(target) => dropOn(pinned, target, null)} onDragStart={(item) => setDragId(item.id)} onDragEnd={() => setDragId(null)} />}
              />
              {hasMorePinned && (
                <div className="mt-3 flex justify-center">
                  <Button size="sm" variant="secondary" loading={pageLoading} onClick={advancePinned}>
                    {t('nav.load_more', { shown: pinned.length, total: displayPinnedTotal })}
                  </Button>
                </div>
              )}
            </section>
          )}

          <section>
            <SectionTitle
              icon={<List size={14} />}
              title={selectedSubcategory ? categoryDisplayName(categories.find((category) => category.id === selectedSubcategory)?.name ?? '', categories.find((category) => category.id === selectedSubcategory)?.kind) : selectedRoot?.name ? categoryDisplayName(selectedRoot.name, selectedRoot.kind) : t('nav.all')}
              count={displayNormalTotal}
              action={canSortNormal ? <Button size="sm" variant={sortingNormal ? 'primary' : 'ghost'} icon={<GripVertical size={13} />} onClick={() => setSortingNormal(!sortingNormal)}>{sortingNormal ? t('nav.sort_done') : t('nav.sort')}</Button> : undefined}
            />
            {normal.length === 0 && !hasMoreNormal && pinned.length > 0 ? (
              <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] px-3 py-5 text-center text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('nav.empty.no_more')}</p>
            ) : normal.length === 0 && !hasMoreNormal ? (
              <Empty art="folder" title={remoteFilter ? t('nav.empty_search.title') : t('nav.empty.title')} description={remoteFilter ? t('nav.empty_search.description') : t('nav.empty.description')} action={!remoteFilter ? <div className="flex flex-wrap justify-center gap-2"><Button icon={<Plus size={13} />} onClick={() => openEditor()}>{t('nav.add')}</Button><Button variant="secondary" icon={<Upload size={13} />} onClick={() => setImportOpen(true)}>{t('nav.import_short')}</Button></div> : undefined} />
            ) : (
              <>
                <NavLinkGrid
                  links={normal}
                  detailed={detailed}
                  sorting={sortingNormal}
                  layout={settings.display.layout}
                  columns={settings.display.columns}
                  resetKey={`normal:${pageKey}`}
                  scrollRootRef={mainRef}
                  renderLink={(link) => <LinkCard key={link.id} link={link} detailed={detailed} openInNewTab={settings.display.openInNewTab} sorting={sortingNormal} selected={selectedLinks.has(link.id)} onSelect={toggleLinkSelection} onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={(item, direction, trigger) => void moveWithin(normal, item, direction, normalScopeId, trigger)} onDropOn={(target) => dropOn(normal, target, normalScopeId)} onDragStart={(item) => setDragId(item.id)} onDragEnd={() => setDragId(null)} />}
                />
                {hasMoreNormal && (
                  <div ref={loadMoreRef} className="mt-3 flex justify-center">
                    <Button size="sm" variant="secondary" loading={pageLoading} onClick={advanceNormal}>
                      {t('nav.load_more', { shown: normal.length, total: displayNormalTotal })}
                    </Button>
                  </div>
                )}
              </>
            )}
          </section>
        </main>
        {assistantDockOpen && <AssistantDock surface="nav" nav={navContext} />}
      </div>

      <Drawer open={mobileOpen} onClose={() => setMobileOpen(false)} side="left" width={300} title={t('nav.categories')} bodyClassName="nav-surface" className="nav-surface">
        {sidebar()}
      </Drawer>

      <NavLinkEditor
        open={editor.open}
        link={editor.link}
        initial={editor.initial}
        defaultCategoryId={editor.defaultCategoryId}
        onClose={() => setEditor({ open: false, link: null, initial: null })}
      />
      <CategoryManagerModal open={categoryManagerOpen} onClose={closeCategoryManager} initialEditId={categoryManagerTarget?.editId ?? null} initialParentId={categoryManagerTarget?.parentId} initialDeleteId={categoryManagerTarget?.deleteId ?? null} />
      <UnlockModal
        category={unlockCategory}
        onClose={() => {
          const locked = unlockCategory
          setUnlockCategory(null)
          if (locked && useNavStore.getState().unlocks[locked.id]) {
            if (locked.parentId) selectCategory(locked.parentId, locked.id)
            else selectCategory(locked.id, null)
          }
        }}
      />
      <LinkCheckerModal open={checkerOpen} onClose={() => setCheckerOpen(false)} onEditLink={(link) => { setCheckerOpen(false); openEditor(link) }} />
      <NavDuplicatesModal open={duplicatesOpen} onClose={() => setDuplicatesOpen(false)} />
      <NavTrashModal open={trashOpen} onClose={() => setTrashOpen(false)} />
      <NavArchiveModal link={archiveLink} onClose={() => setArchiveLink(null)} />
      <ImportExportModal open={importOpen} onClose={() => setImportOpen(false)} />
      <QrModal open={Boolean(qr)} onClose={() => setQr(null)} url={qr?.url ?? ''} title={qr?.title ?? ''} />
      <NavSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <NavBackupModal open={backupOpen} onClose={() => setBackupOpen(false)} />

      <Menu
        anchor={settingsAnchor}
        open={settingsMenuOpen}
        onClose={() => setSettingsMenuOpen(false)}
        items={[
          { id: 'categories', label: t('nav.category_manager'), icon: <FolderCog size={13} />, onSelect: () => openCategoryManager() },
          { id: 'import', label: t('nav.import_export'), icon: <Upload size={13} />, onSelect: () => setImportOpen(true) },
          { id: 'checker', label: t('nav.checker'), icon: <Unplug size={13} />, onSelect: () => setCheckerOpen(true) },
          { id: 'duplicates', label: t('nav.duplicates.title'), icon: <Copy size={13} />, onSelect: () => setDuplicatesOpen(true) },
          { id: 'trash', label: t('nav.trash.title'), icon: <Trash2 size={13} />, onSelect: () => setTrashOpen(true) },
          { id: 'webdav', label: t('nav.backup.title'), icon: <Cloud size={13} />, onSelect: () => setBackupOpen(true) },
          { id: 'ai', label: t('nav.ai.open'), icon: <Bot size={13} />, onSelect: () => setAssistantDock(!assistantDockOpen) },
          { id: 'settings', label: t('nav.settings'), icon: <Settings size={13} />, separatorBefore: true, onSelect: () => setSettingsOpen(true) },
        ]}
        align="end"
        width={210}
        label={t('nav.more')}
        className="nav-surface"
      />
      <Menu
        anchor={context.point ?? { x: 0, y: 0 }}
        open={Boolean(context.point && menuLink)}
        onClose={() => { context.close(); setMenuLink(null) }}
        items={menuItems}
        width={200}
        label={t('nav.more')}
        className="nav-surface"
      />
      <Menu
        anchor={categoryMenu?.point ?? { x: 0, y: 0 }}
        open={Boolean(categoryMenu)}
        onClose={() => setCategoryMenu(null)}
        items={categoryMenu ? categoryMenuItemsFor(categoryMenu.category) : []}
        width={220}
        label={t('nav.categories')}
        className="nav-surface"
      />
    </div>);
}
