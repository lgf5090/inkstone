/** Calendar surface helpers: view conversion, collapsed storage and DayFlow configuration. */
import '@dayflow/core/dist/styles.components.css'
import '@dayflow/plugin-sidebar/dist/styles.components.css'
import './calendar.css'
import { useEffect, useState } from 'react'
import { ViewType, createAgendaView, createDayView, createMonthView, createWeekView, createYearView, type CalendarAppConfig, type CalendarCallbacks, type CalendarPlugin, type CalendarType, type CalendarView } from '@dayflow/react'
import { createDragPlugin } from '@dayflow/plugin-drag'
import { createKeyboardShortcutsPlugin, type KeyboardShortcutsService } from '@dayflow/plugin-keyboard-shortcuts'
import { createLocalizationPlugin, zh } from '@dayflow/plugin-localization'
import { createSidebarPlugin } from '@dayflow/plugin-sidebar'
import type { CalendarEventDto, CalendarMetaDto, CalendarPreferences, CalendarRangeRevisionDto } from '@shared/calendar/model'
import type { AppLocale } from '@shared/types'
import type { MessageKey } from '@shared/locales/en-US'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { calendarOverlayOpen, calendarShortcutsBlocked } from './keyboard-scope'
import { CalendarEditHistory } from './history'
import { calendarViewType } from './useCalendarNavigation'
import { MONTH_EVENT_HEIGHT, canMutateEvent, eventCalendarIds, FULL_DAY_HOURS, toCalendarType, toDayFlowEvent } from './model'
import { toastFailure } from './calendar-notifications'
export const COLLAPSED_STORAGE_KEY = 'inkstone:calendar:sidebar-collapsed'

/** The calendar's own view names, so the assistant reads the same word the toolbar shows. */
export const ASSISTANT_VIEW_KEYS: Record<string, MessageKey> = {
  day: 'calendar.view.day',
  week: 'calendar.view.week',
  month: 'calendar.view.month',
  year: 'calendar.view.year',
  agenda: 'calendar.view.agenda',
}

export interface CalendarSurfaceProps {
  meta: CalendarMetaDto
  initialEvents: CalendarEventDto[]
  initialOccurrences: CalendarEventDto[]
  initialTruncated?: boolean
  initialRecurrenceTruncated?: boolean
  /** The fingerprint the app shell's first read carried; null when that answer had none. */
  initialRevision?: CalendarRangeRevisionDto | null
  initialCached?: boolean
  initialRange: { from: number; to: number }
  onRefreshMeta: () => Promise<CalendarMetaDto>
  onSavePreferences: (next: CalendarPreferences) => Promise<void>
}

export interface SurfaceActions {
  onCalendarCreate?: (calendar: CalendarType) => void | Promise<void>
  onCalendarUpdate?: (calendar: CalendarType) => void
  onCalendarDelete?: (calendarId: string) => void | Promise<void>
  onCalendarReorder?: (fromIndex: number, toIndex: number) => void
  /** A double-click on an empty grid cell; the date is the cell the reader pointed at. */
  onGridDoubleClick?: (date: Date) => void
  onPrint?: () => void
}

export function toViews(
  preferences: CalendarPreferences,
  onGridDoubleClick: (date: Date) => void,
): CalendarView[] {
  const secondary = preferences.secondaryTimeZone ?? undefined
  const weekStart = preferences.weekStart
  return [
    createDayView({
      hourHeight: preferences.dayHourHeight,
      timeFormat: preferences.timeFormat,
      showHalfHourLines: preferences.showHalfHourLines,
      secondaryTimeZone: secondary,
      showAllDay: true,
      scrollToCurrentTime: true,
      showEventDots: preferences.showEventDots,
      // The runtime day view reads this callback even though its declaration omits it.
      gridDateDoubleClick: onGridDoubleClick,
      ...FULL_DAY_HOURS,
    } as Parameters<typeof createDayView>[0] & { gridDateDoubleClick: (date: Date) => void }),
    createWeekView({
      hourHeight: preferences.dayHourHeight,
      timeFormat: preferences.timeFormat,
      showHalfHourLines: preferences.showHalfHourLines,
      showAllDay: true,
      startOfWeek: weekStart,
      scrollToCurrentTime: true,
      secondaryTimeZone: secondary,
      showEventDots: preferences.showEventDots,
      gridDateDoubleClick: onGridDoubleClick,
      ...FULL_DAY_HOURS,
    }),
    createMonthView({
      startOfWeek: weekStart,
      // The library's own week number is drawn inside the first cell of every row, where it collides
      // with the lunar line; the reader's switch now draws a gutter column instead, in our chrome.
      showWeekNumbers: false,
      showMonthIndicator: true,
      snapToMonth: preferences.snapToMonth,
      scroll: { disabled: !preferences.monthScroll },
      eventHeight: MONTH_EVENT_HEIGHT,
      showEventDots: preferences.showEventDots,
      gridDateDoubleClick: onGridDoubleClick,
    }),
    createYearView({
      startOfWeek: weekStart,
      mode: preferences.yearViewMode,
      showTimedEventsInYearView: preferences.yearShowTimedEvents,
      gridHeatmapLevels: preferences.yearHeatmapLevels,
      showEventDots: preferences.showEventDots,
      gridDateDoubleClick: onGridDoubleClick,
    }),
    createAgendaView({
      daysToShow: preferences.agendaDays,
      showEmptyDays: preferences.agendaShowEmptyDays,
      timeFormat: preferences.timeFormat,
    }),
  ]
}

export function defaultCalendarId(meta: CalendarMetaDto): string | undefined {
  return meta.calendars.find(calendar => calendar.isDefault)?.id ?? meta.calendars[0]?.id
}

export function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_STORAGE_KEY) === '1'
  } catch {
    // A browser that refuses storage gets the expanded sidebar; the choice is a convenience.
    return false
  }
}

export function writeCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0')
  } catch {
    // Same as above: the sidebar still collapses for this visit.
  }
}

export function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof window === 'undefined' || window.matchMedia('(min-width: 768px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(min-width: 768px)')
    const update = (): void => setWide(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return wide
}

export const KEYBOARD_CLEANUP = Symbol.for('inkstone.calendar.keyboard.cleanup')

export function singleInstanceKeyboardPlugin(
  config: Parameters<typeof createKeyboardShortcutsPlugin>[0],
): CalendarPlugin {
  const plugin = createKeyboardShortcutsPlugin(config)
  return {
    ...plugin,
    install(app) {
      const holder = globalThis as unknown as Record<PropertyKey, unknown>
      const previous = holder[KEYBOARD_CLEANUP]
      if (typeof previous === 'function') previous()
      const cleanup = plugin.install(app)
      const shortcuts = plugin.api as KeyboardShortcutsService | undefined
      const sync = (event?: KeyboardEvent): void => {
        const blocked = calendarShortcutsBlocked(document.activeElement, calendarOverlayOpen())
        if (blocked) shortcuts?.disable()
        else shortcuts?.enable()
        if (event?.key === 'Tab' && !blocked) event.stopImmediatePropagation()
      }
      const onKeyDown = (event: KeyboardEvent): void => sync(event)
      const onFocus = (): void => sync()
      window.addEventListener('keydown', onKeyDown, true)
      document.addEventListener('focusin', onFocus, true)
      holder[KEYBOARD_CLEANUP] = typeof cleanup === 'function' ? cleanup : null
      return () => {
        window.removeEventListener('keydown', onKeyDown, true)
        document.removeEventListener('focusin', onFocus, true)
        if (holder[KEYBOARD_CLEANUP] === cleanup) holder[KEYBOARD_CLEANUP] = null
        if (typeof cleanup === 'function') cleanup()
      }
    },
  }
}

export function buildConfig(input: {
  meta: CalendarMetaDto
  initialEvents: CalendarEventDto[]
  preferences: CalendarPreferences
  locale: AppLocale
  mode: 'light' | 'dark'
  history: CalendarEditHistory
  actions: { current: SurfaceActions }
  initialView?: CalendarPreferences['defaultView'] | null
  initialDate?: Date | null
}): CalendarAppConfig {
  const { meta, initialEvents, preferences, locale, mode, history, actions, initialView, initialDate } = input
  const timeZone = preferences.timeZone
  const callbacks: CalendarCallbacks = {
    onCalendarCreate: calendar => actions.current.onCalendarCreate?.(calendar),
    onCalendarUpdate: calendar => actions.current.onCalendarUpdate?.(calendar),
    onCalendarDelete: calendarId => actions.current.onCalendarDelete?.(calendarId),
    onCalendarReorder: (from, to) => actions.current.onCalendarReorder?.(from, to),
  }
  return {
    views: toViews(preferences, date => actions.current.onGridDoubleClick?.(date)),
    plugins: [
      createDragPlugin({
        enableDrag: true,
        enableResize: true,
        enableCreate: true,
        enableAllDayCreate: true,
        supportedViews: [ViewType.DAY, ViewType.WEEK, ViewType.MONTH, ViewType.YEAR],
      }),
      singleInstanceKeyboardPlugin({
        enabled: true,
        callbacks: {
          undo: app => {
            if (!history.undo(app)) useUi.getState().toast({ title: t('calendar.history.empty') })
          },
          redo: app => {
            if (!history.redo(app)) useUi.getState().toast({ title: t('calendar.history.empty') })
          },
          delete: async (app, event) => {
            if (!event) return
            const calendarIds = eventCalendarIds(event)
            if (calendarIds.length > 0 && !canMutateEvent(calendarIds, id => app.canMutateFromUI(id))) {
              useUi.getState().toast({ title: t('calendar.event.delete_read_only'), tone: 'warning' })
              return
            }
            try {
              await app.deleteEvent(event.id)
            } catch (error) {
              toastFailure(t('calendar.event.delete_failed'), error)
            }
          },
          print: () => actions.current.onPrint?.(),
        },
      }),
      createLocalizationPlugin({ locales: [zh] }),
      // The bridge is installed for the header's reference quick-create behavior; the default
      // Preact sidebar is overridden below, so its client-side subscription UI never mounts.
      createSidebarPlugin({ width: '0px', miniWidth: '0px', initialCollapsed: true, componentsOrder: [] }),
    ],
    events: initialEvents.map(event => toDayFlowEvent(event, timeZone)),
    defaultView: calendarViewType(initialView ?? preferences.defaultView),
    initialDate: initialDate ?? new Date(),
    switcherMode: 'buttons',
    calendars: meta.calendars.map(toCalendarType),
    defaultCalendar: defaultCalendarId(meta),
    theme: { mode },
    locale,
    timeZone,
    timeFormat: preferences.timeFormat,
    calendarSystem: preferences.calendarSystem,
    useEventDetailDialog: preferences.eventDetailDialog,
    enableTasks: preferences.enableTasks,
    eventDetailTrigger: preferences.eventDetailTrigger,
    useCalendarHeader: true,
    callbacks,
  }
}
