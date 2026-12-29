
import { Code2, Database, Loader2, Menu as MenuIcon, Plus } from 'lucide-react'
import type { DatabaseConnectionView, SchemaModel } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import { IS_DEMO_MODE } from '../../../lib/runtime'
import { AssistantDock } from "@/features/chat/AssistantDock"
import type { DatabaseAssistantContext } from '@shared/development/database/assistant-context'
import { copyText } from '../../../lib/clipboard'
import { Button, IconButton } from '../../../components/primitives'
import { Drawer, Modal, Tooltip } from '../../../components/overlay'
import { Resizer } from "@/features/shell/Resizer"
import { ConnectionDialog } from './ConnectionDialog'
import { type StudioDriver } from './drivers'
import { STUDIO_SIDEBAR_WIDTH } from './layout'
import { StudioCommandPalette } from './StudioCommandPalette'
import { ShortcutHelpDialog } from './ShortcutHelpDialog'
import { DatabaseSearchPanel } from './DatabaseSearchPanel'
import { DatabaseDumpDialog } from './DatabaseDumpDialog'
import { DataTransferDialog } from './DataTransferDialog'
import { CompareDialog } from './CompareDialog'
import type { StudioSelection } from './types'
import { EMPTY_SCHEMA } from './studio-app-support'

import { useState, type Dispatch, type SetStateAction, type JSX, type RefObject } from 'react'
import type { LocalSqliteOpenFile, LocalSqliteRecent } from './drivers'
export interface StudioAppViewProps {
  isSmall: boolean;
  setMobileSidebarOpen: Dispatch<SetStateAction<boolean>>;
  selection: StudioSelection | null;
  activeSaved: DatabaseConnectionView | null;
  setEditingConnection: Dispatch<SetStateAction<DatabaseConnectionView | null>>;
  setDialogOpen: Dispatch<SetStateAction<boolean>>;
  main: JSX.Element;
  assistantDockOpen: boolean;
  databaseContext: DatabaseAssistantContext | null;
  mobileSidebarOpen: boolean;
  sidebarWidth: number;
  sidebar: JSX.Element;
  sidebarCollapsed: boolean;
  autoWidth: RefObject<boolean>;
  setSidebarWidth: Dispatch<SetStateAction<number>>;
  driver: StudioDriver | null;
  dumpOpen: boolean;
  schema: SchemaModel | null;
  localFile: LocalSqliteOpenFile | null;
  setDumpOpen: Dispatch<SetStateAction<boolean>>;
  notifyError: (message: string) => void;
  compareOpen: boolean;
  connections: DatabaseConnectionView[];
  setCompareOpen: Dispatch<SetStateAction<boolean>>;
  transferOpen: boolean;
  setTransferOpen: Dispatch<SetStateAction<boolean>>;
  searchOpen: boolean;
  setSearchOpen: Dispatch<SetStateAction<boolean>>;
  openDataTab: (table: string) => void;
  paletteOpen: boolean;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  confirmDiscardLocal: () => Promise<boolean>;
  setSelection: Dispatch<SetStateAction<StudioSelection | null>>;
  openSchemaTab: (table: string) => void;
  setSqlViewOpen: Dispatch<SetStateAction<{ kind: "view" | "trigger"; name: string; sql: string; } | null>>;
  setSqlDraft: Dispatch<SetStateAction<string>>;
  openQueryTab: (initialSql?: string) => void;
  handleExportSchema: () => void;
  reloadSchema: (target: StudioDriver) => Promise<void>;
  setShortcutsOpen: Dispatch<SetStateAction<boolean>>;
  shortcutsOpen: boolean;
  dialogOpen: boolean;
  editingConnection: DatabaseConnectionView | null;
  handleSaved: (connection: DatabaseConnectionView) => void;
  handleLocalFile: (file: File, handle?: FileSystemFileHandle) => void;
  recentLocalFiles: LocalSqliteRecent[];
  handleRecentLocal: (id: string) => void;
  sqlViewOpen: { kind: "view" | "trigger"; name: string; sql: string; } | null;
  sqlDraft: string;
  notify: (title: string, description?: string, tone?: "default" | "success" | "warning" | "danger") => void;
  definitionSaving: boolean;
  saveDefinition: () => Promise<void>;
  unlockAsk: { resolve: (ok: boolean) => void; } | null;
  finishUnlock: (minutes: number | null) => void;
}

export function StudioAppView({
  isSmall,
  setMobileSidebarOpen,
  selection,
  activeSaved,
  setEditingConnection,
  setDialogOpen,
  main,
  assistantDockOpen,
  databaseContext,
  mobileSidebarOpen,
  sidebarWidth,
  sidebar,
  sidebarCollapsed,
  autoWidth,
  setSidebarWidth,
  driver,
  dumpOpen,
  schema,
  localFile,
  setDumpOpen,
  notifyError,
  compareOpen,
  connections,
  setCompareOpen,
  transferOpen,
  setTransferOpen,
  searchOpen,
  setSearchOpen,
  openDataTab,
  paletteOpen,
  setPaletteOpen,
  confirmDiscardLocal,
  setSelection,
  openSchemaTab,
  setSqlViewOpen,
  setSqlDraft,
  openQueryTab,
  handleExportSchema,
  reloadSchema,
  setShortcutsOpen,
  shortcutsOpen,
  dialogOpen,
  editingConnection,
  handleSaved,
  handleLocalFile,
  recentLocalFiles,
  handleRecentLocal,
  sqlViewOpen,
  sqlDraft,
  notify,
  definitionSaving,
  saveDefinition,
  unlockAsk,
  finishUnlock,
}: StudioAppViewProps) {
  const [resizingSidebar, setResizingSidebar] = useState(false)
  return (<div
      data-testid="studio-app-root"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]"
    >
      {isSmall ? (
        <>
          <header className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2">
            <Tooltip label={t('development.database.app.sidebar')}>
              <IconButton label={t('development.database.app.sidebar')} size="sm" onClick={() => setMobileSidebarOpen(true)}>
                <MenuIcon size={16} />
              </IconButton>
            </Tooltip>
            <Database size={16} className="shrink-0 text-[var(--accent)]" />
            <span className="min-w-0 flex-1 truncate text-[length:var(--text-14)] font-medium text-[var(--text-primary)]">
              {selection ? (selection.kind === 'local' ? selection.name : activeSaved?.name) : t('development.database.app.title')}
            </span>
            <Tooltip label={t('development.database.app.new_connection')}>
              <IconButton label={t('development.database.app.new_connection')} size="sm" onClick={() => { setEditingConnection(null); setDialogOpen(true) }}>
                <Plus size={16} />
              </IconButton>
            </Tooltip>
          </header>
          <section aria-label={t('development.database.app.title')} className="min-h-0 flex-1">{main}</section>
          {assistantDockOpen && !IS_DEMO_MODE && (
            <AssistantDock surface="database" database={databaseContext} />
          )}
          <Drawer
            open={mobileSidebarOpen}
            onClose={() => setMobileSidebarOpen(false)}
            side="left"
            width={Math.min(380, Math.max(280, sidebarWidth))}
            title={t('development.database.app.title')}
          >
            {sidebar}
          </Drawer>
        </>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div
            className={`shrink-0 overflow-hidden motion-reduce:transition-none ${resizingSidebar ? 'transition-none' : 'transition-[width] duration-[var(--dur-slow)] ease-[var(--ease-out)]'}`}
            style={{ width: sidebarCollapsed ? STUDIO_SIDEBAR_WIDTH.collapsed : sidebarWidth }}
          >
            {sidebar}
          </div>
          {!sidebarCollapsed && (
            <Resizer
              label={t('development.database.app.resize_sidebar')}
              value={sidebarWidth}
              min={STUDIO_SIDEBAR_WIDTH.min}
              max={STUDIO_SIDEBAR_WIDTH.max}
              onResizeStart={() => setResizingSidebar(true)}
              onResizeEnd={() => setResizingSidebar(false)}
              onChange={(width) => { autoWidth.current = false; setSidebarWidth(width) }}
              onReset={() => { autoWidth.current = false; setSidebarWidth(STUDIO_SIDEBAR_WIDTH.default) }}
            />
          )}
          <section aria-label={t('development.database.app.title')} className="min-h-0 min-w-0 flex-1">{main}</section>
          {assistantDockOpen && !IS_DEMO_MODE && (
            <AssistantDock surface="database" database={databaseContext} />
          )}
        </div>
      )}

      {driver && (
        <DatabaseDumpDialog
          open={dumpOpen}
          driver={driver}
          schema={schema ?? EMPTY_SCHEMA}
          connectionName={activeSaved?.name ?? localFile?.name ?? 'database'}
          onClose={() => setDumpOpen(false)}
          onError={notifyError}
        />
      )}

      {driver && (
        <CompareDialog
          open={compareOpen}
          sourceDriver={driver}
          sourceLabel={activeSaved?.name ?? localFile?.name ?? ''}
          {...(selection?.kind === 'saved' ? { sourceConnectionId: selection.id } : {})}
          sourceSchema={schema ?? EMPTY_SCHEMA}
          connections={connections}
          onClose={() => setCompareOpen(false)}
          onError={notifyError}
        />
      )}

      {driver && (
        <DataTransferDialog
          open={transferOpen}
          sourceDriver={driver}
          sourceLabel={activeSaved?.name ?? localFile?.name ?? ''}
          {...(selection?.kind === 'saved' ? { sourceConnectionId: selection.id } : {})}
          schema={schema ?? EMPTY_SCHEMA}
          connections={connections}
          onClose={() => setTransferOpen(false)}
          onError={notifyError}
        />
      )}

      {driver && (
        <DatabaseSearchPanel
          open={searchOpen}
          tables={schema?.tables ?? []}
          driver={driver}
          onClose={() => setSearchOpen(false)}
          onOpenTable={openDataTab}
          onError={notifyError}
        />
      )}

      <StudioCommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        connections={connections}
        hasLocal={Boolean(localFile)}
        schema={schema}
        onSelectSaved={(id) => {
          void (async () => {
            if (!(await confirmDiscardLocal())) return
            setSelection((current) => current?.kind === 'saved' && current.id === id ? current : { kind: 'saved', id })
          })()
        }}
        onSelectLocal={() => {
          void (async () => {
            if (!localFile || !(await confirmDiscardLocal())) return
            setSelection((current) => current?.kind === 'local'
              ? current
              : { kind: 'local', name: localFile.name, file: localFile.file })
          })()
        }}
        onOpenData={openDataTab}
        onOpenSchema={openSchemaTab}
        onViewSql={(definition) => { setSqlViewOpen(definition); setSqlDraft(definition.sql) }}
        onNewQuery={() => openQueryTab()}
        onExportSchema={handleExportSchema}
        onRefreshSchema={() => { if (driver) void reloadSchema(driver) }}
        onShowShortcuts={() => setShortcutsOpen(true)}
      />

      <ShortcutHelpDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <ConnectionDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        editing={editingConnection}
        onSaved={handleSaved}
        onLocalFile={handleLocalFile}
        onError={notifyError}
        recentLocalFiles={recentLocalFiles}
        onOpenRecentLocal={handleRecentLocal}
      />

      <Modal
        open={sqlViewOpen !== null}
        onClose={() => setSqlViewOpen(null)}
        title={t('development.database.app.sql_definition')}
        description={sqlViewOpen ? t('development.database.app.definition_hint', { name: sqlViewOpen.name }) : undefined}
        width={720}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setSqlViewOpen(null)}>{t('development.database.common.cancel')}</Button>
            <Button variant="secondary" size="sm" onClick={() => { if (sqlDraft) void copyText(sqlDraft).then((ok) => notify(ok ? t('development.database.common.copied') : t('development.database.common.copy_failed'), undefined, ok ? 'success' : 'danger')) }}>
              <Code2 size={14} />
              {t('development.database.common.copy')}
            </Button>
            <Button size="sm" disabled={definitionSaving} onClick={() => void saveDefinition()}>
              {definitionSaving && <Loader2 size={13} className="animate-spin" />}
              {t('development.database.app.definition_save')}
            </Button>
          </>
        }
      >
        <textarea
          value={sqlDraft}
          onChange={(event) => setSqlDraft(event.target.value)}
          spellCheck={false}
          aria-label={t('development.database.app.sql_definition')}
          className="h-[50vh] w-full resize-none rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-inset)] p-3 font-mono text-[length:var(--text-11)] leading-relaxed text-[var(--text-primary)] outline-none"
        />
      </Modal>

      <Modal
        open={unlockAsk !== null}
        onClose={() => finishUnlock(null)}
        title={t('development.database.guard.unlock_title')}
        description={t('development.database.guard.unlock_description')}
        width={440}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => finishUnlock(null)}>{t('development.database.common.cancel')}</Button>
            <Button variant="secondary" size="sm" onClick={() => finishUnlock(1)}>{t('development.database.guard.unlock_minutes', { minutes: 1 })}</Button>
            <Button size="sm" onClick={() => finishUnlock(5)}>{t('development.database.guard.unlock_minutes', { minutes: 5 })}</Button>
          </>
        }
      >
        <div />
      </Modal>
    </div>);
}
