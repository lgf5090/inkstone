
import { Bot, Eye, EyeOff, FileCode2, ArrowRightLeft, GitBranch, GitCompare, Keyboard, Loader2, Lock, Pencil, Plus, Trash2, Unlock, X } from 'lucide-react'
import type { DatabaseConnectionView, SchemaModel } from '@shared/development/database/types'
import { isImeComposing } from '../../../lib/ime'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { useUi } from '../../../store/ui'
import { Button, IconButton } from '../../../components/primitives'
import { Empty } from '../../../components/feedback'
import { Menu, Tooltip } from '../../../components/overlay'
import { type StudioDriver } from './drivers'
import { writeMaskPreference } from './sensitive-columns'
import type { StudioSelection, StudioTab } from './types'
import { nextTabId, tabKindIcon } from './studio-app-support'
import type { StudioTabState } from './studio-app-support'
import type { QueryDraftState } from './query-tab-support'
import type { Dispatch, SetStateAction, RefObject, JSX } from 'react'

export interface StudioMainRegionProps {
  tabs: StudioTabState[];
  activeTabId: string;
  Boolean: BooleanConstructor;
  dirtyTabs: Record<string, boolean>;
  queryDrafts: Record<string, QueryDraftState>;
  queryTabNumbers: Map<string, number>;
  tabTitle: (tab: StudioTab) => string;
  studioId: string;
  setActiveTabId: Dispatch<SetStateAction<string>>;
  focusTab: (id: string) => void;
  closeTab: (id: string) => void;
  menuAnchor: RefObject<HTMLButtonElement | null>;
  setMenuOpen: Dispatch<SetStateAction<boolean>>;
  menuOpen: boolean;
  assistantDockOpen: boolean;
  selection: StudioSelection | null;
  maskSensitive: boolean;
  setMaskSensitive: Dispatch<SetStateAction<boolean>>;
  sessionReadOnly: boolean;
  setSessionReadOnly: Dispatch<SetStateAction<boolean>>;
  setShortcutsOpen: Dispatch<SetStateAction<boolean>>;
  isSmall: boolean;
  activeSaved: DatabaseConnectionView | null;
  openQueryTab: (initialSql?: string) => void;
  schema: SchemaModel | null;
  openTab: (tab: StudioTabState) => void;
  openToolsTab: () => void;
  openErdTab: () => void;
  driver: StudioDriver | null;
  connections: DatabaseConnectionView[];
  setTransferOpen: Dispatch<SetStateAction<boolean>>;
  setCompareOpen: Dispatch<SetStateAction<boolean>>;
  setEditingConnection: Dispatch<SetStateAction<DatabaseConnectionView | null>>;
  setDialogOpen: Dispatch<SetStateAction<boolean>>;
  activeTab: StudioTabState | null;
  visitedTabIds: ReadonlySet<string>;
  renderTabContent: (tab: StudioTabState, active: boolean) => JSX.Element | null;
}

export function StudioMainRegion({
  tabs,
  activeTabId,
  Boolean,
  dirtyTabs,
  queryDrafts,
  queryTabNumbers,
  tabTitle,
  studioId,
  setActiveTabId,
  focusTab,
  closeTab,
  menuAnchor,
  setMenuOpen,
  menuOpen,
  assistantDockOpen,
  selection,
  maskSensitive,
  setMaskSensitive,
  sessionReadOnly,
  setSessionReadOnly,
  setShortcutsOpen,
  isSmall,
  activeSaved,
  openQueryTab,
  schema,
  openTab,
  openToolsTab,
  openErdTab,
  driver,
  connections,
  setTransferOpen,
  setCompareOpen,
  setEditingConnection,
  setDialogOpen,
  activeTab,
  visitedTabIds,
  renderTabContent,
}: StudioMainRegionProps) {
  return (<div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-1.5">
        <div
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
          role="tablist"
          aria-label={t('development.database.app.tabs')}
        >
          {tabs.map((tab) => {
            const active = tab.id === activeTabId
            const dirty = Boolean(dirtyTabs[tab.id] || (tab.kind === 'query' && queryDrafts[tab.id]?.dirty))
            const title = tab.kind === 'query' && queryTabNumbers.size > 1
              ? `${t('development.database.app.query')} ${queryTabNumbers.get(tab.id)}`
              : tabTitle(tab)
            const tabId = `${studioId}-tab-${tab.id}`
            const panelId = `${studioId}-panel-${tab.id}`
            return (
              <div
                key={tab.id}
                className={cn(
                  'group flex h-8 max-w-52 min-w-0 shrink-0 items-center gap-1 rounded-t-[var(--r-md)] border border-b-0 px-1 text-[length:var(--text-12)]',
                  active
                    ? 'border-[var(--border-default)] bg-[var(--bg-base)] text-[var(--text-primary)]'
                    : 'border-transparent text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <button
                  type="button"
                  id={tabId}
                  data-tab-id={tab.id}
                  data-query-dirty={tab.kind === 'query' ? queryDrafts[tab.id]?.dirty ?? false : undefined}
                  data-query-revision={tab.kind === 'query' ? queryDrafts[tab.id]?.revision : undefined}
                  className="flex h-full min-w-0 flex-1 items-center gap-1 rounded-t-[var(--r-sm)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent)]"
                  role="tab"
                  aria-selected={active}
                  aria-controls={panelId}
                  tabIndex={active ? 0 : -1}
                  onClick={() => setActiveTabId(tab.id)}
                  onKeyDown={(event) => {
                    if (isImeComposing(event)) return
                    const index = tabs.findIndex((entry) => entry.id === tab.id)
                    const next = event.key === 'ArrowLeft'
                      ? (index - 1 + tabs.length) % tabs.length
                      : event.key === 'ArrowRight'
                        ? (index + 1) % tabs.length
                        : event.key === 'Home'
                          ? 0
                          : event.key === 'End'
                            ? tabs.length - 1
                            : -1
                    if (next < 0) return
                    event.preventDefault()
                    const target = tabs[next]!.id
                    setActiveTabId(target)
                    focusTab(target)
                  }}
                >
                  {tabKindIcon(tab.kind)}
                  <span className="min-w-0 flex-1 truncate">{title}</span>
                  {dirty && (
                    <span role="img" aria-label={t('shell.unsaved_changes')} title={t('shell.unsaved_changes')} className="size-1.5 shrink-0 rounded-full bg-current" />
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`${t('development.database.app.close_tab')} ${title}`}
                  title={t('development.database.app.close_tab')}
                  onClick={() => closeTab(tab.id)}
                  className={cn(
                    'shrink-0 rounded p-0.5 text-[var(--text-quaternary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]',
                    active ? 'opacity-70 group-hover:opacity-100 group-focus-within:opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100',
                  )}
                >
                  <X size={12} />
                </button>
              </div>
            )
          })}
        </div>
        <Tooltip label={t('development.database.app.new_tab')}>
          <IconButton
            ref={menuAnchor}
            label={t('development.database.app.new_tab')}
            size="sm"
            onClick={() => setMenuOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <Plus size={14} />
          </IconButton>
        </Tooltip>
        <Tooltip label={t('development.database.app.assistant')}>
          <IconButton
            label={t('development.database.app.assistant')}
            size="sm"
            active={assistantDockOpen}
            onClick={() => useUi.getState().toggleAssistantDock()}
          >
            <Bot size={14} />
          </IconButton>
        </Tooltip>
        {selection && (
          <Tooltip label={t(maskSensitive ? 'development.database.app.mask_on' : 'development.database.app.mask_off')}>
            <IconButton
              label={t(maskSensitive ? 'development.database.app.mask_on' : 'development.database.app.mask_off')}
              size="sm"
              active={maskSensitive}
              aria-pressed={maskSensitive}
              onClick={() => setMaskSensitive((value) => {
                writeMaskPreference(!value)
                return !value
              })}
            >
              {maskSensitive ? <EyeOff size={14} /> : <Eye size={14} />}
            </IconButton>
          </Tooltip>
        )}
        {selection && (
          <Tooltip label={t(sessionReadOnly ? 'development.database.app.read_only_on' : 'development.database.app.read_only_off')}>
            <IconButton
              label={t(sessionReadOnly ? 'development.database.app.read_only_on' : 'development.database.app.read_only_off')}
              size="sm"
              active={sessionReadOnly}
              aria-pressed={sessionReadOnly}
              onClick={() => setSessionReadOnly((value) => !value)}
            >
              {sessionReadOnly ? <Lock size={14} /> : <Unlock size={14} />}
            </IconButton>
          </Tooltip>
        )}
        <Tooltip label={t('development.database.shortcuts.show')}>
          <IconButton
            label={t('development.database.shortcuts.show')}
            size="sm"
            onClick={() => setShortcutsOpen(true)}
          >
            <Keyboard size={14} />
          </IconButton>
        </Tooltip>
        {!isSmall && selection && (
          <span className="max-w-48 truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {selection.kind === 'local' ? selection.name : activeSaved?.name}
          </span>
        )}
      </div>

      <Menu
        anchor={menuAnchor}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        label={t('development.database.app.new_tab')}
        items={[
          { id: 'query', label: t('development.database.app.new_query'), icon: <FileCode2 size={13} />, onSelect: () => openQueryTab() },
          { id: 'table', label: t('development.database.app.new_table'), icon: <Pencil size={13} />, disabled: !schema, onSelect: () => { setMenuOpen(false); openTab({ id: nextTabId(), kind: 'schema' }) } },
          { id: 'tools', label: t('development.database.app.mass_ops'), icon: <Trash2 size={13} />, disabled: !schema || schema.tables.length === 0, onSelect: openToolsTab },
          { id: 'erd', label: t('development.database.app.erd'), icon: <GitBranch size={13} />, disabled: !schema || schema.tables.length === 0, onSelect: openErdTab },
          { id: 'transfer', label: t('development.database.transfer.title'), icon: <ArrowRightLeft size={13} />, disabled: !schema || schema.tables.length === 0 || !driver || connections.length === 0, onSelect: () => { setMenuOpen(false); setTransferOpen(true) } },
          { id: 'compare', label: t('development.database.compare.title'), icon: <GitCompare size={13} />, disabled: !schema || schema.tables.length === 0 || !driver, onSelect: () => { setMenuOpen(false); setCompareOpen(true) } },
        ]}
      />

      <div className="min-h-0 flex-1">
        {!selection ? (
          <Empty
            art="select"
            title={t('development.database.app.connect')}
            description={t('development.database.app.connect_description')}
            action={
              <Button size="sm" onClick={() => { setEditingConnection(null); setDialogOpen(true) }}>
                <Plus size={14} />
                {t('development.database.app.new_connection')}
              </Button>
            }
          />
        ) : !driver || !activeTab ? (
          <div className="flex h-full items-center justify-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            <Loader2 size={14} className="mr-2 animate-spin" />
            {t('development.database.app.connecting')}
          </div>
        ) : (
          tabs.map((tab) => {
            const active = tab.id === activeTabId
            const mounted = active || visitedTabIds.has(tab.id)
            return (
              <div
                key={tab.id}
                id={`${studioId}-panel-${tab.id}`}
                role="tabpanel"
                aria-labelledby={`${studioId}-tab-${tab.id}`}
                className={active ? 'h-full min-h-0' : 'hidden'}
              >
                {mounted && renderTabContent(tab, active)}
              </div>
            )
          })
        )}
      </div>
    </div>);
}
