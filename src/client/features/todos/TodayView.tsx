/**
 * "My Day": what the reader picked for today, beside what is already owed today.
 *
 * The screen is a pick and a list. The pick searches the open shelf by title and lands the row in
 * today through `POST /:id/plan`; the list groups what came back by the reason it is here — planned,
 * due today, overdue — because the same row can be here for any of the three and "remove from today"
 * only makes sense for the first. The day itself is the account's, read from the server's `dayEnd`
 * and `timezone` rather than the browser's clock.
 *
 * Rows owed today but not yet at their hour wait in a collapsed fourth section below the list, and
 * the screen re-reads the clock once a minute so a row whose time has come returns to the main list
 * on its own. That section draws no drag handle: a row nobody may pick up must not look pickable.
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Sparkles, Search } from 'lucide-react'
import { localDate } from '@shared/assistant-time'
import type { MessageKey } from '@shared/locales/en-US'
import { MAX_TASK_QUERY_CHARS, type TodoTask } from '@shared/todos/model'
import {
  MAX_PLAN_TODAY_CANDIDATES,
  MAX_PLAN_TODAY_SUGGESTIONS,
  planSuggestions,
  type PlanReason,
  type PlanSuggestion,
} from '@shared/todos/plan-suggestions'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { Input } from '../../components/form'
import { useTodos } from './store'
import { OverdueShift } from './OverdueShift'
import { TaskCard } from './TaskCard'
import { GroupedTaskList, inServerOrder } from './TaskViews'
import { groupToday, splitTodayLater, type TodayGroupKey } from './task-groups'

/** How long the picker waits after the last keystroke before asking; the header search uses the same idea. */
const PICKER_DEBOUNCE_MS = 200

/**
 * How often the screen re-reads the clock for the later section.
 *
 * Once a minute, not once a second: the rows are measured in minutes, the reference project ticks at
 * the same cadence, and a faster clock would re-render the whole screen for no visible change.
 */
const CLOCK_TICK_MS = 60 * 1000

/**
 * How many open rows one plan reads.
 *
 * The ceiling lives with the rule itself (`shared/todos/plan-suggestions`), because the assistant's
 * `plan_today` tool answers with the same page of the same shelf — one decision, one ceiling.
 */
const PLAN_SHELF_LIMIT = MAX_PLAN_TODAY_CANDIDATES

const TODAY_LABELS: Record<TodayGroupKey, MessageKey> = {
  planned: 'todo.group.planned',
  today: 'todo.group.today',
  overdue: 'todo.group.overdue',
}

/** Why a row is on the plan, in the order the panel takes them: the more urgent reason wins. */
const PLAN_REASON_LABELS: Record<PlanReason, MessageKey> = {
  overdue: 'todo.today.plan_reason.overdue',
  starred_due: 'todo.today.plan_reason.starred_due',
  unscheduled: 'todo.today.plan_reason.unscheduled',
}

/**
 * The Today screen's plan: one press reads the open shelf and answers with a draft, and every row is
 * accepted through the same `plan` endpoint the picker uses.
 *
 * The draft is a list of buttons rather than a selection: each row can be taken on its own, and the
 * one "add all" press walks the same list in order. The store re-reads the page after each accepted
 * row, so what is left in the panel is what the server refused or has not seen yet.
 */
function AiPlan({ today, dayEnd }: { today: string, dayEnd: number }) {
  const planTask = useTodos((state) => state.planTask)
  const panelId = useId()
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [suggestions, setSuggestions] = useState<PlanSuggestion[]>([])
  const [accepting, setAccepting] = useState(false)
  // A reader who closes the panel while the shelf is in flight must not have it reopen under them.
  const sequence = useRef(0)

  const ask = async (): Promise<void> => {
    if (open) {
      setOpen(false)
      return
    }
    const id = ++sequence.current
    setOpen(true)
    setStatus('loading')
    setSuggestions([])
    try {
      const page = await api.todos.list({ view: 'open', limit: PLAN_SHELF_LIMIT })
      if (id !== sequence.current) return
      setSuggestions(planSuggestions(page.tasks, { today, dayEnd, now: Date.now(), limit: MAX_PLAN_TODAY_SUGGESTIONS }))
      setStatus('ready')
    } catch {
      if (id !== sequence.current) return
      setStatus('error')
    }
  }

  const accept = async (id: string): Promise<void> => {
    const landed = await planTask(id, today)
    if (!landed) return
    setSuggestions((current) => current.filter((entry) => entry.id !== id))
  }

  const acceptAll = async (): Promise<void> => {
    setAccepting(true)
    for (const entry of suggestions) {
      const landed = await planTask(entry.id, today)
      if (!landed) break
      setSuggestions((current) => current.filter((item) => item.id !== entry.id))
    }
    setAccepting(false)
  }

  return (
    <section className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={t('todo.today.smart_plan')}
          aria-expanded={open}
          aria-controls={panelId}
          disabled={accepting}
          onClick={() => { void ask() }}
          className="flex min-h-9 items-center gap-1.5 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[length:var(--text-12)] font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-60"
        >
          <Sparkles size={12} />
          {t('todo.today.smart_plan')}
        </button>
        {status === 'ready' && suggestions.length > 0 && (
          <button
            type="button"
            aria-label={t('todo.today.smart_plan_all')}
            disabled={accepting}
            onClick={() => { void acceptAll() }}
            className="min-h-9 rounded-[var(--r-md)] px-2 text-[length:var(--text-12)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-60"
          >
            {t('todo.today.smart_plan_all')}
          </button>
        )}
      </div>
      {/* What the rule is, said out loud: the button no longer claims a model, so the reader is told
          which order the rows come back in rather than left to assume one. */}
      {open && (
        <p className="px-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('todo.today.smart_plan_hint')}</p>
      )}
      {open && (
        <div id={panelId} className="overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          {status === 'loading' && (
            <p role="status" className="px-2.5 py-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('common.loading')}</p>
          )}
          {status === 'error' && (
            <p role="alert" className="px-2.5 py-2 text-[length:var(--text-12)] text-[var(--danger)]">{t('todo.today.smart_plan_failed')}</p>
          )}
          {status === 'ready' && suggestions.length === 0 && (
            <p className="px-2.5 py-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('todo.today.smart_plan_empty')}</p>
          )}
          {suggestions.length > 0 && (
            <ul aria-label={t('todo.today.smart_plan')} data-today-plan-suggestions="" className="max-h-64 divide-y divide-[var(--border-subtle)] overflow-y-auto">
              {suggestions.map((entry) => (
                <li
                  key={entry.id}
                  data-today-suggestion={entry.id}
                  className="flex min-h-11 items-center gap-2 px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[length:var(--text-13)] text-[var(--text-primary)]">{entry.title}</p>
                    <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t(PLAN_REASON_LABELS[entry.reason])}</p>
                  </div>
                  <button
                    type="button"
                    aria-label={t('todo.today.smart_plan_accept', { title: entry.title })}
                    disabled={accepting}
                    onClick={() => { void accept(entry.id) }}
                    className="min-h-9 shrink-0 rounded-[var(--r-md)] px-2 text-[length:var(--text-12)] text-[var(--accent)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-60"
                  >
                    {t('todo.today.add')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}

/** Whether a row is already on this screen without being picked for it. */
function alreadyHere(task: TodoTask, today: string, dayEnd: number): boolean {
  if (task.plannedFor === today) return true
  if (task.dueAt !== null) return task.dueAt < dayEnd
  // The server counts an in-progress task with no due date as today; the picker should not offer
  // what the list behind it is already showing.
  return task.status === 'in_progress'
}

/**
 * The picker: a title search over the open shelf, and a button per match that plans it for today.
 *
 * A plain field and a list of buttons rather than a custom combobox: every match is a real button in
 * the tab order, the field keeps its label, and a screen reader reads the title and the action
 * together. A match already on the screen is hidden — the search spans the shelf, the page does not.
 */
function TaskPicker({ timezone, dayEnd }: { timezone: string; dayEnd: number }) {
  const searchTasks = useTodos((state) => state.searchTasks)
  const planTask = useTodos((state) => state.planTask)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<TodoTask[]>([])
  const [searched, setSearched] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const text = query.trim()
    setSearched(false)
    setFailed(false)
    if (!text) {
      setResults([])
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      void searchTasks(text).then((rows) => {
        if (!alive) return
        // The day is read when the matches land, not when the screen mounted: a page left open across
        // midnight must not offer a row as "already here" for the day that just ended.
        const today = localDate(Date.now(), timezone)
        setResults(rows.filter((task) => !alreadyHere(task, today, dayEnd)))
        setSearched(true)
      }).catch(() => {
        if (!alive) return
        setResults([])
        setFailed(true)
      })
    }, PICKER_DEBOUNCE_MS)
    return () => { alive = false; clearTimeout(timer) }
  }, [query, searchTasks, timezone, dayEnd])

  const pick = async (task: TodoTask): Promise<void> => {
    // Read at the press rather than at the render: planning for the day the screen was opened on is
    // exactly the bug the stored day exists to avoid, one midnight later.
    const planned = await planTask(task.id, localDate(Date.now(), timezone))
    if (!planned) return
    // The row is on the page now, so the words and the match that produced it have done their job.
    setQuery('')
    setResults([])
  }

  return (
    <section className="flex flex-col gap-1">
      <h2 className="px-1 text-[length:var(--text-12)] font-semibold text-[var(--text-secondary)]">{t('todo.today.pick')}</h2>
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t('todo.today.pick_placeholder')}
        aria-label={t('todo.today.pick')}
        // The search runs the route's own `q`, which accepts at most MAX_TASK_QUERY_CHARS; bounding the
        // field here keeps the reader inside the cap the server answers rather than past a silent cut.
        maxLength={MAX_TASK_QUERY_CHARS}
        leading={<Search size={12} />}
        className="h-9"
      />
      {query.trim() && (results.length > 0 || searched || failed) && (
        <div className="mt-1 max-h-64 overflow-y-auto rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]" data-today-picker-results="">
          {results.length > 0 ? (
            <ul aria-label={t('todo.today.pick')}>
              {results.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => { void pick(task) }}
                    className="flex min-h-11 w-full items-center gap-2 px-2.5 py-1.5 text-left text-[length:var(--text-13)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  >
                    <span className="min-w-0 flex-1 truncate">{task.title}</span>
                    <span className="shrink-0 text-[length:var(--text-11)] text-[var(--accent)]">{t('todo.today.add')}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : failed ? (
            <div role="alert" className="px-2.5 py-2">
              <p className="text-[length:var(--text-12)] text-[var(--danger)]">{t('todo.today.search_failed')}</p>
              <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('todo.today.search_failed_hint')}</p>
            </div>
          ) : (
            <p className="px-2.5 py-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('todo.empty.search')}</p>
          )}
        </div>
      )}
    </section>
  )
}

/**
 * The collapsed fourth section: rows owed today whose hour has not come yet.
 *
 * Collapsed by default, because the point of the section is that today reads as "what can be done
 * now" and these rows are not that. Opening it draws the very same cards as the main list — finish,
 * open, star all work — with one thing left out on purpose: no row here is draggable and no handle
 * is drawn, so the ban reads as the shape of the row rather than as a gesture that does nothing.
 * The section is not a section of the reader's own (there is no section storage on this screen);
 * it is a bucket the clock computed, and it empties itself as each row's minute arrives.
 */
function LaterToday({ tasks, dayEnd, now }: { tasks: TodoTask[]; dayEnd: number; now: number }) {
  const lists = useTodos((state) => state.lists)
  const timezone = useTodos((state) => state.timezone)
  const openEditor = useTodos((state) => state.openEditor)
  const updateTask = useTodos((state) => state.updateTask)
  const panelId = useId()
  const [expanded, setExpanded] = useState(false)
  if (!tasks.length) return null
  const label = t('todo.today.later')
  return (
    <section aria-label={label} className="flex flex-col gap-1.5 px-3 pb-2 md:px-5">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => { setExpanded((current) => !current) }}
        className="flex w-full items-baseline gap-1.5 rounded-[var(--r-sm)] px-1 py-0.5 text-left text-[length:var(--text-12)] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
      >
        {expanded
          ? <ChevronDown size={12} aria-hidden="true" className="shrink-0 self-center" />
          : <ChevronRight size={12} aria-hidden="true" className="shrink-0 self-center" />}
        <span className="min-w-0 flex-1">{label}</span>
        <span className="tabular-nums font-normal text-[var(--text-quaternary)]">{tasks.length}</span>
      </button>
      {expanded && (
        /* No `role="list"`: the rows are `TaskCard` divs with no `listitem` between them, so the role
           announced a list and then read nothing into it. The heading's count already says how many
           rows the panel holds. */
        <div id={panelId} className="overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-0.5 py-1">
          {tasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              lists={lists}
              bounds={{ dayEnd, now }}
              timezone={timezone}
              showList
              onOpen={() => openEditor({ id: task.id })}
              onStar={() => { void updateTask(task.id, { starred: !task.starred }) }}
            />
          ))}
        </div>
      )}
    </section>
  )
}

export function TodayView() {
  const tasks = useTodos((state) => state.tasks)
  const dayEnd = useTodos((state) => state.dayEnd)
  const timezone = useTodos((state) => state.timezone)
  const sort = useTodos((state) => state.sort)
  const planTask = useTodos((state) => state.planTask)
  // The screen's own reading of the clock, refreshed once a minute rather than at every render:
  // the later bucket is measured against it, and a row whose hour has come flows back into the
  // main list on the next tick with no reload. The same tick is what rolls the day over at
  // midnight, so `today` is never the day the screen was opened on.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, CLOCK_TICK_MS)
    return () => { clearInterval(timer) }
  }, [])
  const today = useMemo(() => localDate(now, timezone), [now, timezone])
  const { groups, later } = useMemo(() => {
    const grouped = groupToday(tasks, { dayEnd, now, today, timezone })
    // A chosen order is the server's answer; re-sorting a group here would overrule it.
    const ordered = sort ? inServerOrder(grouped, tasks) : grouped
    return splitTodayLater(ordered, { now, dayEnd, timezone })
  }, [tasks, dayEnd, sort, today, now, timezone])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-3 pt-2 md:px-5">
        <OverdueShift className="pb-1.5" />
        <AiPlan today={today} dayEnd={dayEnd} />
        <TaskPicker timezone={timezone} dayEnd={dayEnd} />
      </div>
      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto">
        {/* The empty-state card speaks only when there is nothing on the screen at all: with rows
            still owed later today, "nothing in today yet" would be a lie, so the list simply yields
            the page to the section below it. */}
        {(groups.length > 0 || later.length === 0) && (
          <GroupedTaskList
            groups={groups}
            label={(key) => t(TODAY_LABELS[key as TodayGroupKey])}
            empty={{ title: t('todo.empty.today'), description: t('todo.empty.today_hint') }}
            onUnplan={(task) => { void planTask(task.id, null) }}
            canUnplan={(task) => task.plannedFor === today}
          />
        )}
        <LaterToday tasks={later} dayEnd={dayEnd} now={now} />
      </div>
    </div>
  )
}
