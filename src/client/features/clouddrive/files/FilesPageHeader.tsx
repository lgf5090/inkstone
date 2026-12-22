
import { useState, type ChangeEvent } from 'react'
import { ArrowLeft, ArrowUpDown, Columns3, Database, FolderPlus, FolderSearch, FolderUp, FilePlus, GalleryHorizontal, Globe, LayoutGrid, Link2, List, MoreHorizontal, PanelRight, Replace, Search, Sparkles, Upload, X } from 'lucide-react'
import { parentPathOf } from '@shared/clouddrive/model'
import { t } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Input, Segmented } from '../../../components/form'
import { Menu, type MenuItem } from '../../../components/overlay'
import './files.css'
import type { DialogState, ViewMode } from './files-page-support'
import type { RefObject, Dispatch, SetStateAction } from 'react'
import type { CloudDrivePrefs } from '@shared/clouddrive/model'
import type { FileActions } from './useFileActions'

export interface FilesPageHeaderProps {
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
  prefs: CloudDrivePrefs;
  assistantDockOpen: boolean;
  toggleAssistantDock: () => void;
  toolbarOverflowRef: RefObject<HTMLButtonElement | null>;
  toolbarOverflowOpen: boolean;
  setToolbarOverflowOpen: Dispatch<SetStateAction<boolean>>;
  toolbarOverflowItems: MenuItem[];
  handleUploadPicked: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  handleFolderPicked: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
}

export function FilesPageHeader({ controller }: { controller: FilesPageHeaderProps }) {
  const {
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
    prefs,
    assistantDockOpen,
    toggleAssistantDock,
    toolbarOverflowRef,
    toolbarOverflowOpen,
    setToolbarOverflowOpen,
    toolbarOverflowItems,
    handleUploadPicked,
    handleFolderPicked,
  } = controller
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false)
  const searchExpanded = mobileSearchOpen || query.length > 0
  return (<header className="flex shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto border-b border-[var(--border-subtle)] px-2 py-1.5">
        <div
          role="group"
          aria-label={t('clouddrive.toolbar.group_navigation')}
          className="flex min-w-0 flex-1 items-center gap-1.5 sm:max-w-[440px]"
        >
          <IconButton
            ref={backButtonRef}
            label={t('clouddrive.toolbar.back')}
            className={toolbarIconClass}
            onClick={() => onNavigate(parentPathOf(path))}
            disabled={path === '/'}
          >
            <ArrowLeft size={15} />
          </IconButton>
          <div className={`min-w-0 flex-1 ${searchExpanded ? 'block' : 'hidden md:block'}`}>
            <Input
              ref={searchInputRef}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('clouddrive.toolbar.search')}
              aria-label={t(query.length > 0 ? 'clouddrive.search.filter' : 'clouddrive.toolbar.search')}
              aria-describedby={query.length > 0 ? searchSummaryId : undefined}
              leading={<Search size={13} />}
              trailing={search
                ? (
                  <IconButton label={t('clouddrive.search.clear')} size="xs" onClick={clearSearch} className="size-9 md:size-9">
                    <X size={12} />
                  </IconButton>
                )
                : undefined}
              className="h-9 md:h-9"
            />
          </div>
          {query.length > 0 && !external && (
            <Segmented<'folder' | 'drive' | 'all'>
              value={searchScope}
              size="sm"
              label={t('clouddrive.search.scope')}
              className="h-9 [&_button]:h-8 md:h-9 [&_button]:md:h-8"
              options={[
                { value: 'folder', label: <FolderSearch size={14} />, title: t('clouddrive.search.scope_folder') },
                { value: 'drive', label: <Globe size={14} />, title: t('clouddrive.search.scope_drive') },
                { value: 'all', label: <Database size={14} />, title: t('clouddrive.search.scope_all') },
              ]}
              onChange={(scope) => setSearchScope(scope)}
            />
          )}
          {!searchExpanded && (
            <IconButton
              label={t('clouddrive.toolbar.search')}
              className={`${toolbarIconClass} ml-auto md:hidden`}
              onClick={() => {
                setMobileSearchOpen(true)
                window.requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }))
              }}
            >
              <Search size={15} />
            </IconButton>
          )}
          {searchExpanded && (
            <IconButton
              label={t('clouddrive.search.clear')}
              className={`${toolbarIconClass} md:hidden`}
              onClick={() => {
                setMobileSearchOpen(false)
                if (query.length === 0) setSearch('')
              }}
            >
              <X size={15} />
            </IconButton>
          )}
        </div>
        <div
          role="group"
          aria-label={t('clouddrive.toolbar.group_display')}
          className="hidden shrink-0 items-center gap-1 border-l border-[var(--border-subtle)] pl-2 md:flex"
        >
          <Segmented<ViewMode>
            value={viewMode}
            size="sm"
            label={t('clouddrive.toolbar.view')}
            className="h-9 [&_button]:h-8 md:h-9 [&_button]:md:h-8"
            options={[
              { value: 'icon', label: <LayoutGrid size={14} />, title: t('clouddrive.toolbar.view_icon') },
              { value: 'list', label: <List size={14} />, title: t('clouddrive.toolbar.view_list') },
              { value: 'gallery', label: <GalleryHorizontal size={14} />, title: t('clouddrive.toolbar.view_gallery') },
            ]}
            onChange={(mode) => setPrefs({ viewMode: mode })}
          />
          <Button
            ref={sortButtonRef}
            size="sm"
            variant="secondary"
            className={`${toolbarControlClass} min-w-9`}
            icon={<ArrowUpDown size={13} />}
            aria-label={t('clouddrive.toolbar.sort')}
            aria-haspopup="menu"
            aria-expanded={sortOpen}
            onClick={() => setSortOpen((open) => !open)}
          >
            <span className="hidden sm:inline">{t('clouddrive.toolbar.sort')}</span>
          </Button>
          <Button
            ref={columnsButtonRef}
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<Columns3 size={13} />}
            aria-label={t('clouddrive.toolbar.columns')}
            aria-haspopup="menu"
            aria-expanded={columnsOpen}
            onClick={() => setColumnsOpen((open) => !open)}
          >
            <span className="hidden lg:inline">{t('clouddrive.toolbar.columns')}</span>
          </Button>
        </div>
        <div
          role="group"
          aria-label={t('clouddrive.toolbar.group_actions')}
          className="hidden shrink-0 items-center gap-1 border-l border-[var(--border-subtle)] pl-2 md:flex"
        >
          <Button
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<Upload size={13} />}
            aria-label={t('clouddrive.toolbar.upload')}
            disabled={!writable || actions.busy}
            onClick={() => fileInputRef.current?.click()}
          >
            <span className="hidden sm:inline">{t('clouddrive.toolbar.upload')}</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<Link2 size={13} />}
            aria-label={t('clouddrive.toolbar.upload_url')}
            disabled={!writable || actions.busy}
            onClick={() => setDialog({ kind: 'remoteUpload' })}
          >
            <span className="hidden sm:inline">{t('clouddrive.toolbar.upload_url')}</span>
          </Button>
          <Button
            ref={conflictButtonRef}
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<Replace size={13} />}
            aria-label={t('clouddrive.upload.conflict_policy')}
            aria-haspopup="menu"
            aria-expanded={conflictOpen}
            onClick={() => setConflictOpen((open) => !open)}
          >
            <span className="hidden lg:inline">{t('clouddrive.upload.conflict_policy')}</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<FolderPlus size={13} />}
            aria-label={t('clouddrive.toolbar.new_folder')}
            disabled={!writable || actions.busy}
            onClick={() => setDialog({ kind: 'mkdir' })}
          >
            <span className="hidden sm:inline">{t('clouddrive.toolbar.new_folder')}</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<FilePlus size={13} />}
            aria-label={t('clouddrive.toolbar.new_file')}
            disabled={!writable || actions.busy}
            onClick={() => setDialog({ kind: 'createFile' })}
          >
            <span className="hidden sm:inline">{t('clouddrive.toolbar.new_file')}</span>
          </Button>
          {!external && (
            <Button
              size="sm"
              variant="secondary"
              className={toolbarControlClass}
              icon={<FolderUp size={13} />}
              aria-label={t('clouddrive.toolbar.upload_folder')}
              disabled={!writable || actions.busy}
              onClick={() => folderInputRef.current?.click()}
            >
              <span className="hidden sm:inline">{t('clouddrive.toolbar.upload_folder')}</span>
            </Button>
          )}
        </div>
        <div
          role="group"
          aria-label={t('clouddrive.toolbar.group_utilities')}
          className="cd-toolbar-group cd-toolbar-group--bounded ml-auto shrink-0"
        >
          <IconButton
            ref={inspectorButtonRef}
            label={t('clouddrive.toolbar.inspector')}
            className={toolbarIconClass}
            active={prefs.inspectorVisible}
            onClick={() => setPrefs({ inspectorVisible: !prefs.inspectorVisible })}
          >
            <PanelRight size={15} />
          </IconButton>
          <IconButton
            label={t('clouddrive.toolbar.assistant')}
            className={toolbarIconClass}
            active={assistantDockOpen}
            onClick={() => toggleAssistantDock()}
          >
            <Sparkles size={15} />
          </IconButton>
        </div>
        <div className="shrink-0 md:hidden">
          <IconButton
            ref={toolbarOverflowRef}
            label={t('common.more_actions')}
            className={toolbarIconClass}
            aria-haspopup="menu"
            aria-expanded={toolbarOverflowOpen}
            onClick={() => setToolbarOverflowOpen(true)}
          >
            <MoreHorizontal size={15} />
          </IconButton>
          <Menu anchor={toolbarOverflowRef} open={toolbarOverflowOpen} onClose={() => setToolbarOverflowOpen(false)} items={toolbarOverflowItems} align="end" label={t('common.more_actions')} />
        </div>
        <input ref={fileInputRef} type="file" multiple hidden onChange={(event) => void handleUploadPicked(event)} />
        {!external && (
          <input
            ref={folderInputRef}
            type="file"
            hidden
            // The directory attribute is non-standard but universal; TS does not name it.
            {...{ webkitdirectory: '', directory: '' }}
            onChange={(event) => void handleFolderPicked(event)}
          />
        )}
      </header>);
}
