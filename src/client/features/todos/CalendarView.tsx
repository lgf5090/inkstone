/**
 * The calendar: a month of bars and chips, and a week drawn against the clock.
 *
 * The month is a grid of days, but the thing being read is the *work*: a task that runs from Tuesday to
 * Thursday is one bar across three columns, not three unrelated titles. So each week row is its own
 * grid — cells underneath, a bar layer on top — and the lanes a row needs push its cells down.
 *
 * The week is the same tasks on an hour axis: all-day work in a strip at the top, timed work where it
 * falls, and the empty slots are real buttons so a press at 14:00 files a task at 14:00. Every surface
 * that shows a task can act on it: a chip opens the editor, a day opens its agenda, a drag moves the
 * due date, and a completed task leaves the view.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight } from 'lucide-react'
import { localDate, toLocalMinute } from '@shared/assistant-time'
import { type TodoTask } from '@shared/todos/model'
import { buildMonthGridCells, type MonthGridCell } from '../../components/calendar-grids'
import { Segmented } from '../../components/form'
import { LoadingBlock } from '../../components/feedback'
import { Button, IconButton } from '../../components/primitives'
import { api } from '../../lib/api'
import { cn } from '../../lib/cn'
import { useMediaQuery, useNow } from '../../lib/hooks'
import { t, useLocale } from '../../lib/i18n'
import { useAlmanac } from '../../lib/lunar/almanac-loader'
import { resolveDisplay, resolveWeekStart, useCalendarDisplayPrefs } from '../../lib/calendar-display-prefs'
import { addDaysKey, formatDateKey, narrowWeekdayLabels, weekOrdinal } from '../../lib/time'
import { useTodos } from './store'
import { FINE_POINTER_QUERY } from './TaskCard'

import { type CalendarZoom } from './calendar-layout'
import { DayAgenda } from './DayAgenda'

import type { CalendarMode, LoadState } from './calendar-view-model'
import { CALENDAR_LIMIT, WEEK_LENGTH, NOW_TICK_MS, shiftDays, shiftMonths, weekCells, monthTitle, pad2, mmClock } from './calendar-view-model'
import { MonthWeek, WeekTimeGrid } from './calendar-view-parts'
export function CalendarView() {
  const timezone = useTodos((state) => state.timezone)
  const lists = useTodos((state) => state.lists)
  const openEditor = useTodos((state) => state.openEditor)
  const editorOpen = useTodos((state) => state.editorOpen)
  const toggleTask = useTodos((state) => state.toggleTask)
  const updateTask = useTodos((state) => state.updateTask)
  const locale = useLocale()
  const wide = useMediaQuery('(min-width: 1024px)')
  const finePointer = useMediaQuery(FINE_POINTER_QUERY)
  const prefs = useCalendarDisplayPrefs()
  const weekStart = resolveWeekStart(prefs.weekStart, locale)
  const display = useMemo(() => resolveDisplay(prefs, locale), [prefs, locale])
  const almanac = useAlmanac(display.lunar || display.festivals)
  const weekdayLabels = useMemo(() => narrowWeekdayLabels(locale, weekStart), [locale, weekStart])

  const [mode, setMode] = useState<CalendarMode>('month')
  /**
   * The instant the "now" line is drawn at. A reading of the clock rather than a snapshot: a week
   * left open through the afternoon used to keep the line where it was when the view mounted, and a
   * line that does not move is worse than no line at all — it is a claim about the present that is
   * quietly an hour old. One tick a minute is finer than the line is drawn.
   */
  const now = useNow(NOW_TICK_MS)
  const todayKey = localDate(now, timezone)
  /**
   * How finely the week's hour axis is divided. A reading of the axis, not a setting: it is not
   * persisted and does not travel with the account, so switching a device cannot surprise the reader
   * with a week redrawn at a granularity they never chose here.
   */
  const [zoom, setZoom] = useState<CalendarZoom>('hour')
  const [anchor, setAnchor] = useState(() => new Date())
  const [tasks, setTasks] = useState<TodoTask[]>([])
  /** How many open rows match this window — read from the listing, bigger than `tasks` when the page is cut short. */
  const [total, setTotal] = useState(0)
  const [status, setStatus] = useState<LoadState>('loading')
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [agendaKey, setAgendaKey] = useState<string | null>(null)

  const monthCells = useMemo(
    () => buildMonthGridCells(anchor.getFullYear(), anchor.getMonth(), weekStart, todayKey),
    [anchor, weekStart, todayKey],
  )
  const week = useMemo(() => weekCells(anchor, weekStart, todayKey), [anchor, weekStart, todayKey])
  const cells = mode === 'month' ? monthCells : week
  const firstKey = cells[0]!.key
  const lastKey = cells[cells.length - 1]!.key
  const dueFrom = `${firstKey}T00:00`
  const dueTo = `${addDaysKey(lastKey, 1)}T00:00`

  const focusCells = useMemo(() => (mode === 'month' ? monthCells.filter((cell) => cell.inMonth) : week), [mode, monthCells, week])
  const defaultFocusKey = useMemo(
    () => focusCells.find((cell) => cell.today)?.key ?? focusCells[0]?.key ?? null,
    [focusCells],
  )
  const activeFocusKey = focusKey && cells.some((cell) => cell.key === focusKey) ? focusKey : defaultFocusKey

  const sequence = useRef(0)
  useEffect(() => {
    const id = ++sequence.current
    setStatus('loading')
    setError(null)
    api.todos.list({ view: 'open', dueFrom, dueTo, limit: CALENDAR_LIMIT })
      .then((page) => {
        if (id !== sequence.current) return
        setTasks(page.tasks)
        setTotal(page.total)
        setStatus('ready')
      })
      .catch((failure: unknown) => {
        if (id !== sequence.current) return
        setError(failure instanceof Error ? failure.message : String(failure))
        setStatus('error')
      })
  }, [dueFrom, dueTo, reloadToken])

  const editorWasOpen = useRef(false)
  useEffect(() => {
    if (editorWasOpen.current && !editorOpen) setReloadToken((token) => token + 1)
    editorWasOpen.current = editorOpen
  }, [editorOpen])

  const title = mode === 'month' ? monthTitle(anchor) : `${formatDateKey(week[0]!.key)} – ${formatDateKey(week[WEEK_LENGTH - 1]!.key)}`

  const move = (delta: number): void => {
    setAnchor((current) => (mode === 'month' ? shiftMonths(current, delta) : shiftDays(current, delta * WEEK_LENGTH)))
  }

  const goToday = useCallback((): void => {
    setAnchor(new Date())
    setFocusKey(todayKey)
  }, [todayKey])

  // `t` is the calendar's own shortcut: the container answers Escape and the views' letters, and a
  // page that scrolls a year at a time needs one key back to the day it is being read on.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key !== 't') return
      const target = event.target
      if (target instanceof HTMLElement && target.closest('input, textarea, [contenteditable="true"]')) return
      event.preventDefault()
      goToday()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [goToday])

  const onGridKeyDown = (event: ReactKeyboardEvent<Element>): void => {
    const step = event.key === 'ArrowLeft' ? -1
      : event.key === 'ArrowRight' ? 1
        : mode === 'month' && event.key === 'ArrowUp' ? -WEEK_LENGTH
          : mode === 'month' && event.key === 'ArrowDown' ? WEEK_LENGTH
            : 0
    if (!step) return
    const start = cells.findIndex((cell) => cell.key === activeFocusKey)
    const next = cells[Math.min(cells.length - 1, Math.max(0, (start < 0 ? 0 : start) + step))]
    if (!next) return
    event.preventDefault()
    setFocusKey(next.key)
    event.currentTarget.querySelector<HTMLElement>(`[data-calendar-day="${next.key}"]`)?.focus()
  }

  const retry = (): void => setReloadToken((token) => token + 1)
  const openDay = (key: string): void => setAgendaKey(key)
  /**
   * Opens the editor on a day, on one minute of it, or on a range the week's axis selected.
   *
   * A bare day and a lone minute are the two presses the axis has always answered; a range carries
   * both ends so the editor opens with the start already named rather than asking for it after.
   */
  const addOnDay = useCallback((key: string, startMinute?: number, endMinute?: number): void => {
    setAgendaKey(null)
    if (startMinute !== undefined && endMinute !== undefined) {
      openEditor({ startAt: `${key}T${mmClock(startMinute)}`, dueAt: `${key}T${mmClock(endMinute)}` })
      return
    }
    openEditor({ dueAt: startMinute === undefined ? key : `${key}T${mmClock(startMinute)}` })
  }, [openEditor])
  const openTask = (task: TodoTask): void => openEditor({ id: task.id })

  const completeTask = async (task: TodoTask): Promise<void> => {
    await toggleTask(task)
    setReloadToken((token) => token + 1)
  }

  /**
   * Moves a task to another day, keeping the clock time it already had.
   *
   * A drop on a day keeps "09:00" as 09:00 on the new day; a drop on an hour slot moves it to that hour;
   * a drop on the all-day strip clears the time. Each is the reader saying which of the three they meant.
   */
  const reschedule = async (taskId: string, dayKey: string, hour?: number | null): Promise<void> => {
    const task = tasks.find((entry) => entry.id === taskId)
    if (!task) return
    const original = task.dueAt === null ? null : toLocalMinute(task.dueAt, timezone)
    const clock = hour === null
      ? null
      : hour !== undefined
        ? `${pad2(hour)}:00`
        : original && !original.endsWith('T23:59') ? original.slice(11) : null
    const dueAt = clock === null ? dayKey : `${dayKey}T${clock}`
    const landed = await updateTask(task.id, { dueAt })
    if (landed) setReloadToken((token) => token + 1)
  }

  const weeks = useMemo(() => {
    const rows: MonthGridCell[][] = []
    for (let index = 0; index < monthCells.length; index += WEEK_LENGTH) rows.push(monthCells.slice(index, index + WEEK_LENGTH))
    return rows
  }, [monthCells])
  const showWeekNumbers = display.weekNumbers && wide

  const body = status === 'error'
    ? (
      <div role="alert" className="flex-1 px-4 py-10">
        <p className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{t('todo.calendar.error')}</p>
        {error && <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{error}</p>}
        <Button size="lg" className="mt-3 min-h-11" onClick={retry}>{t('common.retry')}</Button>
      </div>
    )
    : status === 'loading'
      ? <LoadingBlock />
      : (
        <div className="no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto">
          {/*
            The calendar reads its own window through `api.todos.list`, not the store's paged listing, so
            the shared `TodoPageFooter` (whose "load more" drives the store's page) cannot serve it here.
            When the route hands back fewer rows than the window matches, this is the honest signal — the
            rows past one page are simply not on the month, and a control that read them would ask a
            different question than the one the grid answers.
          */}
          {total > tasks.length && (
            <p
              role="status"
              data-calendar-truncated=""
              className="mx-3 mb-2 flex items-center gap-1.5 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40 px-3 py-2 text-[length:var(--text-12)] text-[var(--text-tertiary)] md:mx-5"
            >
              <CalendarDays size={13} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0">{t('todo.calendar.truncated', { count: CALENDAR_LIMIT })}</span>
            </p>
          )}
          {tasks.length === 0 && (
            <p className="mx-3 mb-2 flex items-center gap-1.5 rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-tertiary)] md:mx-5">
              <CalendarDays size={13} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0">{t('todo.empty.plan')} · {t('todo.empty.plan_hint')}</span>
            </p>
          )}
          {mode === 'month' ? (
            <div
              role="group"
              aria-label={`${t('todo.view.calendar')} · ${title}`}
              onKeyDown={onGridKeyDown}
              className="flex flex-col gap-[var(--sp-0-5)] px-2 pb-4 pt-1 md:px-4"
            >
              <div className={cn('grid gap-[var(--sp-0-5)]', showWeekNumbers ? 'grid-cols-[18px_repeat(7,minmax(0,1fr))]' : 'grid-cols-7')}>
                {showWeekNumbers && <span aria-hidden="true" />}
                {weekdayLabels.map((label, index) => (
                  <div key={index} className="flex items-center justify-center py-1 text-[length:var(--text-9)] font-medium uppercase tracking-[var(--tracking-label)] text-[var(--text-quaternary)]">
                    {label}
                  </div>
                ))}
              </div>
              {weeks.map((row) => (
                <div key={row[0]!.key} className={cn('grid gap-[var(--sp-0-5)]', showWeekNumbers ? 'grid-cols-[18px_repeat(7,minmax(0,1fr))]' : 'grid-cols-7')}>
                  {showWeekNumbers && (
                    <span aria-hidden="true" className="flex items-start justify-center pt-1 text-[length:var(--text-8-5)] tabular text-[var(--text-quaternary)]">
                      {weekOrdinal(row[0]!.date, weekStart).week}
                    </span>
                  )}
                  <div className="col-span-7">
                    <MonthWeek
                      cells={row}
                      tasks={tasks}
                      lists={lists}
                      timezone={timezone}
                      compact={!wide}
                      almanac={almanac}
                      display={display}
                      dragEnabled={finePointer}
                      onOpenDay={openDay}
                      onAdd={(key) => addOnDay(key)}
                      onOpenTask={openTask}
                      onReschedule={(id, key) => { void reschedule(id, key) }}
                      focusKey={activeFocusKey}
                      onFocus={setFocusKey}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <WeekTimeGrid
              week={week}
              tasks={tasks}
              lists={lists}
              timezone={timezone}
              todayKey={todayKey}
              now={now}
              dragEnabled={finePointer}
              zoom={zoom}
              onOpenDay={openDay}
              onAdd={addOnDay}
              onOpenTask={openTask}
              onReschedule={(id, key, hour) => { void reschedule(id, key, hour) }}
            />
          )}
        </div>
      )

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-todo-calendar={mode}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 pb-2 pt-3 md:px-5">
        <h2 className="min-w-0 truncate text-[length:var(--text-15)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]">{title}</h2>
        {/* The control row takes a line of its own below `md` and scrolls sideways rather than being
            clipped by the frame's `overflow-hidden`: a 360px window has no room for two segmented
            controls, "today" and three 44px buttons beside a month name, and a control painted past
            the edge is a control that cannot be pressed. From `md` up it sits back beside the title,
            where it has always fitted. */}
        <div data-calendar-controls="" className="no-scrollbar -mx-1 flex w-full min-w-0 items-center gap-1.5 overflow-x-auto px-1 md:mx-0 md:w-auto md:overflow-visible md:px-0">
          <Segmented
            value={mode}
            onChange={setMode}
            size="md"
            className="shrink-0"
            label={t('todo.view.calendar')}
            options={[
              { value: 'month', label: t('preview.kanban_calendar_month') },
              { value: 'week', label: t('preview.kanban_calendar_week') },
            ]}
          />
          {mode === 'week' && (
            <Segmented
              value={zoom}
              onChange={setZoom}
              size="md"
              className="shrink-0"
              label={t('todo.calendar.zoom')}
              options={[
                { value: 'hour', label: t('todo.calendar.zoom_hour') },
                { value: 'half', label: t('todo.calendar.zoom_half') },
              ]}
            />
          )}
          <Button variant="secondary" className="shrink-0" onClick={goToday}>{t('preview.kanban_today')}</Button>
          <IconButton label={t('todo.calendar.previous')} size="sm" className="size-11 shrink-0 md:size-7" onClick={() => move(-1)}>
            <ChevronLeft size={15} />
          </IconButton>
          <IconButton label={t('todo.calendar.next')} size="sm" className="size-11 shrink-0 md:size-7" onClick={() => move(1)}>
            <ChevronRight size={15} />
          </IconButton>
          <IconButton label={t('todo.action.new_task')} size="sm" className="size-11 shrink-0 md:size-7" onClick={() => addOnDay(todayKey)}>
            <CalendarPlus size={15} />
          </IconButton>
        </div>
      </div>
      {mode === 'week' && (
        <p className="shrink-0 px-3 pb-1.5 text-[length:var(--text-9)] text-[var(--text-quaternary)] md:px-5">{t('todo.calendar.drag_hint')}</p>
      )}
      {body}
      <DayAgenda
        open={agendaKey !== null}
        dayKey={agendaKey}
        tasks={tasks}
        lists={lists}
        timezone={timezone}
        wide={wide}
        onClose={() => setAgendaKey(null)}
        onOpenTask={openTask}
        onToggle={(task) => { void completeTask(task) }}
        onAdd={(key) => addOnDay(key)}
      />
    </div>
  )
}

