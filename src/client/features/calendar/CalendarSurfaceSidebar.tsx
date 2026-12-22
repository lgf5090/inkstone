import type { MutableRefObject } from 'react'
import type { CalendarMetaDto, CalendarPreferences } from '@shared/calendar/model'
import type { useCalendarApp } from '@dayflow/react'
import { CalendarSidebar } from './CalendarSidebar'
import { CalendarTasksPanel } from './CalendarTasksPanel'
import { CountdownsCard, type useCountdowns } from './CalendarCountdowns'
import { CalendarHeatmapCard } from './CalendarHeatmap'
import { CalendarEventExtras } from './CalendarEventExtras'
import { useCalendarToday } from './useCalendarToday'
import { useUi } from '../../store/ui'
import type { CalendarEditHistory } from './history'

export function CalendarSurfaceSidebar(props: {
  app: ReturnType<typeof useCalendarApp>['app']
  meta: CalendarMetaDto
  preferences: CalendarPreferences
  assistantDockOpen: boolean
  isMobile: boolean
  wide: boolean
  collapsed: boolean
  onToggleCollapsed: () => void
  onOpenSidebarDrawer: () => void
  onOpenSettings: () => void
  onOpenFilteredSearch: () => void
  onOpenQuickAdd: () => void
  onOpenTemplates: () => void
  onOpenFreeBusy: () => void
  onOpenResources: () => void
  onOpenScheduling: () => void
  onOpenShortcuts: () => void
  onOpenContacts: () => void
  onAddHolidays: () => void
  refreshCalendars: (reloadEvents: boolean) => Promise<void>
  loadRange: (start: number, end: number) => void
  onPrint: () => void
  historyView: { canUndo: boolean; canRedo: boolean }
  history: CalendarEditHistory
  setHistoryVersion: (updater: (version: number) => number) => void
  lastRange: MutableRefObject<{ from: number; to: number }>
  reloadRef: { current: (eventId?: string, status?: number) => Promise<unknown> }
  countdowns: ReturnType<typeof useCountdowns>
  setCountdownEditing: (value: import('@shared/calendar/countdown').CalendarCountdownDto | null | undefined) => void
  extrasEventId: string | null
  extrasReadOnly: boolean
  setExtrasEventId: (id: string | null) => void
  dismissedRef: MutableRefObject<string | null>
  shownRef: MutableRefObject<string | null>
  revs: Map<string, number>
  appLocale: import('@shared/types').AppLocale
}) {
  const { app, meta, preferences, assistantDockOpen, isMobile, wide, collapsed, onToggleCollapsed, onOpenSidebarDrawer, onOpenSettings, onOpenFilteredSearch, onOpenQuickAdd, onOpenTemplates, onOpenFreeBusy, onOpenResources, onOpenScheduling, onOpenShortcuts, onOpenContacts, onAddHolidays, refreshCalendars, loadRange, onPrint, historyView, history, setHistoryVersion, lastRange, reloadRef, countdowns, setCountdownEditing, extrasEventId, extrasReadOnly, setExtrasEventId, dismissedRef, shownRef, revs, appLocale } = props
  const today = useCalendarToday(meta.preferences.timeZone)
  const todayDate = new Date(today.year, today.month - 1, today.day)
  const assistantOpen = assistantDockOpen && !isMobile
  const onToggleAssistant = isMobile ? undefined : () => useUi.getState().toggleAssistantDock()
  const onUndo = () => { if (history.undo(app)) setHistoryVersion((version) => version + 1) }
  const onRedo = () => { if (history.redo(app)) setHistoryVersion((version) => version + 1) }
  const openCountdown = (id: string) => {
    const item = countdowns.items.find((row) => row.id === id) ?? null
    if (item) setCountdownEditing(item)
  }
  const addCountdown = () => setCountdownEditing(null)
  const closeExtras = () => {
    dismissedRef.current = extrasEventId
    shownRef.current = null
    setExtrasEventId(null)
  }
  const onExtrasRevision = (id: string, rev: number) => { revs.set(id, rev) }
  const onTasksChanged = () => { void reloadRef.current() }
  const onExtrasChanged = (id: string) => { void reloadRef.current(id) }
  return (
    <CalendarSidebar
      app={app}
      meta={meta}
      preferences={preferences}
      assistantOpen={assistantOpen}
      onToggleAssistant={isMobile ? undefined : onToggleAssistant}
      variant={wide ? 'inline' : 'drawer'}
      collapsed={collapsed}
      onToggleCollapsed={onToggleCollapsed}
      onClose={onOpenSidebarDrawer}
      onOpenSettings={onOpenSettings}
      onOpenFilteredSearch={onOpenFilteredSearch}
      onOpenQuickAdd={onOpenQuickAdd}
      onOpenTemplates={onOpenTemplates}
      onOpenFreeBusy={onOpenFreeBusy}
      onOpenResources={onOpenResources}
      onOpenScheduling={onOpenScheduling}
      onOpenShortcuts={onOpenShortcuts}
      onOpenContacts={onOpenContacts}
      onAddHolidays={onAddHolidays}
      onRefresh={refreshCalendars}
      onSelectDate={(date) => app.setCurrentDate(date)}
      onRequestRange={loadRange}
      onPrint={onPrint}
      canUndo={historyView.canUndo}
      canRedo={historyView.canRedo}
      onUndo={onUndo}
      onRedo={onRedo}
      tasks={meta.preferences.enableTasks ? (
        <CalendarTasksPanel app={app} calendars={meta.calendars} from={lastRange.current.from} to={lastRange.current.to} timeZone={meta.preferences.timeZone} onChanged={onTasksChanged} />
      ) : undefined}
      countdowns={(
        <CountdownsCard
          items={countdowns.items}
          timeZone={meta.preferences.timeZone}
          loading={countdowns.loading}
          error={countdowns.error}
          onAdd={addCountdown}
          onOpenCountdown={openCountdown}
        />
      )}
      activity={<CalendarHeatmapCard today={todayDate} />}
      extras={extrasEventId ? (
        <CalendarEventExtras
          eventId={extrasEventId}
          accountTimeZone={meta.preferences.timeZone}
          locale={appLocale}
          calendars={meta.calendars}
          readOnly={extrasReadOnly}
          onClose={closeExtras}
          onRevision={onExtrasRevision}
          onChanged={onExtrasChanged}
        />
      ) : undefined}
    />
  )
}
