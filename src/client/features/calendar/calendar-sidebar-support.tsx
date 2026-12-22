import { useState, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import type { ICalendarApp } from '@dayflow/react'
import type { CalendarDto, CalendarGroupDto, CalendarMetaDto, CalendarPreferences } from '@shared/calendar/model'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { IconButton } from '../../components/primitives'
import { Menu, Tooltip, type MenuItem } from '../../components/overlay'

export type DialogState =
  | { kind: 'create-calendar'; groupId: string | null }
  | { kind: 'edit-calendar'; calendar: CalendarDto }
  | { kind: 'delete-calendar'; calendar: CalendarDto }
  | { kind: 'share'; calendar: CalendarDto }
  | { kind: 'create-group' }
  | { kind: 'rename-group'; group: CalendarGroupDto }
  | null

export interface CalendarSidebarProps {
  app: ICalendarApp
  meta: CalendarMetaDto
  preferences: CalendarPreferences
  variant: 'inline' | 'drawer'
  collapsed: boolean
  onToggleCollapsed: () => void
  onClose: () => void
  onOpenSettings: () => void
  onOpenFilteredSearch: () => void
  /** The single natural-language entry, owned by the surface so the header "+" can open it too. */
  onOpenQuickAdd?: () => void
  onOpenTemplates?: () => void
  onOpenContacts?: () => void
  onOpenFreeBusy?: () => void
  onOpenResources?: () => void
  onOpenScheduling?: () => void
  onAddHolidays?: () => void
  /** Refresh meta and the DayFlow registry; `reloadEvents` also refetches the visible range. */
  onRefresh: (reloadEvents: boolean) => Promise<void>
  onSelectDate: (date: Date) => void
  onRequestRange?: (from: number, to: number) => void
  /** Per-event settings the DayFlow editor cannot host; shown above the footer in the full sidebar. */
  extras?: ReactNode
  /** The task checklist for the loaded range. */
  tasks?: ReactNode
  /** The countdown card; its own table and its own read, so it is handed in rather than derived here. */
  countdowns?: ReactNode
  /** The yearly activity grid, handed in for the same reason: it reads a server aggregate. */
  activity?: ReactNode
  /** Hand the current period to the browser's print dialogue. */
  onPrint?: () => void
  onUndo?: () => void
  onRedo?: () => void
  canUndo?: boolean
  canRedo?: boolean
  onOpenShortcuts?: () => void
  /** The assistant's column is open beside this calendar. */
  assistantOpen?: boolean
  /** Opens or closes the assistant dock; absent on a phone, where chat has a tab of its own. */
  onToggleAssistant?: () => void
}

export function toastFailure(title: string, error: unknown): void {
  useUi.getState().toast({
    title,
    description: error instanceof Error && error.message ? error.message : undefined,
    tone: 'danger',
  })
}

export function AddMenu({ onPick, compact }: { onPick: (kind: 'calendar' | 'group' | 'import' | 'subscribe' | 'quick' | 'templates' | 'contacts' | 'holidays' | 'free-busy' | 'resources' | 'scheduling') => void; compact?: boolean }) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null)
  const items: MenuItem[] = [
    { id: 'quick-add', label: t('calendar.quick_add.menu'), onSelect: () => onPick('quick') },
    { id: 'new-calendar', label: t('calendar.sidebar.new_calendar'), onSelect: () => onPick('calendar') },
    { id: 'new-group', label: t('calendar.sidebar.new_group'), onSelect: () => onPick('group') },
    { id: 'templates', label: t('calendar.sidebar.templates'), separatorBefore: true, onSelect: () => onPick('templates') },
    { id: 'contacts', label: t('calendar.sidebar.contacts'), onSelect: () => onPick('contacts') },
    { id: 'holidays', label: t('calendar.sidebar.holidays'), onSelect: () => onPick('holidays') },
    { id: 'free-busy', label: t('calendar.sidebar.free_busy'), onSelect: () => onPick('free-busy') },
    { id: 'resources', label: t('calendar.sidebar.resources'), onSelect: () => onPick('resources') },
    { id: 'scheduling', label: t('calendar.sidebar.scheduling'), onSelect: () => onPick('scheduling') },
    { id: 'import', label: t('calendar.sidebar.import'), separatorBefore: true, onSelect: () => onPick('import') },
    { id: 'subscribe', label: t('calendar.sidebar.subscribe'), onSelect: () => onPick('subscribe') },
  ]
  return (
    <>
      <Tooltip label={t('calendar.sidebar.add')} side={compact ? 'right' : 'bottom'}>
        <IconButton
          size="sm"
          label={t('calendar.sidebar.add')}
          aria-haspopup="menu"
          aria-expanded={point !== null}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            setPoint({ x: rect.left, y: rect.bottom + 4 })
          }}
        >
          <Plus size={15} />
        </IconButton>
      </Tooltip>
      <Menu
        open={point !== null}
        anchor={point ?? { x: 0, y: 0 }}
        onClose={() => setPoint(null)}
        items={items}
        label={t('calendar.sidebar.add')}
      />
    </>
  )
}

export function groupItems(canUp: boolean, canDown: boolean, onAction: (action: 'rename' | 'new' | 'up' | 'down' | 'delete') => void): MenuItem[] {
  return [
    { id: 'rename', label: t('calendar.group.rename'), onSelect: () => onAction('rename') },
    { id: 'new', label: t('calendar.sidebar.new_calendar'), onSelect: () => onAction('new') },
    { id: 'up', label: t('calendar.sidebar.move_up'), disabled: !canUp, separatorBefore: true, onSelect: () => onAction('up') },
    { id: 'down', label: t('calendar.sidebar.move_down'), disabled: !canDown, onSelect: () => onAction('down') },
    { id: 'delete', label: t('calendar.group.delete'), tone: 'danger', separatorBefore: true, onSelect: () => onAction('delete') },
  ]
}
