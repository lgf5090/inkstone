/**
 * The shelf header: the count, the primary add button, the import/export tools and, on a narrow
 * screen, the More menu that holds them. Below it sits the batch toolbar when books are being selected.
 */
import { CheckSquare, Download, FolderInput, Globe, MoreHorizontal, Plus, Sparkles, Trash2, Upload, X } from 'lucide-react'
import { Button, IconButton } from '../../components/primitives'
import { Checkbox } from '../../components/form'
import { t } from '../../lib/i18n'

export interface LibraryHeaderProps {
  narrow: boolean
  totalBooks: number
  totalMarked: number
  assistantOpen: boolean
  onToggleAssistant: () => void
  onMore: (anchor: { x: number; y: number }) => void
  onExport: () => void
  onImportClick: () => void
  fetching: boolean
  onGutenberg: () => void
  onOpds: () => void
  onWebDav: () => void
  selectionMode: boolean
  onToggleSelection: () => void
  busy: boolean
  onAddClick: () => void
  allVisibleSelected: boolean
  onSelectVisible: (checked: boolean) => void
  selectedCount: number
  onBatchFinished: (finished: boolean) => void
  onRemoveSelected: () => void
  onCloseSelection: () => void
}

export function LibraryHeader({
  narrow, totalBooks, totalMarked, assistantOpen, onToggleAssistant, onMore, onExport, onImportClick,
  fetching, onGutenberg, onOpds, onWebDav, selectionMode, onToggleSelection, busy, onAddClick,
  allVisibleSelected, onSelectVisible, selectedCount, onBatchFinished, onRemoveSelected, onCloseSelection,
}: LibraryHeaderProps) {
  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3">
        <span className="min-w-0 truncate text-[length:var(--text-13-5)] font-semibold text-[var(--text-primary)]">{t('reading.shelf')}</span>
        <span className="min-w-0 truncate text-[length:var(--text-11-5)] tabular text-[var(--text-quaternary)]">
          {t('reading.book_count_value0', { value0: totalBooks })}
          {totalMarked ? <span className="hidden sm:inline">{t('reading.marked_count_value0', { value0: totalMarked })}</span> : ''}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <IconButton
            label={t('assistant.dock.toggle')}
            size="sm"
            active={assistantOpen}
            onClick={() => onToggleAssistant()}
          >
            <Sparkles size={13} />
          </IconButton>
          {narrow ? (
            <IconButton label={t('reading.more_actions')} size="sm" onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              onMore({ x: rect.right, y: rect.bottom })
            }}>
              <MoreHorizontal size={14} />
            </IconButton>
          ) : (
            <>
              <Button
                size="sm"
                variant="secondary"
                aria-label={t('reading.export_library')}
                icon={<Download size={13} />}
                disabled={!totalBooks}
                onClick={onExport}
              >
                <span className="hidden sm:inline">{t('reading.export_library')}</span>
              </Button>
              <Button size="sm" variant="secondary" aria-label={t('reading.import_library')} icon={<Upload size={13} />} onClick={onImportClick}>
                <span className="hidden sm:inline">{t('reading.import_library')}</span>
              </Button>
              <Button size="sm" variant="secondary" icon={<Globe size={13} />} loading={fetching} onClick={onGutenberg}>
                {t('reading.import_gutenberg')}
              </Button>
              <Button size="sm" variant="secondary" aria-label={t('reading.import_opds')} icon={<Globe size={13} />} onClick={onOpds}>
                <span className="hidden md:inline">{t('reading.import_opds')}</span>
              </Button>
              <Button size="sm" variant="secondary" aria-label={t('reading.import_webdav')} icon={<FolderInput size={13} />} loading={fetching} onClick={onWebDav}>
                <span className="hidden md:inline">{t('reading.import_webdav')}</span>
              </Button>
              <Button size="sm" variant="secondary" aria-label={t('reading.batch_select')} aria-pressed={selectionMode} icon={<CheckSquare size={13} />} onClick={onToggleSelection}>
                <span className="hidden md:inline">{t('reading.batch_select')}</span>
              </Button>
            </>
          )}
          <Button size="sm" variant="primary" aria-label={t('reading.add_books')} icon={<Plus size={13} />} loading={busy} onClick={onAddClick}>
            <span className="hidden sm:inline">{t('reading.add_books')}</span>
          </Button>
        </div>
      </header>

      {selectionMode ? (
        <div role="toolbar" aria-label={t('reading.batch_select')} className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-hover)] px-3 py-2">
          <Checkbox checked={allVisibleSelected} onChange={onSelectVisible} label={t('reading.select_all_visible')} />
          <span className="text-[length:var(--text-12-5)] text-[var(--text-secondary)]" aria-live="polite">
            {t('reading.batch_selected_value0', { value0: selectedCount })}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="secondary" disabled={!selectedCount} onClick={() => onBatchFinished(true)}>{t('reading.mark_finished')}</Button>
            <Button size="sm" variant="secondary" disabled={!selectedCount} onClick={() => onBatchFinished(false)}>{t('reading.mark_unfinished')}</Button>
            <Button size="sm" variant="danger" disabled={!selectedCount} icon={<Trash2 size={13} />} onClick={onRemoveSelected}>{t('reading.remove')}</Button>
            <IconButton label={t('common.close')} size="sm" onClick={onCloseSelection}><X size={14} /></IconButton>
          </div>
        </div>
      ) : null}
    </>
  )
}