/**
 * The calendar sidebar: app-native React beside DayFlow rather than the library's sidebar plugin.
 *
 * It reads the live DayFlow registry for order, visibility and colours, and the API metadata for
 * grouping and revisions. Visibility and reordering go through `app.updateCalendar` /
 * `app.reorderCalendars`; the surface's callbacks persist them, which keeps one write per gesture.
 */
import { useEffect, useReducer, useState, type ReactNode } from 'react'
import { ChevronDown, Keyboard, MoreHorizontal, Printer, Redo2, RefreshCw, Rss, Search, Settings, Sparkles, Trash2, Undo2 } from 'lucide-react'
import type { CalendarType } from '@dayflow/react'
import { parseSharedCalendarId, type CalendarDto, type CalendarGroupDto, type CalendarMetaDto, type CalendarSubscriptionDto } from '@shared/calendar/model'
import { cn } from '../../lib/cn'
import { fullTime } from '../../lib/time'
import { t, useLocaleRepaint } from '../../lib/i18n'
import { useThemeDark } from '../../lib/hooks'
import { useUi } from '../../store/ui'
import { Button, IconButton, SectionLabel } from '../../components/primitives'
import { Menu, Tooltip, confirm, type MenuItem, submenuFor } from '../../components/overlay'
import { Checkbox } from '../../components/form'
import { MiniMonth } from './MiniMonth'
import { readCalendarSidebarSnapshot, sameCalendarSidebarSnapshot } from './sidebar-snapshot'
import { dropCalendarIndexes, moveCalendarIndexes } from './calendar-sidebar-order'
import { downloadCalendarText } from './calendar-download'
import {
  CalendarFormDialog,
  CalendarShareDialog,
  DeleteCalendarDialog,
  GroupDialog,
  ImportIcsDialog,
  SubscribeDialog,
} from './CalendarDialogs'
import * as api from './api'

import { AddMenu, groupItems, toastFailure, type CalendarSidebarProps, type DialogState } from './calendar-sidebar-support'
import { CalendarRow } from './calendar-sidebar-row'

export function CalendarSidebar({
  app,
  meta,
  preferences,
  variant,
  collapsed,
  onToggleCollapsed,
  onClose,
  onOpenSettings,
  onOpenFilteredSearch,
  onOpenQuickAdd,
  onOpenTemplates,
  onOpenContacts,
  onOpenFreeBusy,
  onOpenResources,
  onOpenScheduling,
  onAddHolidays,
  onRefresh,
  onSelectDate,
  onRequestRange,
  extras,
  tasks,
  countdowns,
  activity,
  onPrint,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
  onOpenShortcuts,
  assistantOpen = false,
  onToggleAssistant,
}: CalendarSidebarProps) {
  useLocaleRepaint()
  const dark = useThemeDark()
  const [version, bumpVersion] = useReducer((value: number) => value + 1, 0)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [subscribeOpen, setSubscribeOpen] = useState(false)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropId, setDropId] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [groupMenu, setGroupMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [inviteBusy, setInviteBusy] = useState<string | null>(null)
  const invites = meta.invites ?? []

  useEffect(() => {
    let previous = readCalendarSidebarSnapshot(app)
    return app.subscribe(() => {
      const next = readCalendarSidebarSnapshot(app)
      if (sameCalendarSidebarSnapshot(previous, next)) return
      previous = next
      bumpVersion()
    })
  }, [app])

  const isOwnedCalendar = (calendar: CalendarType): boolean => parseSharedCalendarId(calendar.id) === null
  const calendars = app.getCalendars()
  const currentDate = app.getCurrentDate()
  const groups = meta.groups.toSorted((left, right) => left.position - right.position)
  const metaById = new Map(meta.calendars.map(calendar => [calendar.id, calendar]))
  const groupOf = (calendar: CalendarType): string | null =>
    isOwnedCalendar(calendar) ? metaById.get(calendar.id)?.groupId ?? null : null
  const calendarColor = (calendar: CalendarType): string =>
    app.getCalendarRegistry().resolveColors(calendar.id, dark ? 'dark' : 'light').eventColor

  const openAddMenu = (kind: 'calendar' | 'group' | 'import' | 'subscribe' | 'quick' | 'templates' | 'contacts' | 'holidays' | 'free-busy' | 'resources' | 'scheduling'): void => {
    if (kind === 'quick') onOpenQuickAdd?.()
    else if (kind === 'calendar') setDialog({ kind: 'create-calendar', groupId: null })
    else if (kind === 'group') setDialog({ kind: 'create-group' })
    else if (kind === 'templates') onOpenTemplates?.()
    else if (kind === 'contacts') onOpenContacts?.()
    else if (kind === 'free-busy') onOpenFreeBusy?.()
    else if (kind === 'resources') onOpenResources?.()
    else if (kind === 'scheduling') onOpenScheduling?.()
    else if (kind === 'holidays') onAddHolidays?.()
    else if (kind === 'import') setImportOpen(true)
    else setSubscribeOpen(true)
  }

  const answerInvite = async (
    invite: NonNullable<CalendarMetaDto['invites']>[number],
    status: 'accepted' | 'declined',
  ): Promise<void> => {
    const key = `${invite.ownerId}:${invite.calendarId}`
    setInviteBusy(key)
    try {
      await api.respondInvite(invite.ownerId, invite.calendarId, status)
      useUi.getState().toast({
        title: t(status === 'accepted' ? 'calendar.invites.accepted' : 'calendar.invites.declined'),
        tone: 'success',
      })
      await onRefresh(true)
    } catch (error) {
      toastFailure(t('calendar.invites.failed'), error)
    } finally {
      setInviteBusy(null)
    }
  }

  const leaveShared = async (calendar: CalendarType): Promise<void> => {
    const ids = parseSharedCalendarId(calendar.id)
    if (!ids) return
    const confirmed = await confirm({
      title: t('calendar.share.leave'),
      description: t('calendar.share.leave_confirm', { name: calendar.name }),
      confirmLabel: t('calendar.share.leave'),
      tone: 'danger',
    })
    if (!confirmed) return
    try {
      await api.leaveSharedCalendar(ids.ownerId, ids.calendarId)
      useUi.getState().toast({ title: t('calendar.share.left'), tone: 'success' })
      await onRefresh(true)
    } catch (error) {
      toastFailure(t('calendar.share.leave_failed'), error)
    }
  }

  const changeGroupOrder = async (group: CalendarGroupDto, delta: -1 | 1): Promise<void> => {
    const ids = groups.map(item => item.id)
    const from = ids.indexOf(group.id)
    const to = from + delta
    if (from < 0 || to < 0 || to >= ids.length) return
    const next = [...ids]
    const [moved] = next.splice(from, 1)
    if (!moved) return
    next.splice(to, 0, moved)
    try {
      await api.reorderGroups(next)
      await onRefresh(false)
    } catch (error) {
      toastFailure(t('calendar.group.failed'), error)
    }
  }

  const deleteGroup = async (group: CalendarGroupDto): Promise<void> => {
    const confirmed = await confirm({
      title: t('calendar.group.delete'),
      description: t('calendar.group.delete_confirm', { name: group.name }),
      tone: 'danger',
    })
    if (!confirmed) return
    try {
      await api.deleteGroup(group.id)
      useUi.getState().toast({ title: t('calendar.group.deleted'), tone: 'success' })
      await onRefresh(false)
    } catch (error) {
      toastFailure(t('calendar.group.failed'), error)
    }
  }

  const moveCalendar = (calendarId: string, delta: -1 | 1): void => {
    const indexes = moveCalendarIndexes(app.getCalendars(), groupOf, calendarId, delta)
    if (!indexes) return
    const calendar = app.getCalendars().find(item => item.id === calendarId)
    if (!calendar) return
    app.reorderCalendars(indexes[0], indexes[1])
    setAnnouncement(t('calendar.sidebar.reordered', { name: calendar.name }))
  }

  const dropCalendar = (targetId: string): void => {
    const sourceId = dragId
    setDragId(null)
    setDropId(null)
    const indexes = dropCalendarIndexes(app.getCalendars(), groupOf, sourceId ?? '', targetId)
    if (!indexes) return
    const source = app.getCalendars().find(item => item.id === sourceId)
    if (!source) return
    // Dragging across a group boundary would reorder a calendar that stays in the other group; the
    // "Move to group" menu is the explicit way to change membership.
    app.reorderCalendars(indexes[0], indexes[1])
    setAnnouncement(t('calendar.sidebar.reordered', { name: source.name }))
  }

  const makeDefault = async (calendar: CalendarDto): Promise<void> => {
    try {
      await api.updateCalendar(calendar.id, { isDefault: true }, calendar.rev)
      useUi.getState().toast({ title: t('calendar.calendar.default_updated'), tone: 'success' })
      await onRefresh(false)
    } catch (error) {
      toastFailure(t('calendar.calendar.action_failed'), error)
    }
  }

  const moveToGroup = async (calendar: CalendarDto, groupId: string | null): Promise<void> => {
    try {
      await api.updateCalendar(calendar.id, { groupId }, calendar.rev)
      await onRefresh(false)
    } catch (error) {
      toastFailure(t('calendar.calendar.action_failed'), error)
    }
  }

  const exportCalendar = async (calendar: CalendarType): Promise<void> => {
    try {
      const content = await api.exportIcs(calendar.id)
      downloadCalendarText(calendar.name, content, 'ics')
      useUi.getState().toast({ title: t('calendar.calendar.exported', { name: calendar.name }), tone: 'success' })
    } catch (error) {
      toastFailure(t('calendar.calendar.export_failed'), error)
    }
  }

  const exportCsv = async (calendar: CalendarType): Promise<void> => {
    try {
      const content = await api.exportCsv(calendar.id)
      downloadCalendarText(calendar.name, content, 'csv')
      useUi.getState().toast({ title: t('calendar.calendar.exported', { name: calendar.name }), tone: 'success' })
    } catch (error) {
      toastFailure(t('calendar.calendar.export_failed'), error)
    }
  }

  const refreshSubscription = async (subscription: CalendarSubscriptionDto): Promise<void> => {
    try {
      await api.refreshSubscription(subscription.id)
      useUi.getState().toast({ title: t('calendar.subscription.refreshed'), tone: 'success' })
      await onRefresh(true)
    } catch (error) {
      toastFailure(t('calendar.subscription.refresh_failed'), error)
    }
  }

  const setSubscriptionEnabled = async (subscription: CalendarSubscriptionDto, enabled: boolean): Promise<void> => {
    try {
      await api.setSubscriptionEnabled(subscription.id, enabled)
      useUi.getState().toast({
        title: t(enabled ? 'calendar.subscription.enabled_done' : 'calendar.subscription.disabled'),
        tone: 'success',
      })
      await onRefresh(false)
    } catch (error) {
      toastFailure(t('calendar.subscription.toggle_failed'), error)
    }
  }

  const removeSubscription = async (subscription: CalendarSubscriptionDto): Promise<void> => {
    const calendar = metaById.get(subscription.calendarId)
    const confirmed = await confirm({
      title: t('calendar.subscription.remove_title'),
      description: t('calendar.subscription.remove_body', { name: calendar?.name ?? subscription.urlHost ?? subscription.kind }),
      confirmLabel: t('calendar.subscription.remove'),
      tone: 'danger',
    })
    if (!confirmed) return
    try {
      await api.deleteSubscription(subscription.id)
      useUi.getState().toast({ title: t('calendar.subscription.removed'), tone: 'success' })
      await onRefresh(true)
    } catch (error) {
      toastFailure(t('calendar.subscription.remove_failed'), error)
    }
  }

  const groupFamily = (calendar: CalendarType): CalendarType[] =>
    app.getCalendars().filter(item => isOwnedCalendar(item) && groupOf(item) === groupOf(calendar))
  const calendarMenu = (calendar: CalendarType): MenuItem[] => {
    const dto = metaById.get(calendar.id)
    if (parseSharedCalendarId(calendar.id)) {
      return [
        {
          id: 'leave',
          label: t('calendar.share.leave'),
          tone: 'danger',
          onSelect: () => { void leaveShared(calendar) },
        },
      ]
    }
    const groupItems = [
      { id: 'none', label: t('calendar.calendar.no_group'), checked: dto?.groupId == null, onSelect: () => { if (dto) void moveToGroup(dto, null) } },
      ...groups.map(group => ({
        id: group.id,
        label: group.name,
        checked: dto?.groupId === group.id,
        onSelect: () => { if (dto) void moveToGroup(dto, group.id) },
      })),
    ]
    const items: MenuItem[] = [
      {
        id: 'default',
        label: t('calendar.calendar.make_default'),
        disabled: calendar.isDefault || !dto,
        onSelect: () => { if (dto) void makeDefault(dto) },
      },
      {
        id: 'rename',
        label: t('calendar.calendar.rename'),
        disabled: !dto,
        separatorBefore: true,
        onSelect: () => { if (dto) setDialog({ kind: 'edit-calendar', calendar: dto }) },
      },
      {
        id: 'color',
        label: t('calendar.calendar.change_color'),
        disabled: !dto,
        onSelect: () => { if (dto) setDialog({ kind: 'edit-calendar', calendar: dto }) },
      },
      {
        id: 'group',
        label: t('calendar.calendar.move_to_group'),
        disabled: !dto,
        submenu: submenuFor(groupItems),
        subItems: groupItems,
      },
      {
        id: 'move-up',
        label: t('calendar.sidebar.move_up'),
        disabled: !dto || (() => {
          const family = groupFamily(calendar)
          return family.findIndex(item => item.id === calendar.id) <= 0
        })(),
        onSelect: () => moveCalendar(calendar.id, -1),
      },
      {
        id: 'move-down',
        label: t('calendar.sidebar.move_down'),
        disabled: !dto || (() => {
          const family = groupFamily(calendar)
          const index = family.findIndex(item => item.id === calendar.id)
          return index < 0 || index >= family.length - 1
        })(),
        onSelect: () => moveCalendar(calendar.id, 1),
      },
      {
        id: 'merge',
        label: t('calendar.calendar.merge'),
        disabled: !dto || meta.calendars.length < 2,
        separatorBefore: true,
        onSelect: () => { if (dto) setDialog({ kind: 'delete-calendar', calendar: dto }) },
      },
      {
        id: 'share',
        label: t('calendar.share.menu'),
        disabled: !dto,
        onSelect: () => { if (dto) setDialog({ kind: 'share', calendar: dto }) },
      },
      { id: 'export', label: t('calendar.calendar.export'), onSelect: () => { void exportCalendar(calendar) } },
      { id: 'export-csv', label: t('calendar.calendar.export_csv'), onSelect: () => { void exportCsv(calendar) } },
      {
        id: 'delete',
        label: t('calendar.calendar.delete'),
        tone: 'danger',
        disabled: !dto,
        separatorBefore: true,
        onSelect: () => { if (dto) setDialog({ kind: 'delete-calendar', calendar: dto }) },
      },
    ]
    return items
  }

  const renderCalendar = (calendar: CalendarType): ReactNode => (
    <CalendarRow
      key={calendar.id}
      calendar={calendar}
      meta={meta}
      color={calendarColor(calendar)}
      menu={menu}
      dragId={dragId}
      dropId={dropId}
      menuItems={calendarMenu(calendar)}
      onDragStart={setDragId}
      onDragEnd={() => { setDragId(null); setDropId(null) }}
      onDragEnter={setDropId}
      onDragLeave={(id) => setDropId(current => (current === id ? null : current))}
      onDrop={dropCalendar}
      onKeyMove={moveCalendar}
      onToggleVisible={(id, next) => app.updateCalendar(id, { isVisible: next })}
      onOpenMenu={(id, x, y) => setMenu({ id, x, y })}
      onCloseMenu={() => setMenu(null)}
    />
  )

  if (collapsed && variant === 'inline') {
    return (
      <aside
        aria-label={t('calendar.sidebar.title')}
        className="calendar-sidebar flex h-full min-h-0 w-12 shrink-0 flex-col items-center gap-1 border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] py-2"
      >
        <Tooltip label={t('calendar.sidebar.expand')} side="right">
          <IconButton label={t('calendar.sidebar.expand')} size="sm" aria-expanded={false} onClick={onToggleCollapsed}>
            <ChevronDown size={15} className="rotate-[-90deg]" aria-hidden="true" />
          </IconButton>
        </Tooltip>
        <AddMenu compact onPick={openAddMenu} />
        <Tooltip label={t('calendar.filtered_search.open')} side="right">
          <IconButton label={t('calendar.filtered_search.open')} size="sm" onClick={onOpenFilteredSearch}>
            <Search size={15} />
          </IconButton>
        </Tooltip>
        <Tooltip label={t('calendar.sidebar.settings')} side="right">
          <IconButton label={t('calendar.sidebar.settings')} size="sm" onClick={onOpenSettings}>
            <Settings size={15} />
          </IconButton>
        </Tooltip>
      </aside>
    )
  }

  return (
    <aside
      aria-label={t('calendar.sidebar.title')}
      className={cn(
        'calendar-sidebar flex h-full min-h-0 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)]',
        variant === 'drawer' ? 'w-full' : 'w-60',
      )}
    >
      <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] px-2">
        {variant === 'inline'
          ? (
              <Tooltip label={t('calendar.sidebar.collapse')} side="bottom">
                <IconButton
                  label={t('calendar.sidebar.collapse')}
                  size="sm"
                  aria-expanded
                  onClick={onToggleCollapsed}
                >
                  <ChevronDown size={15} className="rotate-90" aria-hidden="true" />
                </IconButton>
              </Tooltip>
            )
          : (
              <Tooltip label={t('calendar.sidebar.close')} side="bottom">
                <IconButton label={t('calendar.sidebar.close')} size="sm" onClick={onClose}>
                  <ChevronDown size={15} className="rotate-90" aria-hidden="true" />
                </IconButton>
              </Tooltip>
            )}
        <h2 className="min-w-0 flex-1 truncate px-1 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
          {t('calendar.sidebar.title')}
        </h2>
        <Tooltip label={t('calendar.filtered_search.open')} side="bottom">
          <IconButton label={t('calendar.filtered_search.open')} size="sm" onClick={onOpenFilteredSearch}>
            <Search size={15} />
          </IconButton>
        </Tooltip>
        <AddMenu onPick={openAddMenu} />
        <Tooltip label={t('calendar.sidebar.settings')} side="bottom">
          <IconButton label={t('calendar.sidebar.settings')} size="sm" onClick={onOpenSettings}>
            <Settings size={15} />
          </IconButton>
        </Tooltip>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {preferences.showMiniCalendar && (
          <MiniMonth
            app={app}
            currentDate={currentDate}
            weekStart={preferences.weekStart}
            timeZone={preferences.timeZone}
            showEventDots={preferences.showEventDots}
            version={version}
            onSelectDate={onSelectDate}
            onRequestRange={onRequestRange}
          />
        )}

        <div role="group" aria-label={t('calendar.a11y.calendar_list')} className="px-2">
          <SectionLabel>{t('calendar.sidebar.calendars')}</SectionLabel>

          {groups.map((group, groupIndex) => {
            const groupCalendars = calendars.filter(calendar => groupOf(calendar) === group.id)
            return (
              <section key={group.id} aria-label={group.name} className="mb-1">
                <div className="group flex items-center gap-0.5 rounded-[var(--r-sm)] px-1 hover:bg-[var(--bg-hover)]">
                  <span className="min-w-0 flex-1 truncate py-1 text-[length:var(--text-11)] font-semibold tracking-[0.03em] text-[var(--text-tertiary)]">
                    {group.name}
                  </span>
                  <IconButton
                    size="xs"
                    label={t('calendar.sidebar.more', { name: group.name })}
                    aria-haspopup="menu"
                    aria-expanded={groupMenu?.id === group.id}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect()
                      setGroupMenu({ id: group.id, x: rect.right, y: rect.bottom })
                    }}
                  >
                    <MoreHorizontal size={13} />
                  </IconButton>
                </div>
                <ul className="mt-0.5 space-y-0.5">
                  {groupCalendars.map(calendar => renderCalendar(calendar))}
                </ul>
                {groupMenu?.id === group.id && (
                  <Menu
                    open
                    anchor={{ x: groupMenu.x, y: groupMenu.y }}
                    onClose={() => setGroupMenu(null)}
                    label={t('calendar.sidebar.more', { name: group.name })}
                    items={groupItems(groupIndex > 0, groupIndex < groups.length - 1, action => {
                      setGroupMenu(null)
                      if (action === 'rename') setDialog({ kind: 'rename-group', group })
                      else if (action === 'new') setDialog({ kind: 'create-calendar', groupId: group.id })
                      else if (action === 'up') void changeGroupOrder(group, -1)
                      else if (action === 'down') void changeGroupOrder(group, 1)
                      else void deleteGroup(group)
                    })}
                  />
                )}
              </section>
            )
          })}

          {(calendars.some(calendar => isOwnedCalendar(calendar) && groupOf(calendar) === null) || calendars.some(calendar => !isOwnedCalendar(calendar))) && (
            <section aria-label={t('calendar.sidebar.ungrouped')} className="mb-1">
              {groups.length > 0 && <SectionLabel>{t('calendar.sidebar.ungrouped')}</SectionLabel>}
              <ul className="space-y-0.5">
                {calendars.filter(calendar => isOwnedCalendar(calendar) && groupOf(calendar) === null).map(calendar => renderCalendar(calendar))}
                {calendars.filter(calendar => !isOwnedCalendar(calendar)).map(calendar => renderCalendar(calendar))}
              </ul>
            </section>
          )}

          {invites.length > 0 && (
            <>
              <SectionLabel>{t('calendar.invites.title')}</SectionLabel>
              <ul className="mb-1 space-y-1 pb-1">
                {invites.map(invite => {
                  const key = `${invite.ownerId}:${invite.calendarId}`
                  const busy = inviteBusy === key
                  return (
                    <li
                      key={key}
                      className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-2 py-1.5"
                    >
                      <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
                        {t('calendar.invites.body', { owner: invite.ownerName, calendar: invite.calendarName })}
                      </p>
                      <div className="mt-1 flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="primary"
                          loading={busy}
                          disabled={inviteBusy !== null}
                          onClick={() => void answerInvite(invite, 'accepted')}
                        >
                          {t('calendar.invites.accept')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={inviteBusy !== null}
                          onClick={() => void answerInvite(invite, 'declined')}
                        >
                          {t('calendar.invites.decline')}
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </>
          )}

          {meta.subscriptions.length > 0 && (
            <>
              <SectionLabel>{t('calendar.sidebar.subscriptions')}</SectionLabel>
              <ul className="space-y-0.5 pb-1">
                {meta.subscriptions.map(subscription => {
                  const calendar = metaById.get(subscription.calendarId)
                  return (
                    <li key={subscription.id} className="flex items-center gap-1.5 px-1 py-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
                      <Checkbox
                        checked={subscription.enabled}
                        onChange={enabled => void setSubscriptionEnabled(subscription, enabled)}
                        ariaLabel={t('calendar.subscription.enabled_named', {
                          name: calendar?.name ?? subscription.urlHost ?? subscription.kind,
                        })}
                        label={<span className="sr-only">{t('calendar.subscription.enabled')}</span>}
                      />
                      <Rss size={12} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{calendar?.name ?? subscription.urlHost ?? subscription.kind}</span>
                        {subscription.lastErrorCode
                          ? (
                              <span className="block truncate text-[length:var(--text-10)] text-[var(--danger)]">
                                {t('calendar.subscription.last_error', { code: subscription.lastErrorCode })}
                              </span>
                            )
                          : subscription.lastSyncAt !== null && (
                              <span className="block truncate text-[length:var(--text-10)] text-[var(--text-quaternary)]">
                                {t('calendar.subscription.last_sync', { time: fullTime(subscription.lastSyncAt) })}
                              </span>
                            )}
                      </span>
                      {subscription.kind === 'ics' && (
                        <>
                          <IconButton
                            size="sm"
                            label={t('calendar.subscription.refresh')}
                            disabled={!subscription.enabled}
                            onClick={() => void refreshSubscription(subscription)}
                          >
                            <RefreshCw size={12} />
                          </IconButton>
                          <IconButton
                            size="sm"
                            label={t('calendar.subscription.remove')}
                            onClick={() => void removeSubscription(subscription)}
                          >
                            <Trash2 size={12} />
                          </IconButton>
                        </>
                      )}
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </div>

        {/* The calendar list is the screen's primary navigation and stays above the side panels;
            the per-range task list, countdowns and the yearly aggregate read as secondary. */}
        {tasks}
        {countdowns}
        {activity}
      </div>

      {extras}
      <footer className="flex shrink-0 items-center gap-1 border-t border-[var(--border-subtle)] px-2 py-1.5">
        {onUndo && (
          <Tooltip label={t('calendar.history.undo')} side="top">
            <IconButton size="sm" label={t('calendar.history.undo')} disabled={!canUndo} onClick={onUndo}>
              <Undo2 size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
        )}
        {onRedo && (
          <Tooltip label={t('calendar.history.redo')} side="top">
            <IconButton size="sm" label={t('calendar.history.redo')} disabled={!canRedo} onClick={onRedo}>
              <Redo2 size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
        )}
        {onOpenShortcuts && (
          <Tooltip label={t('calendar.shortcuts.title')} side="top">
            <IconButton size="sm" label={t('calendar.shortcuts.title')} onClick={onOpenShortcuts}>
              <Keyboard size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
        )}
        {onToggleAssistant && (
          <Tooltip label={t('assistant.dock.toggle')} side="top">
            <IconButton
              size="sm"
              label={t('assistant.dock.toggle')}
              aria-pressed={assistantOpen}
              active={assistantOpen}
              onClick={onToggleAssistant}
            >
              <Sparkles size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
        )}
        <Button
          size="sm"
          variant="ghost"
          icon={<Settings size={14} aria-hidden="true" />}
          onClick={onOpenSettings}
          className="min-w-0"
        >
          <span className="truncate">{t('calendar.sidebar.settings')}</span>
        </Button>
        {onPrint && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={t('calendar.print.action')}
            icon={<Printer size={14} aria-hidden="true" />}
            onClick={onPrint}
            className="ml-auto"
          />
        )}
      </footer>

      {dialog?.kind === 'create-calendar' && (
        <CalendarFormDialog
          open
          mode="create"
          groups={groups}
          defaultGroupId={dialog.groupId}
          onClose={() => setDialog(null)}
          onSaved={() => onRefresh(false)}
        />
      )}
      {dialog?.kind === 'edit-calendar' && (
        <CalendarFormDialog
          open
          mode="edit"
          calendar={dialog.calendar}
          groups={groups}
          onClose={() => setDialog(null)}
          onSaved={() => onRefresh(false)}
        />
      )}
      {dialog?.kind === 'delete-calendar' && (
        <DeleteCalendarDialog
          open
          calendar={dialog.calendar}
          calendars={meta.calendars}
          onClose={() => setDialog(null)}
          onSaved={() => onRefresh(true)}
        />
      )}
      {dialog?.kind === 'share' && (
        <CalendarShareDialog
          open
          calendar={dialog.calendar}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'create-group' && (
        <GroupDialog
          open
          mode="create"
          onClose={() => setDialog(null)}
          onSaved={() => onRefresh(false)}
        />
      )}
      {dialog?.kind === 'rename-group' && (
        <GroupDialog
          open
          mode="rename"
          group={dialog.group}
          onClose={() => setDialog(null)}
          onSaved={() => onRefresh(false)}
        />
      )}
      {importOpen && (
        <ImportIcsDialog
          open
          calendars={meta.calendars}
          defaultTimeZone={preferences.timeZone}
          onClose={() => setImportOpen(false)}
          onSaved={() => onRefresh(true)}
        />
      )}
      {subscribeOpen && (
        <SubscribeDialog
          open
          onClose={() => setSubscribeOpen(false)}
          onSaved={() => onRefresh(true)}
        />
      )}
    </aside>
  )

}
