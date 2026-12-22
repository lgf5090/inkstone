import type { CalendarType } from '@dayflow/react'
import type { CalendarMetaDto } from '@shared/calendar/model'
import { Lock, MoreHorizontal, Rss, Star, Users } from 'lucide-react'
import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'
import type { MenuItem } from '../../components/overlay'
import { IconButton } from '../../components/primitives'
import { Checkbox } from '../../components/form'
import { Menu, Tooltip } from '../../components/overlay'
import { parseSharedCalendarId } from '@shared/calendar/model'

export interface CalendarRowProps {
  calendar: CalendarType
  meta: CalendarMetaDto
  color: string
  menu: { id: string; x: number; y: number } | null
  dragId: string | null
  dropId: string | null
  menuItems: MenuItem[]
  onDragStart: (id: string) => void
  onDragEnd: () => void
  onDragEnter: (id: string) => void
  onDragLeave: (id: string) => void
  onDrop: (id: string) => void
  onKeyMove: (id: string, delta: -1 | 1) => void
  onToggleVisible: (id: string, visible: boolean) => void
  onOpenMenu: (id: string, x: number, y: number) => void
  onCloseMenu: () => void
}

export function CalendarRow({ calendar, meta, color, menu, dragId, dropId, menuItems, onDragStart, onDragEnd, onDragEnter, onDragLeave, onDrop, onKeyMove, onToggleVisible, onOpenMenu, onCloseMenu }: CalendarRowProps) {
  const visible = calendar.isVisible !== false
  const readOnly = calendar.readOnly === true
  const shared = parseSharedCalendarId(calendar.id)
  const sharedDto = shared ? meta.calendars.find(entry => entry.id === calendar.id) : undefined
  const subscribed = meta.subscriptions.find(subscription => subscription.calendarId === calendar.id)
  const menuOpen = menu?.id === calendar.id
    return (
      <li
        key={calendar.id}
        onDragOver={(event) => {
          if (dragId && dragId !== calendar.id) {
            event.preventDefault()
            onDragEnter(calendar.id)
          }
        }}
        onDragLeave={() => onDragLeave(calendar.id)}
        onDrop={(event) => {
          event.preventDefault()
          onDrop(calendar.id)
        }}
        className={cn('rounded-[var(--r-sm)]', dropId === calendar.id && 'ring-1 ring-[var(--accent)]')}
      >
        <div className="group flex items-center gap-0.5 rounded-[var(--r-sm)] pr-0.5 hover:bg-[var(--bg-hover)]">
          <button
            type="button"
            draggable={!shared}
            disabled={Boolean(shared)}
            aria-label={t('calendar.sidebar.reorder_calendar', { name: calendar.name })}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', calendar.id)
              onDragStart(calendar.id)
            }}
            onDragEnd={() => {
              onDragEnd()
            }}
            onKeyDown={(event) => {
              if (shared) return
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                onKeyMove(calendar.id, -1)
              } else if (event.key === 'ArrowDown') {
                event.preventDefault()
                onKeyMove(calendar.id, 1)
              }
            }}
            className="flex size-6 shrink-0 cursor-grab items-center justify-center rounded text-[var(--text-quaternary)] opacity-40 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)] active:cursor-grabbing"
          >
            <span aria-hidden="true" className="text-[length:var(--text-10)] leading-none">⠿</span>
          </button>
          <Checkbox
            checked={visible}
            onChange={(next) => onToggleVisible(calendar.id, next)}
            className="min-w-0 flex-1"
            label={(
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: color }}
                  aria-hidden="true"
                />
                <span className="max-w-[124px] truncate">{calendar.name}</span>
                <span className="sr-only">{t('calendar.sidebar.visibility')}</span>
                {readOnly && (
                  <Tooltip label={t('calendar.sidebar.read_only')}>
                    <span className="shrink-0 text-[var(--text-quaternary)]">
                      <Lock size={10} aria-hidden="true" />
                      <span className="sr-only">{t('calendar.sidebar.read_only')}</span>
                    </span>
                  </Tooltip>
                )}
                {sharedDto && (
                  <Tooltip label={t('calendar.sidebar.shared_by', { owner: sharedDto.ownerName ?? '' })}>
                    <span className="shrink-0 text-[var(--text-quaternary)]">
                      <Users size={10} aria-hidden="true" />
                      <span className="sr-only">{t('calendar.sidebar.shared_by', { owner: sharedDto.ownerName ?? '' })}</span>
                    </span>
                  </Tooltip>
                )}
                {subscribed && (
                  <Tooltip label={t('calendar.sidebar.subscribed')}>
                    <span className="shrink-0 text-[var(--text-quaternary)]">
                      <Rss size={10} aria-hidden="true" />
                      <span className="sr-only">{t('calendar.sidebar.subscribed')}</span>
                    </span>
                  </Tooltip>
                )}
                {calendar.isDefault && (
                  <Tooltip label={t('calendar.sidebar.default')}>
                    <span className="shrink-0 text-[var(--accent)]">
                      <Star size={10} aria-hidden="true" />
                      <span className="sr-only">{t('calendar.sidebar.default')}</span>
                    </span>
                  </Tooltip>
                )}
              </span>
            )}
          />
          <IconButton
            size="xs"
            label={t('calendar.sidebar.more', { name: calendar.name })}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              onOpenMenu(calendar.id, rect.right, rect.bottom)
            }}
          >
            <MoreHorizontal size={13} />
          </IconButton>
        </div>
        {menuOpen && (
          <Menu
            open
            anchor={{ x: menu.x, y: menu.y }}
            onClose={onCloseMenu}
            label={t('calendar.sidebar.more', { name: calendar.name })}
            items={menuItems}
          />
        )}
      </li>
    )
}
