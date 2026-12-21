/** Presentation view for FilesPage. */
import { createPortal } from 'react-dom'
import { Fragment, Suspense, type ChangeEvent, type CSSProperties, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { ChevronRight, Search, X } from 'lucide-react'
import { formatBytes } from '@shared/byte-format'
import type { AssistantPageContext } from '@shared/assistant'
import { type CloudDriveEntry, type CloudDriveSortKey } from '@shared/clouddrive/model'
import { t } from '../../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { IS_DEMO_MODE } from '../../../lib/runtime'
import { AssistantDock } from '../../chat'
import { Button, IconButton, Spinner } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { Menu, Modal, type MenuItem } from '../../../components/overlay'
import { cloudDriveCssVars } from '../prefs'
import { useCloudDriveStore } from '../store'
import { FileList } from './FileList'
import { FileGrid } from './FileGrid'
import { FileGallery } from './FileGallery'
import { ContextMenu, type ContextMenuTarget } from './ContextMenu'
import { BatchRenameDialog, ConfirmDeleteDialog, CrossMountDialog, MoveDialog, NameDialog, RenameDialog } from './Dialogs'
import { Inspector } from './Inspector'
import { SelectionBar } from './SelectionBar'
import { RemoteUploadDialog } from './RemoteUploadDialog'
import { ShareDialog } from './ShareDialog'
import { VersionsDialog } from './VersionsDialog'
import { type FileListChange, type ShareOptions } from './useFileActions'
import { totalEntryBytes } from './format'
import './files.css'
import { DRAG_MIME, EmptyState, ErrorState, LoadingSkeleton, MarkdownBody } from './files-page-support'
import type { DialogState, ViewMode } from './files-page-support'

import type { RefObject, Dispatch, SetStateAction, PointerEvent } from 'react'
import type { CloudDrivePrefs, CloudDriveListing, CloudDriveMountSummary } from '@shared/clouddrive/model'
import type { FileActions } from './useFileActions'
import type { EntryIndicators, SelectMode } from './types'
import { FilesPageHeader } from './FilesPageHeader'
export interface FilesPageViewProps {
  rootRef: RefObject<HTMLDivElement | null>;
  prefs: CloudDrivePrefs;
  handleRootKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  swallowTapClick: RefObject<boolean>;
  swallowTapClickTimer: RefObject<number | null>;
  backButtonRef: RefObject<HTMLButtonElement | null>;
  toolbarIconClass: "size-9 shrink-0 md:size-9";
  onNavigate: (path: string) => void;
  path: string;
  searchInputRef: RefObject<HTMLInputElement | null>;
  search: string;
  setSearch: Dispatch<SetStateAction<string>>;
  query: string;
  searchSummaryId: string;
  clearSearch: () => void;
  external: boolean;
  searchScope: "drive" | "folder" | "all";
  setSearchScope: Dispatch<SetStateAction<"drive" | "folder" | "all">>;
  viewMode: ViewMode;
  setPrefs: (patch: Partial<CloudDrivePrefs>) => void;
  sortButtonRef: RefObject<HTMLButtonElement | null>;
  toolbarControlClass: "h-9 shrink-0 md:h-9";
  sortOpen: boolean;
  setSortOpen: Dispatch<SetStateAction<boolean>>;
  columnsButtonRef: RefObject<HTMLButtonElement | null>;
  columnsOpen: boolean;
  setColumnsOpen: Dispatch<SetStateAction<boolean>>;
  writable: boolean;
  actions: FileActions;
  fileInputRef: RefObject<HTMLInputElement | null>;
  setDialog: Dispatch<SetStateAction<DialogState>>;
  conflictButtonRef: RefObject<HTMLButtonElement | null>;
  conflictOpen: boolean;
  setConflictOpen: Dispatch<SetStateAction<boolean>>;
  folderInputRef: RefObject<HTMLInputElement | null>;
  inspectorButtonRef: RefObject<HTMLButtonElement | null>;
  assistantDockOpen: boolean;
  toggleAssistantDock: () => void;
  toolbarOverflowRef: RefObject<HTMLButtonElement | null>;
  toolbarOverflowOpen: boolean;
  setToolbarOverflowOpen: Dispatch<SetStateAction<boolean>>;
  toolbarOverflowItems: MenuItem[];
  handleUploadPicked: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  handleFolderPicked: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  setQuery: Dispatch<SetStateAction<string>>;
  searchSummary: string;
  crumbDrop: string | null;
  setCrumbDrop: Dispatch<SetStateAction<string | null>>;
  dragOverTarget: (targetPath: string, event: ReactDragEvent<HTMLElement>) => boolean;
  dropOnTarget: (targetPath: string, event: ReactDragEvent<HTMLElement>) => void;
  mountName: string | undefined;
  pathSegments: string[];
  readOnly: boolean;
  conflictItems: MenuItem[];
  sortItems: MenuItem[];
  columnItems: MenuItem[];
  status: "loading" | "ready" | "error";
  Array: ArrayConstructor;
  listing: CloudDriveListing | null;
  error: string | null;
  load: (mode?: "reset" | "more") => Promise<void>;
  entries: CloudDriveEntry[];
  emptyStateRef: RefObject<HTMLDivElement | null>;
  selected: ReadonlySet<string>;
  focusedId: string | null;
  entryIndicators: EntryIndicators & { reload: () => void; refreshVersions: (ids: string[]) => void; };
  driveSearch: boolean;
  sortBy: (key: CloudDriveSortKey) => void;
  setFocusedId: Dispatch<SetStateAction<string | null>>;
  selectEntry: (entry: CloudDriveEntry, mode: SelectMode) => void;
  openEntry: (entry: CloudDriveEntry) => void;
  previewEntry: (entry: CloudDriveEntry) => void;
  selectAll: () => void;
  clearSelection: () => void;
  handleContextMenu: (entry: CloudDriveEntry, event: ReactMouseEvent<HTMLElement>) => void;
  handleKeyCommand: (event: ReactKeyboardEvent<HTMLElement>, entry: CloudDriveEntry) => boolean;
  startDrag: (entry: CloudDriveEntry, event: ReactDragEvent<HTMLElement>) => void;
  onPointerDownEntry: (entry: CloudDriveEntry, event: PointerEvent<HTMLElement>) => void;
  nextCursor: string | null;
  more: "idle" | "loading" | "error";
  selectedEntries: CloudDriveEntry[];
  folderSummary: boolean;
  requestShare: (targets: CloudDriveEntry[]) => void;
  pageContext: AssistantPageContext;
  writableSelection: boolean;
  rememberClipboard: (mode: "copy" | "cut", ids: string[]) => void;
  Boolean: BooleanConstructor;
  requestDelete: (targets: CloudDriveEntry[]) => void;
  focusFirstEntry: () => void;
  contextTarget: ContextMenuTarget | null;
  menuTargets: CloudDriveEntry[];
  canPaste: boolean;
  setMenuTarget: Dispatch<SetStateAction<ContextMenuTarget | null>>;
  pasteClipboard: () => Promise<void>;
  dialog: DialogState;
  Promise: PromiseConstructor;
  primaryMounts: CloudDriveMountSummary[];
  mountId: string;
  refreshVersions: (ids: string[]) => void;
  applyLocalChange: (change: FileListChange) => void;
  shareTargets: (options: ShareOptions) => Promise<boolean>;
  lockPath: string | null;
  setLockPath: Dispatch<SetStateAction<string | null>>;
  setLockPassword: Dispatch<SetStateAction<string>>;
  lockBusy: boolean;
  unlockFolder: () => Promise<void>;
  lockPassword: string;
  touchGhost: { x: number; y: number; label: string; } | null;
  announcement: string;
}

export function FilesPageView({
  rootRef,
  prefs,
  handleRootKeyDown,
  swallowTapClick,
  swallowTapClickTimer,
  backButtonRef,
  toolbarIconClass,
  onNavigate,
  path,
  searchInputRef,
  search,
  setSearch,
  query,
  searchSummaryId,
  clearSearch,
  external,
  searchScope,
  setSearchScope,
  viewMode,
  setPrefs,
  sortButtonRef,
  toolbarControlClass,
  sortOpen,
  setSortOpen,
  columnsButtonRef,
  columnsOpen,
  setColumnsOpen,
  writable,
  actions,
  fileInputRef,
  setDialog,
  conflictButtonRef,
  conflictOpen,
  setConflictOpen,
  folderInputRef,
  inspectorButtonRef,
  assistantDockOpen,
  toggleAssistantDock,
  toolbarOverflowRef,
  toolbarOverflowOpen,
  setToolbarOverflowOpen,
  toolbarOverflowItems,
  handleUploadPicked,
  handleFolderPicked,
  setQuery,
  searchSummary,
  crumbDrop,
  setCrumbDrop,
  dragOverTarget,
  dropOnTarget,
  mountName,
  pathSegments,
  readOnly,
  conflictItems,
  sortItems,
  columnItems,
  status,
  Array,
  listing,
  error,
  load,
  entries,
  emptyStateRef,
  selected,
  focusedId,
  entryIndicators,
  driveSearch,
  sortBy,
  setFocusedId,
  selectEntry,
  openEntry,
  previewEntry,
  selectAll,
  clearSelection,
  handleContextMenu,
  handleKeyCommand,
  startDrag,
  onPointerDownEntry,
  nextCursor,
  more,
  selectedEntries,
  folderSummary,
  requestShare,
  pageContext,
  writableSelection,
  rememberClipboard,
  Boolean,
  requestDelete,
  focusFirstEntry,
  contextTarget,
  menuTargets,
  canPaste,
  setMenuTarget,
  pasteClipboard,
  dialog,
  Promise,
  primaryMounts,
  mountId,
  refreshVersions,
  applyLocalChange,
  shareTargets,
  lockPath,
  setLockPath,
  setLockPassword,
  lockBusy,
  unlockFolder,
  lockPassword,
  touchGhost,
  announcement,
}: FilesPageViewProps) {
  return (<div
      ref={rootRef}
      data-clouddrive-files=""
      className="flex h-full min-h-0 min-w-0 flex-col bg-[var(--bg-base)]"
      style={cloudDriveCssVars(prefs) as CSSProperties}
      onKeyDown={handleRootKeyDown}
      onClickCapture={(event) => {
        if (!swallowTapClick.current) return
        swallowTapClick.current = false
        if (swallowTapClickTimer.current !== null) {
          window.clearTimeout(swallowTapClickTimer.current)
          swallowTapClickTimer.current = null
        }
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <FilesPageHeader backButtonRef={backButtonRef} toolbarIconClass={toolbarIconClass} onNavigate={onNavigate} path={path} searchInputRef={searchInputRef} search={search} setSearch={setSearch} query={query} searchSummaryId={searchSummaryId} clearSearch={clearSearch} external={external} searchScope={searchScope} setSearchScope={setSearchScope} viewMode={viewMode} setPrefs={setPrefs} sortButtonRef={sortButtonRef} toolbarControlClass={toolbarControlClass} sortOpen={sortOpen} setSortOpen={setSortOpen} columnsButtonRef={columnsButtonRef} columnsOpen={columnsOpen} setColumnsOpen={setColumnsOpen} writable={writable} actions={actions} fileInputRef={fileInputRef} setDialog={setDialog} conflictButtonRef={conflictButtonRef} conflictOpen={conflictOpen} setConflictOpen={setConflictOpen} folderInputRef={folderInputRef} inspectorButtonRef={inspectorButtonRef} prefs={prefs} assistantDockOpen={assistantDockOpen} toggleAssistantDock={toggleAssistantDock} toolbarOverflowRef={toolbarOverflowRef} toolbarOverflowOpen={toolbarOverflowOpen} setToolbarOverflowOpen={setToolbarOverflowOpen} toolbarOverflowItems={toolbarOverflowItems} handleUploadPicked={handleUploadPicked} handleFolderPicked={handleFolderPicked} />

      {query.length > 0 && (
        <div className="cd-search-strip">
          <span className="cd-search-chip">
            <span className="cd-search-chip-icon"><Search size={12} aria-hidden="true" /></span>
            <span>{query}</span>
            <IconButton label={t('clouddrive.search.clear')} size="xs" onClick={() => { setSearch(''); setQuery('') }}>
              <X size={12} />
            </IconButton>
          </span>
          <span id={searchSummaryId} role="status" aria-live="polite">{searchSummary}</span>
        </div>
      )}

      <nav
        aria-label={t('clouddrive.path.label')}
        className="flex h-7 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-[var(--border-subtle)] px-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]"
      >
        <button
          type="button"
          aria-current={path === '/' ? 'page' : undefined}
          onClick={() => onNavigate('/')}
          data-cd-crumb='/'
          className={`shrink-0 rounded-[var(--r-sm)] px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]${crumbDrop === '/' ? ' cd-drop-target' : ''}`}
          onDragOver={(event) => setCrumbDrop(dragOverTarget('/', event) ? '/' : null)}
          onDragLeave={() => setCrumbDrop((current) => (current === '/' ? null : current))}
          onDrop={(event) => {
            setCrumbDrop(null)
            dropOnTarget('/', event)
          }}
        >
          {mountName ?? t('clouddrive.sidebar.primary')}
        </button>
        {pathSegments.map((segment, index) => {
          const target = `/${pathSegments.slice(0, index + 1).join('/')}`
          const last = index === pathSegments.length - 1
          return (
            <Fragment key={target}>
              <ChevronRight size={12} className="shrink-0 opacity-60" aria-hidden />
              <button
                type="button"
                aria-current={last ? 'page' : undefined}
                onClick={() => onNavigate(target)}
                data-cd-crumb={target}
                className={`max-w-[220px] shrink-0 truncate rounded-[var(--r-sm)] px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)] aria-[current=page]:font-medium aria-[current=page]:text-[var(--text-primary)]${crumbDrop === target ? ' cd-drop-target' : ''}`}
                onDragOver={(event) => setCrumbDrop(dragOverTarget(target, event) ? target : null)}
                onDragLeave={() => setCrumbDrop((current) => (current === target ? null : current))}
                onDrop={(event) => {
                  setCrumbDrop(null)
                  dropOnTarget(target, event)
                }}
              >
                {segment}
              </button>
            </Fragment>
          )
        })}
      </nav>

      {readOnly && (
        <div role="note" className="mx-2 mt-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('clouddrive.readonly.banner')}
        </div>
      )}

      <Menu
        anchor={conflictButtonRef}
        open={conflictOpen}
        onClose={() => setConflictOpen(false)}
        items={conflictItems}
        align="end"
        width={248}
      />

      <Menu
        anchor={sortButtonRef}
        open={sortOpen}
        onClose={() => setSortOpen(false)}
        items={sortItems}
        align="end"
        width={224}
      />

      <Menu
        anchor={columnsButtonRef}
        open={columnsOpen}
        onClose={() => setColumnsOpen(false)}
        items={columnItems}
        align="end"
        width={224}
        label={t('clouddrive.toolbar.columns')}
      />

      <div className="flex min-h-0 min-w-0 flex-1">
        <div
          role="region"
          tabIndex={-1}
          aria-label={t('clouddrive.nav.files')}
          aria-busy={status === 'loading'}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-auto"
          onDragOver={(event) => {
            if (!writable || event.dataTransfer.types.includes(DRAG_MIME)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          }}
          onDrop={(event) => {
            if (!writable || event.dataTransfer.types.includes(DRAG_MIME)) return
            event.preventDefault()
            const files = Array.from(event.dataTransfer.files)
            if (files.length > 0) void actions.upload(files, path)
          }}
        >
          {listing?.note && (
            <div className="cd-meta-note mx-2 mt-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-secondary)]">
              <Suspense fallback={null}><MarkdownBody source={listing.note} /></Suspense>
            </div>
          )}
          {status === 'loading' && !listing && <LoadingSkeleton />}
          {status === 'error' && !listing && (
            <ErrorState message={error} onRetry={() => void load()} />
          )}
          {listing && entries.length === 0 && (
            <EmptyState
              emptyRef={emptyStateRef}
              searching={query.length > 0}
              writable={writable}
              onClearSearch={() => { setSearch(''); setQuery('') }}
              onUpload={() => fileInputRef.current?.click()}
            />
          )}
          {listing && entries.length > 0 && (
            <>
              {viewMode === 'list' && (
                <FileList
                  entries={entries}
                  selected={selected}
                  focusedId={focusedId}
                  showCheckboxes={prefs.showCheckboxes}
                  indicators={entryIndicators}
                  readOnly={readOnly}
                  sortKey={driveSearch ? null : prefs.sortKey}
                  sortDir={prefs.sortDir}
                  onSort={driveSearch ? undefined : sortBy}
                  showPath={driveSearch}
                  columns={prefs.listColumns}
                  onFocusEntry={setFocusedId}
                  onSelect={selectEntry}
                  onOpen={openEntry}
                  onPreview={previewEntry}
                  onSelectAll={selectAll}
                  onClearSelection={clearSelection}
                  onContextMenu={handleContextMenu}
                  onKeyCommand={handleKeyCommand}
                  onDragStartEntry={startDrag}
                  onPointerDownEntry={onPointerDownEntry}
                  onDragOverTarget={(entry, event) => dragOverTarget(entry.path, event)}
                  onDropTarget={(entry, event) => dropOnTarget(entry.path, event)}
                />
              )}
              {viewMode === 'icon' && (
                <FileGrid
                  entries={entries}
                  selected={selected}
                  focusedId={focusedId}
                  showCheckboxes={prefs.showCheckboxes}
                  showBadges={prefs.listColumns.includes('status')}
                  indicators={entryIndicators}
                  readOnly={readOnly}
                  onFocusEntry={setFocusedId}
                  onSelect={selectEntry}
                  onOpen={openEntry}
                  onPreview={previewEntry}
                  onSelectAll={selectAll}
                  onClearSelection={clearSelection}
                  onContextMenu={handleContextMenu}
                  onKeyCommand={handleKeyCommand}
                  onDragStartEntry={startDrag}
                  onPointerDownEntry={onPointerDownEntry}
                  onDragOverTarget={(entry, event) => dragOverTarget(entry.path, event)}
                  onDropTarget={(entry, event) => dropOnTarget(entry.path, event)}
                />
              )}
              {viewMode === 'gallery' && (
                <FileGallery
                  entries={entries}
                  selected={selected}
                  focusedId={focusedId}
                  showCheckboxes={prefs.showCheckboxes}
                  showBadges={prefs.listColumns.includes('status')}
                  indicators={entryIndicators}
                  readOnly={readOnly}
                  onFocusEntry={setFocusedId}
                  onSelect={selectEntry}
                  onOpen={openEntry}
                  onPreview={previewEntry}
                  onSelectAll={selectAll}
                  onClearSelection={clearSelection}
                  onContextMenu={handleContextMenu}
                  onKeyCommand={handleKeyCommand}
                />
              )}
              {nextCursor && (
                <div className="flex justify-center py-2">
                  <Button size="sm" variant="secondary" loading={more === 'loading'} onClick={() => void load('more')}>
                    {t(more === 'error' ? 'clouddrive.search.load_more_failed' : 'clouddrive.search.load_more')}
                  </Button>
                </div>
              )}
              {status === 'loading' && (
                <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center py-1">
                  <Spinner size={12} />
                </div>
              )}
            </>
          )}
          {listing?.footer && (
            <div className="cd-meta-note mx-2 my-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-secondary)]">
              <Suspense fallback={null}><MarkdownBody source={listing.footer} /></Suspense>
            </div>
          )}
        </div>
        <Inspector
          open={prefs.inspectorVisible}
          entries={selectedEntries}
          readOnly={readOnly}
          folderSummary={folderSummary}
          busy={actions.busy}
          onClose={() => setPrefs({ inspectorVisible: false })}
          onOpen={openEntry}
          onShare={requestShare}
          onColor={(entry, color) => void actions.setColor(entry, color)}
          onAddTag={(entry, tag, color) => void actions.addTag(entry, tag, color)}
          onRemoveTag={(entry, tag) => void actions.removeTag(entry, tag)}
          onSaveMeta={(entry, note, patterns) => void actions.setFolderMeta(entry, note, patterns)}
        />
        {assistantDockOpen && !IS_DEMO_MODE && (
          <AssistantDock surface="clouddrive" pageContext={pageContext} />
        )}
      </div>

      <SelectionBar
        count={selected.size}
        totalBytes={totalEntryBytes(selectedEntries)}
        busy={actions.busy}
        writable={writableSelection}
        external={external}
        canDownload={!external || !selectedEntries.some((entry) => entry.kind === 'folder')}
        onDownload={() => actions.download(selectedEntries)}
        onShare={() => requestShare(selectedEntries)}
        onCopy={() => rememberClipboard('copy', selectedEntries.map((entry) => entry.id))}
        onCopyTo={() => setDialog({ kind: 'transfer', mode: 'copy', ids: selectedEntries.map((entry) => entry.id), initialPath: path, entries: selectedEntries })}
        onCut={() => rememberClipboard('cut', selectedEntries.map((entry) => entry.id))}
        onMove={() => setDialog(external
          ? { kind: 'move', ids: selectedEntries.map((entry) => entry.id), initialPath: path, entries: selectedEntries }
          : { kind: 'transfer', mode: 'move', ids: selectedEntries.map((entry) => entry.id), initialPath: path, entries: selectedEntries })}
        onRenameBatch={() => setDialog({ kind: 'renameBatch' })}
        onStar={() => void actions.setStarred(selectedEntries, !selectedEntries.every((entry) => Boolean(entry.starredAt)))}
        onDelete={() => requestDelete(selectedEntries)}
        onClear={() => {
          clearSelection()
          focusFirstEntry()
        }}
      />

      <div className="flex h-6 shrink-0 items-center gap-3 border-t border-[var(--border-subtle)] px-3 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
        <span>{t('clouddrive.status.items', { count: entries.length })}</span>
        {listing?.total !== null && listing?.total !== undefined && listing.total > entries.length && (
          <span>{t('clouddrive.status.total', { count: listing.total })}</span>
        )}
        {listing?.foldersTruncated && <span>{t('clouddrive.status.folders_truncated')}</span>}
        {selected.size > 0 && (
          <span className="tabular">{t('clouddrive.selection.count', { count: selected.size })} · {formatBytes(totalEntryBytes(selectedEntries))}</span>
        )}
        {status === 'loading' && <span className="ml-auto">{t('clouddrive.loading')}</span>}
      </div>

      <ContextMenu
        target={contextTarget}
        targets={menuTargets}
        readOnly={readOnly}
        external={external}
        showCheckboxes={prefs.showCheckboxes}
        canPaste={canPaste}
        busy={actions.busy}
        onClose={() => setMenuTarget(null)}
        onOpen={openEntry}
        onPreview={previewEntry}
        onDownload={actions.download}
        onOffline={(entry) => void actions.offline(entry)}
        onStar={(targets, starred) => void actions.setStarred(targets, starred)}
        onShare={requestShare}
        onVersions={(entry) => setDialog({ kind: 'versions', entry })}
        onCopy={(targets) => rememberClipboard('copy', targets.map((entry) => entry.id))}
        onCut={(targets) => rememberClipboard('cut', targets.map((entry) => entry.id))}
        onPaste={() => void pasteClipboard()}
        onRename={(entry) => setDialog({ kind: 'rename', entry })}
        onMove={(targets) => setDialog(external
          ? { kind: 'move', ids: targets.map((entry) => entry.id), initialPath: path, entries: targets }
          : { kind: 'transfer', mode: 'move', ids: targets.map((entry) => entry.id), initialPath: path, entries: targets })}
        onDelete={requestDelete}
        onColor={(entry, color) => void actions.setColor(entry, color)}
        onAddTag={(entry, tag, color) => void actions.addTag(entry, tag, color)}
        onRemoveTag={(entry, tag) => void actions.removeTag(entry, tag)}
        onToggleCheckboxes={() => setPrefs({ showCheckboxes: !prefs.showCheckboxes })}
      />

      <NameDialog
        open={dialog?.kind === 'mkdir'}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(name) => actions.mkdir(path, name)}
      />
      <NameDialog
        title={t('clouddrive.dialog.new_file')}
        open={dialog?.kind === 'createFile'}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(name) => actions.createFile(path, name)}
      />
      <RenameDialog
        open={dialog?.kind === 'rename'}
        entry={dialog?.kind === 'rename' ? dialog.entry : null}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(name) => (dialog?.kind === 'rename' ? actions.rename(dialog.entry, name) : Promise.resolve(false))}
      />
      <BatchRenameDialog
        open={dialog?.kind === 'renameBatch'}
        entries={selectedEntries}
        staying={entries.filter((one) => !selected.has(one.id))}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(items) => actions.renameBatch(items)}
      />
      <CrossMountDialog
        open={dialog?.kind === 'transfer'}
        mode={dialog?.kind === 'transfer' ? dialog.mode : 'move'}
        count={dialog?.kind === 'transfer' ? dialog.ids.length : 0}
        mounts={primaryMounts.map((mount) => ({ id: mount.id, name: mount.name }))}
        initialMountId={mountId}
        initialPath={dialog?.kind === 'transfer' ? dialog.initialPath : path}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(toMountId, destination) => {
          if (dialog?.kind !== 'transfer') return Promise.resolve(false)
          const run = dialog.mode === 'copy'
            ? actions.copy(dialog.ids, destination, toMountId, dialog.entries)
            : actions.move(dialog.ids, destination, dialog.entries, toMountId)
          return run.then((ok) => {
            if (ok && dialog.mode === 'move' && toMountId === mountId) focusFirstEntry()
            return ok
          })
        }}
      />
      <MoveDialog
        open={dialog?.kind === 'move'}
        count={dialog?.kind === 'move' ? dialog.ids.length : 0}
        initialPath={dialog?.kind === 'move' ? dialog.initialPath : path}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(destination) => {
          if (dialog?.kind !== 'move') return Promise.resolve(false)
          return actions.move(dialog.ids, destination, dialog.entries).then((ok) => {
            if (ok) focusFirstEntry()
            return ok
          })
        }}
      />
      <VersionsDialog
        open={dialog?.kind === 'versions'}
        entry={dialog?.kind === 'versions' ? dialog.entry : null}
        onClose={() => {
          if (dialog?.kind === 'versions') refreshVersions([dialog.entry.id])
          setDialog(null)
        }}
        onRestored={(entry) => applyLocalChange({ type: 'replace', entry })}
      />
      <RemoteUploadDialog
        open={dialog?.kind === 'remoteUpload'}
        path={path}
        conflict={prefs.uploadConflict}
        onClose={() => setDialog(null)}
        onStarted={() => useCloudDriveStore.getState().bumpRefresh()}
      />
      <ShareDialog
        open={dialog?.kind === 'share'}
        entries={dialog?.kind === 'share' ? dialog.entries : []}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={shareTargets}
      />
      <ConfirmDeleteDialog
        open={dialog?.kind === 'delete'}
        count={dialog?.kind === 'delete' ? dialog.ids.length : 0}
        external={external}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.kind !== 'delete') return Promise.resolve(false)
          return actions.trash(dialog.ids, dialog.entries).then((ok) => {
            if (ok) focusFirstEntry()
            return ok
          })
        }}
      />

      <Modal
        open={lockPath !== null}
        onClose={() => { setLockPath(null); setLockPassword('') }}
        title={t('clouddrive.meta.locked_title')}
        width={420}
        footer={<><Button variant="ghost" onClick={() => { setLockPath(null); setLockPassword('') }}>{t('clouddrive.dialog.cancel')}</Button><Button variant="primary" loading={lockBusy} onClick={() => void unlockFolder()}>{t('clouddrive.meta.unlock')}</Button></>}
      >
        <p className="mb-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('clouddrive.meta.locked_body')}</p>
        <Field label={t('clouddrive.meta.password')}>
          <Input type="password" value={lockPassword} autoFocus onChange={(event) => setLockPassword(event.target.value)} onKeyDown={(event) => { if (isEnterKey(event) && !isImeComposing(event)) void unlockFolder() }} />
        </Field>
      </Modal>

      {/* The chip rides the finger. It leaves the page's own stacking contexts by going to the body.
      */}
      {touchGhost && createPortal(
        <div
          className='cd-drag-ghost'
          style={{ left: touchGhost.x, top: touchGhost.y }}
        >
          {touchGhost.label}
        </div>,
        document.body,
      )}

      <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>
    </div>);
}
