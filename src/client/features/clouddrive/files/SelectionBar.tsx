import { useRef, useState } from 'react'
import { Copy, Download, FolderInput, ListOrdered, MoreHorizontal, Scissors, Share2, Star, Trash2, X } from 'lucide-react'
import { formatBytes } from '@shared/byte-format'
import { t } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Menu, type MenuItem } from '../../../components/overlay'

export interface SelectionBarProps {
  count: number
  totalBytes: number
  busy: boolean
  writable: boolean
  external?: boolean
  canDownload?: boolean
  onDownload: () => void
  onShare: () => void
  onCopy: () => void
  onCopyTo: () => void
  onCut: () => void
  onMove: () => void
  onRenameBatch: () => void
  onStar: () => void
  onDelete: () => void
  onClear: () => void
}

export function SelectionBar({
  count,
  totalBytes,
  busy,
  writable,
  external = false,
  canDownload = true,
  onDownload,
  onShare,
  onCopy,
  onCopyTo,
  onCut,
  onMove,
  onRenameBatch,
  onStar,
  onDelete,
  onClear,
}: SelectionBarProps) {
  const overflowRef = useRef<HTMLButtonElement>(null)
  const [overflowOpen, setOverflowOpen] = useState(false)
  if (count === 0) return null

  const unavailable = !writable || external || busy
  const overflowItems: MenuItem[] = [
    { id: 'share', label: t('clouddrive.action.share'), icon: <Share2 size={13} />, disabled: busy || external, onSelect: onShare },
    { id: 'copy-to', label: t('clouddrive.action.copy_to'), icon: <FolderInput size={13} />, disabled: unavailable, onSelect: onCopyTo },
    { id: 'cut', label: t('clouddrive.action.cut'), icon: <Scissors size={13} />, disabled: unavailable, onSelect: onCut },
    { id: 'star', label: t('clouddrive.action.star'), icon: <Star size={13} />, disabled: unavailable, onSelect: onStar },
    { id: 'rename', label: t('clouddrive.action.rename_batch'), icon: <ListOrdered size={13} />, disabled: unavailable, onSelect: onRenameBatch },
  ]
  const actionClass = 'h-9 min-w-9 shrink-0 px-2 md:h-9'

  return (
    <div
      role="toolbar"
      aria-label={t('clouddrive.selection.count', { count })}
      className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
    >
      <span className="mr-auto flex shrink-0 items-baseline gap-x-2 whitespace-nowrap text-[length:var(--text-12)] text-[var(--text-secondary)]">
        <span className="font-medium text-[var(--text-primary)]">{t('clouddrive.selection.count', { count })}</span>
        {totalBytes > 0 && <span className="tabular-nums">{t('clouddrive.status.selected_size', { size: formatBytes(totalBytes) })}</span>}
      </span>
      <Button size="sm" variant="secondary" icon={<Download size={13} />} aria-label={t('clouddrive.action.download')} onClick={onDownload} disabled={!canDownload || busy} className={actionClass}>
        <span className="hidden sm:inline">{t('clouddrive.action.download')}</span>
      </Button>
      <Button size="sm" variant="secondary" icon={<Copy size={13} />} aria-label={t('clouddrive.action.copy')} onClick={onCopy} disabled={unavailable} className={actionClass}>
        <span className="hidden sm:inline">{t('clouddrive.action.copy')}</span>
      </Button>
      <Button size="sm" variant="secondary" icon={<FolderInput size={13} />} aria-label={t('clouddrive.action.move')} onClick={onMove} disabled={!writable || busy} className={actionClass}>
        <span className="hidden sm:inline">{t('clouddrive.action.move')}</span>
      </Button>
      <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} aria-label={t('clouddrive.action.delete')} onClick={onDelete} disabled={!writable || busy} className={`${actionClass} text-[var(--danger)]`}>
        <span className="hidden sm:inline">{t('clouddrive.action.delete')}</span>
      </Button>
      <IconButton ref={overflowRef} label={t('common.more_actions')} size="sm" aria-haspopup="menu" aria-expanded={overflowOpen} onClick={() => setOverflowOpen(true)} className="size-9 shrink-0 md:size-9">
        <MoreHorizontal size={15} />
      </IconButton>
      <IconButton label={t('clouddrive.action.clear_selection')} size="sm" onClick={onClear} className="size-9 shrink-0 md:size-9">
        <X size={14} />
      </IconButton>
      <Menu anchor={overflowRef} open={overflowOpen} onClose={() => setOverflowOpen(false)} items={overflowItems} align="end" label={t('common.more_actions')} />
    </div>
  )
}
