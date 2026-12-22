import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { localDate, toLocalMinute } from '@shared/assistant-time'
import { type TaskList, type TodoTask } from '@shared/todos/model'
import { type MonthGridCell } from '../../components/calendar-grids'

import { cn } from '../../lib/cn'

import { localeTag, t } from '../../lib/i18n'
import { type AlmanacApi } from '../../lib/lunar/almanac-loader'
import { type CalendarDisplayView } from '../../lib/calendar-display-prefs'
import { formatDateKey } from '../../lib/time'

import { isTodoTaskDrag, readTodoTaskDropIds } from './TaskCard'
import { taskColorOf } from './task-face'
import {
  allDayTasksForDay,
  dayChips,
  spansForWeek,
  timeBlocksForDay,
  HOUR_H,
  minuteForSlot,
  minuteFromPointer,
  selectionFromDrag,
  slotCountFor,
  slotHeightFor,
  type CalendarZoom,
  type SpanBar,
} from './calendar-layout'

import type { DragState, WeekDayCell } from './calendar-view-model'
import { TITLES_PER_DAY, DAY_HEADER_H, LANE_H, HOURS, DRAG_SLOP_PX, dayLabel, pad2, mmClock, timeOf, startTaskDrag } from './calendar-view-model'

/** A chip is one task on one day; a bar is one task across several. Both open the task. */
export function TaskChip({ task, rows, color, time, dragEnabled, onOpen }: {
  task: TodoTask
  rows: readonly TodoTask[]
  color: string
  time: string | null
  dragEnabled: boolean
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      draggable={dragEnabled ? true : undefined}
      onDragStart={(event) => startTaskDrag(event, task.id, rows)}
      onClick={onOpen}
      title={task.title}
      className="flex w-full min-w-0 items-center gap-1 rounded-[var(--r-xs)] px-0.5 py-px text-left transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
    >
      <span className="h-2.5 w-[3px] shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
      {time && <span className="shrink-0 tabular text-[length:var(--text-9)] text-[var(--text-quaternary)]">{time}</span>}
      <span className="truncate text-[length:var(--text-10-5)] leading-tight text-[var(--text-secondary)]">{task.title}</span>
    </button>
  )
}

/** The bar a task covering several days draws across one week's columns. */
export function SpanRow({ bar, rows, color, weekStart, weekEnd, timezone, dragEnabled, onOpen }: {
  bar: SpanBar
  rows: readonly TodoTask[]
  color: string
  weekStart: string
  weekEnd: string
  timezone: string
  dragEnabled: boolean
  onOpen: () => void
}) {
  const start = bar.task.startAt != null ? localDate(bar.task.startAt, timezone) : null
  const end = bar.task.dueAt != null
    ? bar.task.dueAllDay && bar.task.dueOn ? bar.task.dueOn : localDate(bar.task.dueAt, timezone)
    : null
  // The rounded ends are the ends of the task, not of the week: a bar that continues past Sunday is
  // cut flat on that side so it reads as continuing.
  const openLeft = start !== null && start < weekStart
  const openRight = end !== null && end > weekEnd
  return (
    <button
      type="button"
      draggable={dragEnabled ? true : undefined}
      onDragStart={(event) => startTaskDrag(event, bar.task.id, rows)}
      onClick={onOpen}
      title={bar.task.title}
      data-calendar-span={bar.task.id}
      style={{ gridColumn: `${bar.startCol + 1} / ${bar.endCol + 2}`, gridRow: `${bar.lane + 1}` }}
      className={cn(
        'pointer-events-auto relative isolate mx-0.5 flex h-4 min-w-0 items-center gap-1 px-1 text-left text-[length:var(--text-10)] leading-none',
        'text-[var(--text-primary)] transition-colors hover:brightness-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]',
        openLeft ? 'rounded-l-none' : 'rounded-l-[var(--r-xs)]',
        openRight ? 'rounded-r-none' : 'rounded-r-[var(--r-xs)]',
      )}
    >
      <span
        className="absolute inset-0 rounded-[inherit]"
        style={{ backgroundColor: `color-mix(in oklab, ${color} 18%, var(--bg-surface))` }}
        aria-hidden="true"
      />
      {/* One step above the tint inside this bar's own stacking context — a local layer, not a tier
          of the app's scale. */}
      <span className="relative z-[var(--z-sticky)] size-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
      <span className="relative z-[var(--z-sticky)] truncate">{bar.task.title}</span>
    </button>
  )
}

/**
 * One week of the month: cells, and the bars that cross them.
 *
 * The bars live in their own grid laid over the cells, sharing the same columns and gap, so a bar that
 * names columns 1–3 lands exactly on those three days without any pixel arithmetic.
 */
export function MonthWeek({ cells, tasks, lists, timezone, compact, almanac, display, dragEnabled, onOpenDay, onAdd, onOpenTask, onReschedule, focusKey, onFocus }: {
  cells: readonly MonthGridCell[]
  tasks: readonly TodoTask[]
  lists: readonly TaskList[]
  timezone: string
  compact: boolean
  almanac: AlmanacApi | null
  display: CalendarDisplayView
  dragEnabled: boolean
  onOpenDay: (key: string) => void
  onAdd: (key: string) => void
  onOpenTask: (task: TodoTask) => void
  onReschedule: (taskId: string, dayKey: string) => void
  focusKey: string | null
  onFocus: (key: string) => void
}) {
  const [dropKey, setDropKey] = useState<string | null>(null)
  const weekKeys = useMemo(() => cells.map((cell) => cell.key), [cells])
  const spans = useMemo(() => spansForWeek(tasks, weekKeys, timezone), [tasks, weekKeys, timezone])
  const lanes = spans.reduce((max, bar) => Math.max(max, bar.lane + 1), 0)
  /** How many bars start on each column, so a day's spoken count includes them. */
  const spanStarts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const bar of spans) {
      const key = weekKeys[bar.startCol]
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }, [spans, weekKeys])

  return (
    <div className="relative">
      <div className="grid grid-cols-7 gap-[var(--sp-0-5)]">
        {cells.map((cell) => {
          const chips = dayChips(tasks, cell.key, timezone)
          const shown = chips.slice(0, TITLES_PER_DAY)
          const hidden = chips.length - shown.length
          const almanacDay = cell.inMonth ? almanac?.almanacOf(cell.date) ?? null : null
          const named = display.festivals ? almanacDay?.highlight ?? null : null
          const almanacText = named ? almanacDay?.highlightShort ?? named : display.lunar ? almanacDay?.short ?? null : null
          const weekend = display.weekendTint && cell.inMonth && chips.length === 0
            && (cell.date.getDay() === 0 || cell.date.getDay() === 6)
          if (!cell.inMonth && !display.showAdjacentDays) {
            return <span key={cell.key} aria-hidden="true" className="min-h-[64px] w-full rounded-[var(--r-md)] bg-[var(--bg-sunken)]/40 md:min-h-[104px]" />
          }
          return (
            <div
              key={cell.key}
              data-calendar-cell={cell.key}
              onDragOver={(event) => {
                if (!isTodoTaskDrag(event)) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                setDropKey(cell.key)
              }}
              onDragLeave={(event) => {
                const next = event.relatedTarget
                if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
                  setDropKey((current) => (current === cell.key ? null : current))
                }
              }}
              onDrop={(event) => {
                if (!isTodoTaskDrag(event)) return
                event.preventDefault()
                setDropKey(null)
                const draggedIds = readTodoTaskDropIds(event)
                for (const draggedId of draggedIds) onReschedule(draggedId, cell.key)
              }}
              className={cn(
                'group relative flex min-w-0 flex-col gap-0.5 rounded-[var(--r-md)] border p-1',
                cell.inMonth
                  ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                  : 'border-transparent bg-[var(--bg-sunken)]/60',
                weekend && 'bg-[var(--bg-sunken)]',
                cell.today && 'ring-1 ring-inset ring-[var(--accent)]',
                dropKey === cell.key && 'border-[var(--accent)] ring-1 ring-[var(--accent)]',
                compact ? 'min-h-[64px]' : 'min-h-[104px]',
              )}
              style={{ paddingTop: DAY_HEADER_H + lanes * LANE_H }}
            >
              <button
                type="button"
                data-calendar-day={cell.key}
                tabIndex={cell.key === focusKey ? 0 : -1}
                aria-label={dayLabel(cell.key, chips.length + (spanStarts.get(cell.key) ?? 0))}
                onClick={() => onOpenDay(cell.key)}
                onFocus={() => onFocus(cell.key)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  onOpenDay(cell.key)
                }}
                className={cn(
                  'absolute inset-x-1 top-1 flex min-w-0 items-center gap-1 rounded-[var(--r-xs)] px-0.5 text-left',
                  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]',
                  cell.inMonth ? 'text-[var(--text-primary)]' : 'text-[var(--text-quaternary)]',
                )}
              >
                <span className={cn(
                  'flex size-5 shrink-0 items-center justify-center rounded-full tabular text-[length:var(--text-11)]',
                  cell.today ? 'bg-[var(--accent)] font-semibold text-[var(--accent-contrast)]' : 'text-[var(--text-secondary)]',
                )}>{cell.day}</span>
                {almanacText && (
                  <span className={cn('min-w-0 truncate text-[length:var(--text-8-5)] leading-tight', named ? 'text-[var(--accent)]' : 'text-[var(--text-quaternary)]')}>
                    {almanacText}
                  </span>
                )}
              </button>
              {cell.inMonth && (
                <button
                  type="button"
                  aria-label={t('todo.calendar.add_on_day_aria', { date: formatDateKey(cell.key) })}
                  onClick={() => onAdd(cell.key)}
                  /* A finger has no hover, so below `md` the plus is drawn rather than revealed — and
                     at a thumb's size rather than a mouse's. The pseudo-element widens the target to
                     44px without growing the glyph past the 26px date row it sits in. */
                  className="absolute right-1 top-1 flex size-9 items-center justify-center rounded-[var(--r-xs)] text-[var(--text-quaternary)] before:absolute before:-inset-1 before:content-[''] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] md:size-5 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                >
                  <Plus size={11} />
                </button>
              )}
              {compact ? (
                chips.length > 0 && (
                  <span className="mt-auto flex w-full min-w-0 items-center gap-0.5 pt-1">
                    {chips.slice(0, 3).map((task) => (
                      <span key={task.id} className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: taskColorOf(task, lists) }} aria-hidden="true" />
                    ))}
                    {chips.length > 3 && <span className="text-[length:var(--text-8-5)] leading-none text-[var(--text-quaternary)]">+{chips.length - 3}</span>}
                  </span>
                )
              ) : (
                <>
                  {shown.map((task) => (
                    <TaskChip
                      key={task.id}
                      task={task}
                      rows={tasks}
                      color={taskColorOf(task, lists)}
                      time={timeOf(task, timezone)}
                      dragEnabled={dragEnabled}
                      onOpen={() => onOpenTask(task)}
                    />
                  ))}
                  {hidden > 0 && (
                    <button
                      type="button"
                      onClick={() => onOpenDay(cell.key)}
                      className="px-0.5 text-left text-[length:var(--text-9)] leading-tight text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                    >
                      +{hidden}
                    </button>
                  )}
                </>
              )}
            </div>
          )
        })}
      </div>
      {spans.length > 0 && (
        <div
          className="pointer-events-none absolute inset-x-0 grid grid-cols-7 gap-[var(--sp-0-5)]"
          style={{ top: DAY_HEADER_H, gridAutoRows: `${LANE_H}px` }}
        >
          {spans.map((bar) => (
            <SpanRow
              key={bar.task.id}
              bar={bar}
              rows={tasks}
              color={taskColorOf(bar.task, lists)}
              weekStart={weekKeys[0]!}
              weekEnd={weekKeys[weekKeys.length - 1]!}
              timezone={timezone}
              dragEnabled={dragEnabled}
              onOpen={() => onOpenTask(bar.task)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * The week, drawn against the clock.
 *
 * The all-day strip is a row of its own, because a task with no time is not "at 00:00" — it is due that
 * day. Below it, every slot is a real button, so a press on the 14:00 slot of Thursday files a task at
 * 14:00 rather than asking the reader to type the time afterwards. The slots divide the same 24 hours
 * either by the hour or by the half, which is a reading preference and not a second calendar.
 */
export function WeekTimeGrid({ week, tasks, lists, timezone, todayKey, now, dragEnabled, zoom, onOpenDay, onAdd, onOpenTask, onReschedule }: {
  week: readonly WeekDayCell[]
  tasks: readonly TodoTask[]
  lists: readonly TaskList[]
  timezone: string
  todayKey: string
  now: number
  dragEnabled: boolean
  zoom: CalendarZoom
  onOpenDay: (key: string) => void
  /** A slot press names one minute; a box-select names the range it drew. */
  onAdd: (key: string, startMinute?: number, endMinute?: number) => void
  onOpenTask: (task: TodoTask) => void
  /** `null` makes the task all-day; a number lands it at that hour. */
  onReschedule: (taskId: string, dayKey: string, hour: number | null) => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [dropKey, setDropKey] = useState<string | null>(null)
  /** The box-select being drawn, or null when the pointer is only passing through. */
  const [drag, setDrag] = useState<DragState | null>(null)
  /**
   * Set when a box-select has just created a task, so the click that follows the same press — the
   * pointer went down and came up inside one slot — does not create a second one at that slot.
   * A ref because nothing renders on it: it is cleared by the next press, which every click in
   * this column is preceded by.
   */
  const suppressClick = useRef(false)
  // The working day is where a calendar should open; midnight is a scroll away in both directions.
  // `scrollTo` is absent in jsdom, where this is a render rather than a layout.
  useEffect(() => {
    scroller.current?.scrollTo?.({ top: 7 * HOUR_H })
  }, [])
  /**
   * The drag listens on the window rather than on the column it started in, so a selection survives
   * a pointer that wanders off that column while it is down — the column stays where the range is
   * measured, which is also what keeps a drag from ever creating across two days.
   */
  useEffect(() => {
    if (!drag) return
    const finish = (clientY: number): void => {
      const minute = minuteFromPointer(clientY - drag.top, drag.height)
      const selection = Math.abs(clientY - drag.fromY) >= DRAG_SLOP_PX
        ? selectionFromDrag({ zoom, fromMinute: drag.fromMinute, toMinute: minute })
        : null
      // A press that never travelled is a click on the slot under it, and that slot's own button
      // answers it; creating here as well would file the task twice.
      if (selection) {
        suppressClick.current = true
        onAdd(drag.dayKey, selection.startMinute, selection.endMinute)
      }
      setDrag(null)
    }
    const onMove = (event: PointerEvent): void => {
      setDrag((current) => (current
        ? { ...current, toMinute: minuteFromPointer(event.clientY - current.top, current.height) }
        : current))
    }
    const onUp = (event: PointerEvent): void => finish(event.clientY)
    const onCancel = (): void => setDrag(null)
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // The press that armed the drag still ends in a click on its slot, so cancelling the
      // selection has to swallow that click too — otherwise Esc cancels the range and files the
      // task the slot's own button would have created on a plain press.
      suppressClick.current = true
      setDrag(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey)
    }
  }, [drag, zoom, onAdd])
  const nowMinute = useMemo(() => {
    const minute = toLocalMinute(now, timezone)
    const [hour, min] = minute.slice(11).split(':').map(Number)
    return (hour ?? 0) * 60 + (min ?? 0)
  }, [now, timezone])

  return (
    // The three bands of the week — the day row, the all-day strip and the hour axis — share one
    // column template, so they have to scroll sideways together or a drop on Thursday would land on
    // Friday. One scroller around all three, and a floor under each band's width: seven columns
    // sharing 360px leaves about 45px per day once the hour gutter is taken, which is narrower than
    // the time and the title a block has to hold. 560px is that floor (80px per day) rather than a
    // width — a wider window still gets the whole row.
    <div data-calendar-week="" className="no-scrollbar flex min-h-0 flex-1 flex-col overflow-x-auto">
      <div className="grid min-w-[560px] shrink-0 grid-cols-[40px_repeat(7,minmax(0,1fr))] border-b border-[var(--border-subtle)]">
        <span aria-hidden="true" />
        {week.map((day) => (
          <button
            key={day.key}
            type="button"
            data-calendar-day={day.key}
            onClick={() => onOpenDay(day.key)}
            className="flex min-w-0 flex-col items-center gap-0.5 py-1 hover:bg-[var(--bg-hover)]"
          >
            <span className="text-[length:var(--text-9)] uppercase text-[var(--text-quaternary)]">
              {new Intl.DateTimeFormat(localeTag(), { weekday: 'short' }).format(day.date)}
            </span>
            <span className={cn(
              'flex size-6 items-center justify-center rounded-full tabular text-[length:var(--text-12)]',
              day.today ? 'bg-[var(--accent)] font-semibold text-[var(--accent-contrast)]' : 'text-[var(--text-secondary)]',
            )}>{day.day}</span>
          </button>
        ))}
      </div>
      <div className="grid min-w-[560px] shrink-0 grid-cols-[40px_repeat(7,minmax(0,1fr))] border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)]/40">
        <span className="py-1 pr-1 text-right text-[length:var(--text-8-5)] text-[var(--text-quaternary)]">{t('todo.calendar.all_day')}</span>
        {week.map((day) => {
          const allDay = allDayTasksForDay(tasks, day.key, timezone)
          return (
            <div
              key={day.key}
              className={cn('flex min-h-9 min-w-0 flex-col gap-0.5 border-l border-[var(--border-subtle)] p-0.5', dropKey === day.key && 'bg-[var(--accent-soft)]')}
              onDragOver={(event) => {
                if (!isTodoTaskDrag(event)) return
                event.preventDefault()
                setDropKey(day.key)
              }}
              onDragLeave={() => setDropKey((current) => (current === day.key ? null : current))}
              onDrop={(event) => {
                if (!isTodoTaskDrag(event)) return
                event.preventDefault()
                setDropKey(null)
                const draggedIds = readTodoTaskDropIds(event)
                for (const draggedId of draggedIds) onReschedule(draggedId, day.key, null)
              }}
            >
              {allDay.slice(0, 3).map((task) => (
                <button
                  key={task.id}
                  type="button"
                  draggable={dragEnabled ? true : undefined}
                  onDragStart={(event) => startTaskDrag(event, task.id, tasks)}
                  onClick={() => onOpenTask(task)}
                  className="flex min-w-0 items-center gap-1 rounded-[var(--r-xs)] px-1 py-0.5 text-left text-[length:var(--text-10)] hover:bg-[var(--bg-hover)]"
                  style={{ backgroundColor: `color-mix(in oklab, ${taskColorOf(task, lists)} 14%, transparent)` }}
                >
                  <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: taskColorOf(task, lists) }} aria-hidden="true" />
                  <span className="truncate text-[var(--text-secondary)]">{task.title}</span>
                </button>
              ))}
              {allDay.length > 3 && (
                <button type="button" onClick={() => onOpenDay(day.key)} className="px-1 text-left text-[length:var(--text-9)] text-[var(--text-tertiary)]">
                  +{allDay.length - 3}
                </button>
              )}
            </div>
          )
        })}
      </div>
      <div ref={scroller} className="no-scrollbar min-h-0 min-w-[560px] flex-1 overflow-y-auto">
        <div
          className="grid grid-cols-[40px_repeat(7,minmax(0,1fr))]"
          style={{ height: 24 * HOUR_H, '--slot-h': `${slotHeightFor(zoom)}px` } as React.CSSProperties}
        >
          <div aria-hidden="true">
            {HOURS.map((hour) => (
              <div key={hour} className="relative h-11 pr-1 text-right text-[length:var(--text-9)] tabular text-[var(--text-quaternary)]">
                <span className="absolute -top-1 right-1">{hour === 0 ? '' : `${pad2(hour)}:00`}</span>
              </div>
            ))}
          </div>
          {week.map((day) => {
            const blocks = timeBlocksForDay(tasks, day.key, timezone)
            const lanes = blocks.reduce((max, block) => Math.max(max, block.lane + 1), 1)
            /**
             * Arms a box-select on the column.
             *
             * The slots tile the column, so the press itself cannot tell a drag from a click — the
             * pointer's travel does. A press on a task block is left alone: that block carries its
             * own HTML5 drag to move the task, and one press must not answer to both.
             */
            const startDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
              if (!dragEnabled || event.button !== 0) return
              const target = event.target
              if (target instanceof Element && target.closest('[data-calendar-block]')) return
              const rect = event.currentTarget.getBoundingClientRect()
              const minute = minuteFromPointer(event.clientY - rect.top, rect.height)
              suppressClick.current = false
              setDrag({ dayKey: day.key, fromMinute: minute, toMinute: minute, fromY: event.clientY, top: rect.top, height: rect.height })
            }
            return (
              <div
                key={day.key}
                className="relative isolate border-l border-[var(--border-subtle)]"
                onPointerDown={startDrag}
                onDragOver={(event) => {
                  if (!isTodoTaskDrag(event)) return
                  event.preventDefault()
                  setDropKey(day.key)
                }}
                onDragLeave={() => setDropKey((current) => (current === day.key ? null : current))}
                onDrop={(event) => {
                  if (!isTodoTaskDrag(event)) return
                  event.preventDefault()
                  const rect = event.currentTarget.getBoundingClientRect()
                  const hour = Math.max(0, Math.min(23, Math.floor(((event.clientY - rect.top) / rect.height) * 24)))
                  setDropKey(null)
                  const draggedIds = readTodoTaskDropIds(event)
                  for (const draggedId of draggedIds) onReschedule(draggedId, day.key, hour)
                }}
              >
                {Array.from({ length: slotCountFor(zoom) }, (_, index) => minuteForSlot(zoom, index)).map((minute) => (
                  <button
                    key={minute}
                    type="button"
                    aria-label={t('todo.calendar.add_at', { date: formatDateKey(day.key), time: mmClock(minute) })}
                    onClick={() => {
                      // A box-select that ended inside this slot has already filed the task; the
                      // click that follows the same press is its echo, not a second request.
                      if (suppressClick.current) {
                        suppressClick.current = false
                        return
                      }
                      onAdd(day.key, minute)
                    }}
                    className="block h-[var(--slot-h)] w-full border-b border-[var(--border-subtle)]/60 transition-colors hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--accent-soft)] focus-visible:outline-none"
                  />
                ))}
                {drag !== null && drag.dayKey === day.key && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 rounded-[var(--r-xs)] bg-[var(--accent-soft)]"
                    style={{
                      top: (Math.min(drag.fromMinute, drag.toMinute) / 60) * HOUR_H,
                      height: Math.max(2, (Math.abs(drag.toMinute - drag.fromMinute) / 60) * HOUR_H),
                    }}
                  />
                )}
                {day.key === todayKey && (
                  <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 z-[var(--z-sticky)]" style={{ top: (nowMinute / 60) * HOUR_H }}>
                    <span className="absolute -left-0.5 size-1.5 -translate-y-1/2 rounded-full bg-[var(--danger)]" />
                    <span className="block h-px bg-[var(--danger)]" />
                  </span>
                )}
                {blocks.map((block) => (
                  <button
                    key={block.task.id}
                    type="button"
                    draggable={dragEnabled ? true : undefined}
                    data-calendar-block={block.task.id}
                    onDragStart={(event) => startTaskDrag(event, block.task.id, tasks)}
                    onClick={() => onOpenTask(block.task)}
                    title={block.task.title}
                    className="absolute z-[var(--z-sticky)] flex flex-col overflow-hidden rounded-[var(--r-xs)] px-1 py-0.5 text-left text-[length:var(--text-10)] shadow-[var(--shadow-xs)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    style={{
                      top: (block.startMin / 60) * HOUR_H,
                      height: Math.max(18, ((block.endMin - block.startMin) / 60) * HOUR_H - 2),
                      left: `calc(${(block.lane / lanes) * 100}% + 1px)`,
                      width: `calc(${100 / lanes}% - 2px)`,
                      backgroundColor: `color-mix(in oklab, ${taskColorOf(block.task, lists)} 16%, var(--bg-surface))`,
                      borderLeft: `2px solid ${taskColorOf(block.task, lists)}`,
                    }}
                  >
                    <span className="truncate font-medium text-[var(--text-primary)]">{block.task.title}</span>
                    <span className="truncate tabular text-[length:var(--text-9)] text-[var(--text-tertiary)]">
                      {`${pad2(Math.floor(block.startMin / 60))}:${pad2(block.startMin % 60)}`}
                    </span>
                  </button>
                ))}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
