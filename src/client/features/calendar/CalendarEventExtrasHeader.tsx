import { useState } from 'react'
import { BookmarkPlus, Copy, CopyPlus, Download, FolderInput, MoreHorizontal, X } from 'lucide-react'
import { t } from '../../lib/i18n'
import { IconButton } from '../../components/primitives'
import { Menu, type MenuItem } from '../../components/overlay-menu'
import type { EventExtrasState } from './useEventExtras'

export function CalendarEventExtrasHeader({
  state,
  readOnly,
  onClose,
}: {
  state: EventExtrasState
  readOnly: boolean
  onClose: () => void
}) {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null)
  const { event, sharedEvent, savingDuplicate } = state
  const items: MenuItem[] = [
    {
      id: 'copy-to',
      label: t('calendar.event.copy_to'),
      icon: <Copy size={13} aria-hidden="true" />,
      disabled: !event,
      onSelect: () => state.setTransfer('copy'),
    },
    {
      id: 'duplicate',
      label: t('calendar.event.duplicate'),
      icon: <CopyPlus size={13} aria-hidden="true" />,
      disabled: !event || readOnly || savingDuplicate,
      onSelect: state.duplicate,
    },
    {
      id: 'move-to',
      label: t('calendar.event.move_to'),
      icon: <FolderInput size={13} aria-hidden="true" />,
      disabled: readOnly || sharedEvent || !event,
      onSelect: () => state.setTransfer('move'),
    },
    {
      id: 'export',
      label: t('calendar.event.export_ics'),
      icon: <Download size={13} aria-hidden="true" />,
      disabled: !event || sharedEvent,
      separatorBefore: true,
      onSelect: state.exportEvent,
    },
    {
      id: 'template',
      label: t('calendar.templates.save_current'),
      icon: <BookmarkPlus size={13} aria-hidden="true" />,
      disabled: !event,
      onSelect: () => state.setTemplatesOpen(true),
    },
  ]
  return (
    <>
      <div className="flex items-start gap-1">
        <h3 className="min-w-0 flex-1 pt-1 text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">
          {event?.title || t('calendar.event.untitled')}
        </h3>
        <IconButton
          label={t('calendar.event.more_actions')}
          size="sm"
          aria-haspopup="menu"
          aria-expanded={anchor !== null}
          disabled={!event}
          onClick={(click) => {
            const rect = click.currentTarget.getBoundingClientRect()
            setAnchor({ x: rect.right, y: rect.bottom })
          }}
        >
          <MoreHorizontal size={14} aria-hidden="true" />
        </IconButton>
        <IconButton label={t('common.close')} size="sm" onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </IconButton>
      </div>
      <Menu
        open={anchor !== null}
        anchor={anchor ?? { x: 0, y: 0 }}
        align="end"
        onClose={() => setAnchor(null)}
        label={t('calendar.event.more_actions')}
        items={items.map(item => ({
          ...item,
          onSelect: () => {
            setAnchor(null)
            item.onSelect?.()
          },
        }))}
      />
      {readOnly && (
        <p role="status" className="mt-1.5 rounded-[var(--r-sm)] bg-[var(--bg-sunken)] px-2 py-1 text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
          {t('calendar.extras.read_only')}
        </p>
      )}
    </>
  )
}