import type { ReactNode } from 'react'
import { DayFlowCalendar, type CalendarSearchProps, type useCalendarApp } from '@dayflow/react'
import { AlertTriangle, Menu as MenuIcon } from 'lucide-react'
import type { AssistantPageContext } from '@shared/assistant'
import type { CalendarMetaDto } from '@shared/calendar/model'
import type { CalendarSurfaceProps } from './calendar-surface-support'
import { t } from '../../lib/i18n'
import { Button, IconButton } from '../../components/primitives'
import { Drawer } from '../../components/overlay'
import { AssistantDock } from "@/features/chat/AssistantDock"
import { CountdownStrip, type useCountdowns } from './CalendarCountdowns'
import { toastFailure } from './calendar-notifications'

type AssistantChrome = { view: string; date: number; from: number; to: number }

type CalendarSurfaceLayoutProps = {
  wide: boolean
  sidebar: ReactNode
  drawerOpen: boolean
  setDrawerOpen: (open: boolean) => void
  meta: CalendarMetaDto
  onSavePreferences: CalendarSurfaceProps['onSavePreferences']
  rangeLoading: boolean
  rangeError: string | null
  retryRange: () => void
  rangeTruncated: boolean
  syncError: string | null
  setConnectionsOpen: (open: boolean) => void
  assistantChrome: AssistantChrome
  countdowns: ReturnType<typeof useCountdowns>
  setCountdownEditing: (value: import('@shared/calendar/countdown').CalendarCountdownDto | null) => void
  selectedEvents: readonly unknown[]
  clearEventSelection: () => void
  setBatchDialogOpen: (open: boolean) => void
  deleteSelectedEvents: () => Promise<void>
  app: ReturnType<typeof useCalendarApp>['app']
  search: CalendarSearchProps
  assistantDockOpen: boolean
  isMobile: boolean
  assistantPageContext: AssistantPageContext
  children?: ReactNode
}

export function CalendarSurfaceLayout(props: CalendarSurfaceLayoutProps) {
  const { wide, sidebar, drawerOpen, setDrawerOpen, meta, onSavePreferences, rangeLoading, rangeError, retryRange, rangeTruncated, syncError, setConnectionsOpen, assistantChrome, countdowns, setCountdownEditing, selectedEvents, clearEventSelection, setBatchDialogOpen, deleteSelectedEvents, app, search, assistantDockOpen, isMobile, assistantPageContext, children } = props
  return (
    <div className="relative flex h-full min-h-0 bg-[var(--bg-base)]">
      {wide
        ? sidebar
        : (
            <Drawer
              open={drawerOpen}
              onClose={() => setDrawerOpen(false)}
              side="left"
              width={300}
              bodyClassName="overflow-hidden p-0"
              ariaLabel={t('calendar.sidebar.title')}
            >
              {sidebar}
            </Drawer>
          )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {meta.preferences.travelMode
          && Intl.DateTimeFormat().resolvedOptions().timeZone !== meta.preferences.timeZone
          && (
            <div role="status" className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5">
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-secondary)]">
                {t('calendar.travel_mode.notice', {
                  device: Intl.DateTimeFormat().resolvedOptions().timeZone,
                  calendar: meta.preferences.timeZone,
                })}
              </span>
              <Button
                size="sm"
                onClick={() => {
                  void onSavePreferences({
                    ...meta.preferences,
                    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                  }).catch((error: unknown) => toastFailure(t('calendar.error.save_failed'), error))
                }}
              >
                {t('calendar.travel_mode.switch')}
              </Button>
            </div>
          )}

        {rangeLoading && (
          <div role="status" aria-live="polite" className="shrink-0">
            <span className="sr-only">{t('calendar.range.loading')}</span>
            <div aria-hidden="true" className="h-0.5 w-full animate-pulse bg-[var(--accent)]" />
          </div>
        )}

        {rangeError && (
          <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5">
            <AlertTriangle size={13} className="shrink-0 text-[var(--warning)]" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-secondary)]">{rangeError}</span>
            <Button size="sm" onClick={retryRange}>{t('common.retry')}</Button>
          </div>
        )}

        {rangeTruncated && (
          <div role="status" className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5">
            <AlertTriangle size={13} className="shrink-0 text-[var(--warning)]" aria-hidden="true" />
            <span className="min-w-0 flex-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('calendar.range.truncated')}</span>
          </div>
        )}

        {syncError && (
          <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5">
            <AlertTriangle size={13} className="shrink-0 text-[var(--warning)]" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-secondary)]">{syncError}</span>
            <Button size="sm" onClick={() => setConnectionsOpen(true)}>{t('calendar.sync.open_connections')}</Button>
          </div>
        )}

        {assistantChrome.view === 'month' && (
          <CountdownStrip
            items={countdowns.items}
            timeZone={meta.preferences.timeZone}
            onOpen={(id) => {
              const item = countdowns.items.find(row => row.id === id) ?? null
              if (item) setCountdownEditing(item)
            }}
          />
        )}

        {selectedEvents.length > 1 && (
          <div role="toolbar" aria-label={t('calendar.batch.title', { count: selectedEvents.length })} className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2">
            <span role="status" className="mr-auto text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {t('calendar.batch.title', { count: selectedEvents.length })}
            </span>
            <Button size="sm" variant="ghost" onClick={clearEventSelection}>{t('calendar.batch.clear')}</Button>
            <Button size="sm" variant="secondary" onClick={() => setBatchDialogOpen(true)}>{t('calendar.batch.edit')}</Button>
            <Button size="sm" variant="danger" onClick={() => { void deleteSelectedEvents() }}>{t('calendar.batch.delete')}</Button>
          </div>
        )}

        <div className="inkstone-calendar min-h-0 flex-1">
          <DayFlowCalendar calendar={app} search={search} sidebar={() => null} />
        </div>
      </div>

      {assistantDockOpen && !isMobile && (
        <AssistantDock surface="calendar" pageContext={assistantPageContext} />
      )}

      {!wide && !drawerOpen && (
        <div className="pointer-events-none absolute bottom-3 right-3 z-[var(--z-pop)]">
          <IconButton
            label={t('calendar.sidebar.open')}
            onClick={() => setDrawerOpen(true)}
            className="pointer-events-auto size-10 rounded-full border border-[var(--border-default)] bg-[var(--bg-raised)] shadow-[var(--shadow-pop)]"
          >
            <MenuIcon size={18} />
          </IconButton>
        </div>
      )}
      {children}
    </div>
  )
}
