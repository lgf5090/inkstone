/**
 * The task editor: one dialog for a new task and for an existing one.
 *
 * It is a `Modal`, which already renders as a bottom sheet on a phone and a centred dialog on a
 * desktop — the two shapes the reference app has, without a second component. Fields are saved
 * together rather than on every keystroke: a title is edited in one pass, and a save per character
 * would be a write per character.
 *
 * Steps are the exception, and only for a task that already exists: adding a step is its own request
 * because the row it produces has to come back with an id the panel can tick.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, LayoutTemplate, Link2, ListTree, MessagesSquare, Plus, Sparkles, Star, Trash2, X } from 'lucide-react'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { addDaysKey } from '../../lib/time'
import { Button } from '../../components/primitives'
import { Checkbox, Input, Segmented, Textarea } from '../../components/form'
import { TagPill } from '../../components/TagChip'
import { renderMarkdown } from '../../lib/markdown/renderer'
import { DatePicker } from '../../components/date-picker'
import { confirm, Menu, Modal, prompt } from '../../components/overlay'
import { api } from '../../lib/api'
import { useUi } from '../../store/ui'
import { useSession } from '../../store/session'
import { useTodos, remindOffsetOf } from './store'
import { TaskFinder } from './TaskFinder'
import { dueValue } from './todo-ui'
import { ColorPicker } from './OrganizerEditors'
import { ListIconPicker } from './ListIconPicker'
import { openConversationInChat, startChatAboutTask } from '../chat/start-chat'
import { sendForAnswerDetailed, type AnswerResult } from '../chat/editor-ai'
import { parseLocalTime, localDate } from '@shared/assistant-time'
import { getZonedParts } from '@shared/assistant-schedule'
import { MAX_REPEAT_INTERVAL, MAX_REMINDERS_PER_TASK, MIN_REPEAT_INTERVAL, nextOccurrence, normalizeReminderTimes, remindAtFor, type RemindOffset, type RepeatFrequency, type RepeatMonthlyMode, type RepeatRule, type TaskRef, type TaskStep } from '@shared/todos/model'
import { isTaskDone } from '@shared/todos/status'
import { TODO_TEMPLATE_MAX } from '@shared/constants'
import type { TodoTemplate } from '@shared/types'
import { TaskHistory } from './TaskHistory'
import { TaskAttachments } from './TaskAttachments'
import { TaskTimeSection } from './TaskTimeSection'
import { draftToTemplate, templateToDraft } from './todo-templates'
import { EditorIconButton, NO_SERIES, NO_TEMPLATES, dayOfNthWeekday, dueKey, nthOfMonth, seedStartText, seriesOf, storedSeries, taskAskPrompt } from './task-editor-support'
export { seedStartText } from './task-editor-support'
import type { RepeatSeries, TaskAskState, TodoPriority } from './task-editor-support'
import { TaskEditorRepeatField } from './TaskEditorRepeatField'
import { TaskEditorAskPanel } from './TaskEditorAskPanel'
import { TaskEditorScheduleFields } from './TaskEditorScheduleFields'
export function TaskEditor() {
  const open = useTodos((state) => state.editorOpen)
  const draft = useTodos((state) => state.draft)
  const lists = useTodos((state) => state.lists)
  const tags = useTodos((state) => state.tags)
  const tasks = useTodos((state) => state.tasks)
  const completed = useTodos((state) => state.completed)
  const timezone = useTodos((state) => state.timezone)
  const close = useTodos((state) => state.closeEditor)
  const createTask = useTodos((state) => state.createTask)
  const updateTask = useTodos((state) => state.updateTask)
  const removeTask = useTodos((state) => state.removeTask)
  const addStep = useTodos((state) => state.addStep)
  const updateStep = useTodos((state) => state.updateStep)
  const removeStep = useTodos((state) => state.removeStep)
  const templates = useSession((state) => state.settings.todo?.templates) ?? NO_TEMPLATES
  const updateSettings = useSession((state) => state.updateSettings)

  const existing = useMemo(() => {
    if (!draft?.id) return null
    return tasks.find((task) => task.id === draft.id) ?? completed.find((task) => task.id === draft.id) ?? null
  }, [draft?.id, tasks, completed])

  /**
   * The three days a reader sets most often, as one press each.
   *
   * They write the same `YYYY-MM-DD` the picker writes — an all-day due date — so the chips and the
   * field can never disagree about what "tomorrow" means.
   */
  const quickDates = useMemo(() => {
    const today = localDate(Date.now(), timezone)
    return [
      { key: 'today', label: t('todo.date.today'), value: today },
      { key: 'tomorrow', label: t('todo.date.tomorrow'), value: addDaysKey(today, 1) },
      { key: 'nextWeek', label: t('todo.date.next_week'), value: addDaysKey(today, 7) },
    ]
  }, [timezone])

  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const [notesMode, setNotesMode] = useState<'edit' | 'preview'>('edit')
  const [priority, setPriority] = useState<TodoPriority>('medium')
  const [starred, setStarred] = useState(false)
  const [dueText, setDueText] = useState('')
  const [dueAllDay, setDueAllDay] = useState(false)
  const [startText, setStartText] = useState('')
  /**
   * What the reader plans the task to take, and whether the words in the box can be honoured.
   *
   * The number is the picker's own ladder read back through the shared duration grammar, so the panel and
   * the row's chip never disagree about what `1h20m` means. `estimateInvalid` is kept beside it rather
   * than folded in because "no plan" (`null`) and "words nobody has read yet" are different answers: the
   * first is a value a save must write, the second is a save that must not happen at all.
   */
  const [estimate, setEstimate] = useState<number | null>(null)
  const [estimateInvalid, setEstimateInvalid] = useState(false)
  /**
   * How many times this panel has read the row it was opened on.
   *
   * The picker holds its own draft of the number — it is the control the chip's dialog mounts per opening,
   * keyed by what changed — so this panel re-keys it on the same event that re-reads every other field.
   * Keying it by the estimate itself would be the other mistake: the reader's own pick moves that state,
   * and remounting then would wipe the custom box mid-word.
   */
  const [seed, setSeed] = useState(0)
  const [listId, setListId] = useState('')
  /**
   * The task's own face: a glyph and a colour of its own, or null to wear the list's.
   *
   * Both start empty rather than on a default, because "not set" is the ordinary case — a task
   * without a face of its own reads as its list, which is what every row did before tasks could
   * carry one.
   */
  const [icon, setIcon] = useState<string | null>(null)
  const [color, setColor] = useState<string | null>(null)
  const [repeat, setRepeat] = useState<'none' | RepeatFrequency>('none')
  const [interval, setInterval] = useState(1)
  /** The named weekdays of a weekly rule, and which day a monthly rule lands on. */
  const [weekdays, setWeekdays] = useState<number[]>([])
  const [monthlyMode, setMonthlyMode] = useState<RepeatMonthlyMode>('day')
  /**
   * What the series around the rhythm does: when it ends, whether it is paused, which days it steps
   * over. One object rather than five fields, because the five are one answer — the shape of the
   * series — and every one of them is saved or dropped together.
   */
  const [series, setSeries] = useState<RepeatSeries>(NO_SERIES)
  /**
   * The preset picker is an "add" control, not the value: the list on the right of it is what the task
   * saves. The select stays in the form because it is the fastest way to add the common four, and its
   * value is reset after each add so picking the same preset twice adds it twice rather than doing
   * nothing.
   */
  const [remind, setRemind] = useState<RemindOffset>('none')
  const [reminders, setReminders] = useState<number[]>([])
  const [tagNames, setTagNames] = useState<string[]>([])
  /**
   * What this row waits on, and the words typed into the finder for one more.
   *
   * The refs travel with their titles and statuses so the list under the field can be read without a
   * second lookup, and so a blocker that has since finished is visibly finished rather than silently
   * gone from the answer.
   */
  const [dependsOn, setDependsOn] = useState<TaskRef[]>([])
  /**
   * The row this one sits under, as the id the task carries and the words the panel can show for it.
   *
   * Only the id travels on the row, so the title is read from the rows the app already holds and asked
   * for once when the parent is not among them. An answer that could not be read is said as such rather
   * than shown as a bare id, which no reader recognises.
   */
  const [parentId, setParentId] = useState<string | null>(null)
  const [parentTitle, setParentTitle] = useState<string | null>(null)
  const [parentUnreadable, setParentUnreadable] = useState(false)
  const [tagInput, setTagInput] = useState('')
  /** The account's tags this task does not wear yet — the menu's rows. */
  const tagRef = useRef<HTMLInputElement>(null)
  const [tagMenuOpen, setTagMenuOpen] = useState(false)
  const templateRef = useRef<HTMLButtonElement>(null)
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false)
  const [steps, setSteps] = useState<TaskStep[]>([])
  const [stepInput, setStepInput] = useState('')
  /** One move at a time: two presses in flight would each resolve against the order before the other. */
  const [ordering, setOrdering] = useState(false)
  /**
   * One write at a time.
   *
   * The store's own `saving` is account-wide, so another panel's write could hold this footer disabled
   * for a save that has not been asked for. A local flag says only what this panel is doing — and it is
   * what stops a second Enter from creating the task twice while the first request is still out.
   */
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const [baseline, setBaseline] = useState('')
  const [askQuestion, setAskQuestion] = useState('')
  const [askState, setAskState] = useState<TaskAskState>({ status: 'idle' })
  /** The turn outlives the panel's re-renders; a write after unmount is the one thing it must not do. */
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  /**
   * Files the text in the step field, whichever of the two doors asked.
   *
   * The Enter key and the + button had a copy of this each, and the copies had already drifted once
   * (one checked the IME state, the other could not — it is a press, not a keystroke). A saved task
   * writes through the store so the step gets an id and a position; a task that has never been saved
   * keeps the step in the form, with a local id the save turns into a real one.
   */
  const commitStep = (): void => {
    const text = stepInput.trim()
    if (!text) return
    setStepInput('')
    if (!existing) {
      setSteps((current) => [...current, {
        id: `draft-${current.length}`, taskId: '', text, done: false, position: current.length, createdAt: Date.now(),
      }])
      return
    }
    void addStep(existing.id, text).then((step) => {
      if (step) setSteps((current) => [...current, step])
    })
  }

  /**
   * The form is seeded once per opening, not once per store change.
   *
   * A step write and the assistant's refresh both replace the `tasks` array, and an effect that watched
   * it re-read the server row on every one of them — wiping the title, note and dates the reader was
   * still typing. Only the row's identity means "show another task", so that is the dependency; the row
   * itself is read from the store at that moment, which is what keeps an opening on the freshest copy.
   */
  useEffect(() => {
    if (!open) return
    // Read the row from the store rather than from this render's arrays: a write may have replaced them
    // since, and the newest copy is the one the panel has to open on.
    const { tasks: rows, completed: done, timezone: zone } = useTodos.getState()
    const source = draft ?? {}
    const task = source.id ? rows.find((entry) => entry.id === source.id) ?? done.find((entry) => entry.id === source.id) : null
    const sourceDueAt = task ? task.dueAt : typeof source.dueAt === 'number' ? source.dueAt : null
    const initial = {
      title: task?.title ?? source.title ?? '',
      notes: task?.description ?? source.description ?? '',
      priority: task?.priority ?? source.priority ?? 'medium' as TodoPriority,
      starred: task?.starred ?? source.starred ?? false,
      dueText: task
        ? task.dueAllDay && task.dueOn ? task.dueOn : dueValue(task.dueAt, zone)
        : typeof source.dueAt === 'string' ? source.dueAt : source.dueAt ? dueValue(source.dueAt, zone) : '',
      dueAllDay: task?.dueAllDay ?? source.dueAllDay ?? false,
      startText: seedStartText(source, task, zone),
      estimate: task?.timeEstimateMs ?? source.timeEstimate ?? null,
      listId: task?.listId ?? source.listId ?? '',
      icon: task?.icon ?? source.icon ?? null,
      color: task?.color ?? source.color ?? null,
      repeat: task?.repeat?.freq ?? source.repeat?.freq ?? 'none' as 'none' | RepeatFrequency,
      interval: task?.repeat?.interval ?? source.repeat?.interval ?? 1,
      weekdays: task?.repeat?.weekdays ?? source.repeat?.weekdays ?? [],
      monthlyMode: task?.repeat?.monthlyMode ?? source.repeat?.monthlyMode ?? 'day' as RepeatMonthlyMode,
      series: seriesOf(task?.repeat ?? source.repeat),
      // An existing task brings its pending list; a quick-add draft brings one instant. The select shows
      // the preset that instant equals, so a line typed as "15 minutes before" arrives with the same
      // words in the panel, while the list below is what will actually be saved.
      reminders: normalizeReminderTimes(task
        ? task.reminders ?? []
        : source.reminders ?? (typeof source.remindAt === 'number' ? [source.remindAt] : [])),
      tagNames: task ? task.tags.map((tag) => tag.name) : source.tags ?? [],
      dependsOn: task?.dependsOn ?? [],
      parentId: task?.parentId ?? source.parentId ?? null,
      stepInput: '',
      tagInput: '',
      askQuestion: '',
      steps: [] as TaskStep[],
    }
    setBaseline(JSON.stringify({ ...initial, dependsOn: initial.dependsOn.map((entry) => entry.id) }))
    setTitle(initial.title)
    setNotes(initial.notes)
    setNotesMode('edit')
    setPriority(initial.priority)
    setStarred(initial.starred)
    setDueText(initial.dueText)
    setDueAllDay(initial.dueAllDay)
    setStartText(initial.startText)
    // Both doors hand the same number in milliseconds — the row's own column, or the estimate a
    // quick-add line wrote into the draft — so the panel opens on it without parsing anything.
    setEstimate(initial.estimate)
    setEstimateInvalid(false)
    setSeed((count) => count + 1)
    setListId(initial.listId)
    setIcon(initial.icon)
    setColor(initial.color)
    setRepeat(initial.repeat)
    setInterval(initial.interval)
    setWeekdays(initial.weekdays)
    setMonthlyMode(initial.monthlyMode)
    setSeries(initial.series)
    setReminders(initial.reminders)
    setRemind(remindOffsetOf({ dueAt: sourceDueAt, remindAt: initial.reminders[0] ?? null }))
    setTagNames(initial.tagNames)
    setDependsOn(initial.dependsOn)
    setParentId(initial.parentId)
    setParentTitle(null)
    setParentUnreadable(false)
    setStepInput('')
    setTagInput('')
    setTagMenuOpen(false)
    setAskQuestion('')
    setAskState({ status: 'idle' })
  }, [open, draft?.id])

  /**
   * The steps, read on their own schedule.
   *
   * They live on the server rather than on the row, so they need a read of their own when the panel
   * opens or is handed another task. Keeping that read out of the seed above is what lets a step write
   * replace the row without replacing the fields the reader is in the middle of typing.
   */
  useEffect(() => {
    if (!open) return
    const taskId = draft?.id
    setSteps([])
    if (!taskId) return
    let alive = true
    void api.todos.get(taskId).then(({ steps: rows }) => { if (alive) setSteps(rows) }).catch((error: unknown) => {
      if (!alive) return
      // An empty list and a list that could not be read are different answers: the panel keeps the
      // empty one but says which it is, rather than letting a failed read read as "no steps".
      setSteps([])
      useUi.getState().toast({
        title: t('todo.task.steps_failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    })
    return () => { alive = false }
  }, [open, draft?.id, timezone])

  // Rendered only while the preview face is up: a note is prose, so the sanitized pipeline is the
  // only thing allowed to produce markup for it, and there is no reason to run it per keystroke on
  // the editing face.
  const notesHtml = useMemo(
    () => (notesMode === 'preview' && notes.trim() ? renderMarkdown(notes).html : ''),
    [notesMode, notes],
  )

  /** The tags the account already has and this task does not: the rows the field offers. */
  const tagSuggestions = useMemo(
    () => tags.filter((tag) => !tagNames.some((name) => name.toLowerCase() === tag.name.toLowerCase())),
    [tags, tagNames],
  )

  /**
   * The date a monthly nth-weekday rule reads, in the reader's own calendar.
   *
   * The rule names no position of its own — `nextOccurrence` takes both the nth and the weekday out of
   * the due date — so this is that same reading, and the two controls below move the due date rather
   * than keeping a second answer a save would have to reconcile. With no due date yet, the reader's own
   * today names the month, and the day the picker writes stays without an hour: nothing was owed at one.
   */
  const nthWeekday = useMemo(() => {
    const at = dueText ? parseLocalTime(dueText, timezone) : null
    const parts = getZonedParts(new Date(at ?? Date.now()), timezone)
    return {
      year: parts.year,
      month: parts.month,
      nth: nthOfMonth(parts.day),
      weekday: parts.weekday,
      hour: parts.hour,
      minute: parts.minute,
      timed: at !== null && dueText.includes('T'),
    }
  }, [dueText, timezone])

  /** Makes the due date the nth weekday of its own month, keeping the time it was owed at. */
  const pickNthWeekday = (nth: number, weekday = nthWeekday.weekday): void => {
    const { year, month, hour, minute, timed } = nthWeekday
    setDueText(dueKey(year, month, dayOfNthWeekday(year, month, weekday, nth), hour, minute, timed))
  }

  const patchSeries = (patch: Partial<RepeatSeries>): void => {
    setSeries((current) => ({ ...current, ...patch }))
  }

  /**
   * The whole rule as the panel reads it: the rhythm and the series together.
   *
   * Built once and used twice — the save writes it, and the day below is found by running it — so the
   * two cannot disagree about what pressing Save stores. Nothing is left out of it, because the server
   * replaces the stored rule with exactly this: a field the panel forgot is a field that is gone.
   */
  const rule: RepeatRule | null = repeat === 'none' ? null : {
    freq: repeat,
    interval: Math.max(MIN_REPEAT_INTERVAL, Math.min(MAX_REPEAT_INTERVAL, interval)),
    ...(repeat === 'weekly' && weekdays.length ? { weekdays: weekdays.toSorted((a, b) => a - b) } : {}),
    ...(repeat === 'monthly' && monthlyMode !== 'day' ? { monthlyMode } : {}),
    ...storedSeries(series),
  }

  /**
   * The day the next occurrence would land on, and so the one the skip button lets go of.
   *
   * Counted the way the server counts it — from the old due date, or from today when the series runs
   * from the day the reader finishes — because "the next one" has to mean the occurrence the reader is
   * about to be owed, not whichever day the panel happens to open on.
   */
  const nextOccurrenceDay = (() => {
    if (!rule) return null
    const fromForm = dueText ? parseLocalTime(dueText, timezone) : null
    const anchor = rule.fromCompletionDate ? Date.now() : (fromForm ?? Date.now())
    return localDate(nextOccurrence(anchor, rule, timezone), timezone)
  })()

  const excludedDays = series.excludedDays ?? []

  const excludeDay = (day: string): void => {
    patchSeries({ excludedDays: [...new Set([...excludedDays, day])].sort() })
  }

  const formSnapshot = JSON.stringify({
    title,
    notes,
    priority,
    starred,
    dueText,
    dueAllDay,
    startText,
    estimate,
    listId,
    icon,
    color,
    repeat,
    interval,
    weekdays,
    monthlyMode,
    series,
    reminders,
    tagNames,
    dependsOn: dependsOn.map((entry) => entry.id),
    parentId,
    stepInput,
    tagInput,
    askQuestion,
    steps: existing ? [] : steps.map((step) => step.text),
  })
  const dirty = baseline !== '' && formSnapshot !== baseline

  const leaveEditor = async (after: () => void): Promise<void> => {
    if (submittingRef.current) return
    if (dirty) {
      const discard = await confirm({
        title: t('todo.task.unsaved_title'),
        description: t('todo.task.unsaved_hint'),
        confirmLabel: t('todo.action.discard'),
        tone: 'danger',
      })
      if (!discard) return
    }
    after()
  }

  const requestClose = (): void => { void leaveEditor(close) }

  const save = async (): Promise<void> => {
    if (submittingRef.current) return
    const body = {
      title: title.trim(),
      description: notes,
      priority,
      starred,
      dueAt: dueText ? dueText : null,
      dueAllDay: dueAllDay && Boolean(dueText),
      dueOn: dueAllDay && dueText ? dueText.slice(0, 10) : null,
      startAt: startText ? startText : null,
      // The plan rides the same write as every other field of this panel. `null` is sent rather than
      // left out because taking an estimate away is an answer the reader gave, not an absence.
      timeEstimate: estimate,
      listId: listId || null,
      parentId,
      icon,
      color,
      repeat: rule,
      reminders,
      tags: tagNames,
      dependsOn: dependsOn.map((entry) => entry.id),
    }
    // Refused rather than half-written: the words in the estimate box are not a duration, and saving the
    // rest would drop what the reader typed without saying so. The field itself says it (role="alert"),
    // and the footer's save is disabled for the same reason, so the panel is never left with a press that
    // quietly does nothing.
    if (!body.title || estimateInvalid) return
    submittingRef.current = true
    setSubmitting(true)
    try {
      // The spent half of a quick-add pair is the one thing this panel hands on without owning it: no
      // field of the form shows it, because it is a ledger span rather than a column of the row. Reading
      // it off the opening draft — and only off a draft that names no row — is what keeps this door the
      // same shape as the board's inline enter, which forwards the same field to the same ledger write.
      const saved = existing
        ? await updateTask(existing.id, body)
        : await createTask({
          ...body,
          steps: steps.map((step) => step.text),
          ...(draft?.id === undefined && draft?.timeLoggedMs !== undefined
            ? { timeLoggedMs: draft.timeLoggedMs }
            : {}),
        })
      // A refused write has already said so through the store's toast. Closing here would take the
      // draft with it, so the panel stays open on exactly what the reader typed.
      if (!saved) return
      close()
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  /**
   * Delete this row at once.
   *
   * One row needs no question: the store's toast already carries the way back — the same stamped row
   * restored, not a copy — and a reader who misses the window still has the trash. A group of more than
   * one asks first, and that question lives with the batch bar (`task-menu.ts`'s `confirmBatchDelete`).
   */
  const remove = async (): Promise<void> => {
    if (!existing) return
    // A delete that did not land leaves the row on screen; closing the panel would hide that it is
    // still there, so only a confirmed removal takes the panel away.
    if (await removeTask(existing.id)) close()
  }

  /**
   * Adds one preset from the due date the form currently reads.
   *
   * The instant is computed now rather than at save: a reminder is an absolute time, and moving the
   * due date afterwards must not drag it along. With no readable due date there is nothing to count
   * back from, so the select simply returns to "off" — the add-row below still works.
   */
  const addPreset = (offset: RemindOffset): void => {
    const dueAt = parseLocalTime(dueText, timezone)
    const at = remindAtFor(dueAt, offset)
    if (at !== null) setReminders((current) => normalizeReminderTimes([...current, at]))
    setRemind('none')
  }

  const addTag = (): void => {
    const name = tagInput.replace(/^#+/, '').trim()
    if (!name) return
    setTagNames((current) => (current.some((entry) => entry.toLowerCase() === name.toLowerCase()) ? current : [...current, name]))
    setTagInput('')
    setTagMenuOpen(false)
  }

  /**
   * Moves one step up or down in the panel.
   *
   * Buttons rather than a drag, so every row is reachable from the keyboard and the two ends disable
   * instead of wrapping. A draft has no row to patch yet and moves in the local list it saves with;
   * an existing task sends the index the step should land on and reads the order back, because the
   * server resolves that index against the order it currently holds.
   */
  const moveStep = async (index: number, delta: -1 | 1): Promise<void> => {
    const target = index + delta
    if (ordering || target < 0 || target >= steps.length) return
    const moving = steps[index]!
    if (!existing) {
      setSteps((current) => {
        const next = [...current]
        const [step] = next.splice(index, 1)
        next.splice(target, 0, step!)
        return next
      })
      return
    }
    setOrdering(true)
    try {
      // The route takes the zero-based landing index; the shared client type still describes the
      // text/tick patch, so the body is widened here rather than cast at the call.
      const body: { text?: string; done?: boolean; position?: number } = { position: target }
      await api.todos.updateStep(existing.id, moving.id, body)
      const { steps: rows } = await api.todos.get(existing.id)
      setSteps(rows)
    } catch (error) {
      useUi.getState().toast({
        title: t('todo.toast.failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    } finally {
      setOrdering(false)
    }
  }

  /**
   * Name the parent the panel cannot read off its own rows.
   *
   * A parent picked in this panel brings its own title; a panel opened on a row that already sat under
   * something carries only an id. The cached listing is asked first, because a parent in the same view is
   * already in hand, and the row's own read second — and an answer that could not be read is said as
   * unreadable rather than shown as a bare id no reader recognises.
   */
  useEffect(() => {
    if (parentId === null) {
      setParentTitle(null)
      setParentUnreadable(false)
      return
    }
    const state = useTodos.getState()
    const cached = state.tasks.find((entry) => entry.id === parentId)
      ?? state.completed.find((entry) => entry.id === parentId)
      ?? null
    if (cached) {
      setParentTitle(cached.title)
      setParentUnreadable(false)
      return
    }
    let settled = false
    void (async () => {
      try {
        const { task: found } = await api.todos.get(parentId)
        if (settled) return
        setParentTitle(found.title)
        setParentUnreadable(false)
      } catch (error) {
        if (settled) return
        console.warn('[inkstone] The parent task could not be read:', error)
        setParentTitle(null)
        setParentUnreadable(true)
      }
    })()
    return () => { settled = true }
  }, [parentId])

  /**
   * Ask about the task as the panel currently reads it.
   *
   * `sendForAnswerDetailed` is the existing single-turn transport: it streams through the assistant's
   * own channel and hands back this question's answer, or names why there is none. Nothing is opened
   * or navigated — the reader stays in the editor and the answer lands under the field.
   */
  const ask = async (): Promise<void> => {
    const question = askQuestion.trim()
    if (!existing || !question || askState.status === 'loading') return
    setAskState({ status: 'loading' })
    let result: AnswerResult
    try {
      result = await sendForAnswerDetailed(taskAskPrompt({
        id: existing.id,
        title,
        notes,
        steps: steps.map((step) => step.text),
      }, question))
    } catch (error) {
      if (!mounted.current) return
      setAskState({
        status: 'failed',
        message: error instanceof Error && error.message ? error.message : t('todo.task.ai_failed'),
      })
      return
    }
    if (!mounted.current) return
    switch (result.status) {
      case 'ok':
        setAskState({ status: 'answer', text: result.text })
        return
      case 'empty':
        setAskState({ status: 'empty' })
        return
      case 'busy':
        setAskState({ status: 'failed', message: t('assistant.edit.busy') })
        return
      default:
        setAskState({ status: 'failed', message: result.error ?? t('todo.task.ai_failed') })
    }
  }

  const applyTemplate = (template: TodoTemplate): void => {
    const shape = templateToDraft(template)
    setTitle(shape.title ?? '')
    setNotes(shape.description ?? '')
    setPriority(shape.priority ?? 'medium')
    setListId(shape.listId ?? '')
    setTagNames(shape.tags ?? [])
    setEstimate(shape.timeEstimate ?? null)
    setEstimateInvalid(false)
    setSeed((value) => value + 1)
    setSteps((shape.steps ?? []).map((text, index) => ({
      id: `template-${index}`,
      taskId: '',
      text,
      done: false,
      position: index,
      createdAt: Date.now(),
    })))
  }

  const saveAsTemplate = async (): Promise<void> => {
    const name = await prompt({
      title: t('todo.template.save'),
      description: t('todo.template.save_hint'),
      defaultValue: title.trim(),
      confirmLabel: t('todo.template.save_confirm'),
    })
    if (!name?.trim()) return
    const template = draftToTemplate(
      { title, description: notes, priority, listId: listId || null, timeEstimate: estimate },
      { name: name.trim(), steps: steps.map((step) => step.text), tags: tagNames },
    )
    updateSettings({ todo: { templates: [template, ...templates].slice(0, TODO_TEMPLATE_MAX) } })
    useUi.getState().toast({ title: t('todo.template.saved'), tone: 'success' })
  }

  return (
    <Modal
      open={open}
      onClose={requestClose}
      dismissible={!submitting}
      title={existing ? t('todo.task.edit_title') : t('todo.task.new_title')}
      width={560}
      footer={(
        <div className="flex w-full items-center gap-2">
          {existing && (
            <Button variant="danger" size="sm" className="min-h-11 md:min-h-7" disabled={submitting} onClick={() => { void remove() }}>
              <Trash2 size={14} />{t('todo.action.delete')}
            </Button>
          )}
          {!existing && templates.length > 0 && (
            <Button ref={templateRef} variant="ghost" size="sm" className="min-h-11 md:min-h-7" aria-haspopup="menu" aria-expanded={templateMenuOpen} onClick={() => setTemplateMenuOpen((value) => !value)}>
              <LayoutTemplate size={14} />{t('todo.template.use')}
            </Button>
          )}
          {existing && (
            <Button variant="ghost" size="sm" className="min-h-11 md:min-h-7" disabled={submitting} onClick={() => { void saveAsTemplate() }}>
              <LayoutTemplate size={14} />{t('todo.template.save')}
            </Button>
          )}
          <span className="ml-auto" />
          <Button variant="ghost" size="sm" className="min-h-11 md:min-h-7" disabled={submitting} onClick={requestClose}>{t('todo.action.cancel')}</Button>
          <Button size="sm" className="min-h-11 md:min-h-7" loading={submitting} disabled={!title.trim() || estimateInvalid} onClick={() => { void save() }}>{submitting ? t('todo.task.saving') : t('todo.action.save')}</Button>
          <Menu
            anchor={templateRef}
            open={templateMenuOpen}
            onClose={() => setTemplateMenuOpen(false)}
            align="start"
            width={240}
            label={t('todo.template.use')}
            items={templates.map((template) => ({
              id: template.id,
              label: template.name,
              icon: <LayoutTemplate size={13} />,
              onSelect: () => {
                setTemplateMenuOpen(false)
                applyTemplate(template)
              },
            }))}
          />
        </div>
      )}
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-2">
          <EditorIconButton
            label={starred ? t('todo.task.unstar') : t('todo.task.star')}
            active={starred}
            size="sm"
            onClick={() => setStarred((value) => !value)}
          >
            <Star size={15} className={starred ? 'text-[var(--warning)]' : 'text-[var(--text-quaternary)]'} fill={starred ? 'currentColor' : 'none'} />
          </EditorIconButton>
          <Input
            autoFocus
            value={title}
            placeholder={t('todo.task.title_label')}
            aria-label={t('todo.task.title_label')}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void save() }}
            className="flex-1"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.notes_label')}</span>
            <Segmented
              size="sm"
              value={notesMode}
              onChange={setNotesMode}
              label={t('todo.task.notes_view')}
              options={[
                { value: 'edit', label: t('todo.action.edit') },
                { value: 'preview', label: t('common.preview') },
              ]}
            />
          </div>
          {notesMode === 'edit' ? (
            <Textarea
              value={notes}
              rows={3}
              placeholder={t('todo.task.notes_label')}
              aria-label={t('todo.task.notes_label')}
              onChange={(event) => setNotes(event.target.value)}
            />
          ) : (
            // `notesHtml` is what `renderMarkdown` sanitized, never the note text: the same hand-off
            // every chat message and preview card makes.
            <div
              role="region"
              aria-label={t('todo.task.notes_preview')}
              className="min-h-10 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2"
            >
              {notesHtml
                ? <div className="ink-prose text-[length:var(--text-12-5)] text-[var(--text-primary)]" dangerouslySetInnerHTML={{ __html: notesHtml }} />
                : <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('todo.task.notes_preview_empty')}</span>}
            </div>
          )}
        </div>

        {/* Where the task came from, and the way back into a conversation about it. Both close the
            panel first: the chat tab is a different container, and a dialog left open over it would
            cover the composer the reader was just handed. */}
        {existing && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" size="sm" disabled={submitting} onClick={() => { void leaveEditor(() => { close(); startChatAboutTask(existing) }) }}>
              <Sparkles size={13} />{t('todo.task.ask_ai')}
            </Button>
            {existing.conversationId && (
              <Button variant="ghost" size="sm" disabled={submitting} onClick={() => { void leaveEditor(() => { close(); openConversationInChat(existing.conversationId!) }) }}>
                <MessagesSquare size={13} />{t('todo.task.from_chat')}
              </Button>
            )}
          </div>
        )}

        <TaskEditorAskPanel
          existing={Boolean(existing)}
          askQuestion={askQuestion}
          setAskQuestion={setAskQuestion}
          askState={askState}
          setAskState={setAskState}
          ask={ask}
        />

        {/* One column on a phone: two date pickers across 360px leave each one too narrow to read. */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <TaskEditorScheduleFields
          priority={priority}
          setPriority={setPriority}
          listId={listId}
          setListId={setListId}
          lists={lists}
          dueText={dueText}
          setDueText={setDueText}
          dueAllDay={dueAllDay}
          setDueAllDay={setDueAllDay}
          quickDates={quickDates}
          startText={startText}
          setStartText={setStartText}
          seed={seed}
          estimate={estimate}
          setEstimate={setEstimate}
          setEstimateInvalid={setEstimateInvalid}
          remind={remind}
          addPreset={addPreset}
        />
        <TaskEditorRepeatField
          repeat={repeat}
          setRepeat={setRepeat}
          interval={interval}
          setInterval={setInterval}
          weekdays={weekdays}
          setWeekdays={setWeekdays}
          monthlyMode={monthlyMode}
          setMonthlyMode={setMonthlyMode}
          timezone={timezone}
          nthWeekday={nthWeekday}
          pickNthWeekday={pickNthWeekday}
          series={series}
          patchSeries={patchSeries}
          excludedDays={excludedDays}
          nextOccurrenceDay={nextOccurrenceDay}
          excludeDay={excludeDay}
        />
        </div>

        {/* The task's own face, in the two fields that set it. Neither is required: a task that names
            neither wears its list's, which is what every row showed before a task could have one of
            its own — so the colour panel leads with "none of its own" instead of a default. */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.color')}</span>
          <ColorPicker value={color} onChange={setColor} allowNone />
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.icon')}</span>
            {icon && (
              <EditorIconButton label={t('todo.list.icon_clear')} size="sm" onClick={() => setIcon(null)}>
                <X size={12} />
              </EditorIconButton>
            )}
          </div>
          <ListIconPicker value={icon} onChange={setIcon} />
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.reminders_label')}</span>
            <span className="text-[length:var(--text-10-5)] tabular-nums text-[var(--text-quaternary)]">
              {reminders.length}/{MAX_REMINDERS_PER_TASK}
            </span>
          </div>
          {reminders.length === 0 && (
            <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('todo.task.reminder_none')}</span>
          )}
          {reminders.map((at, index) => (
            <div key={`${at}-${index}`} className="flex items-center gap-1.5">
              <DatePicker
                label={t('todo.task.reminder_add')}
                value={dueValue(at, timezone)}
                withTime
                onChange={(value) => {
                  const parsed = parseLocalTime(value, timezone)
                  setReminders((current) => normalizeReminderTimes(parsed === null
                    ? current.filter((_, position) => position !== index)
                    : current.map((entry, position) => (position === index ? parsed : entry))))
                }}
              />
              <EditorIconButton
                label={t('todo.task.reminder_remove')}
                size="sm"
                onClick={() => setReminders((current) => current.filter((_, position) => position !== index))}
              >
                <X size={12} />
              </EditorIconButton>
            </div>
          ))}
          {reminders.length < MAX_REMINDERS_PER_TASK && (
            <div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  // A row has to start somewhere: the due date when there is one, otherwise an hour
                  // from now. The picker that appears is the reader's to change.
                  const fallback = parseLocalTime(dueText, timezone) ?? Date.now() + 60 * 60_000
                  setReminders((current) => normalizeReminderTimes([...current, fallback]))
                }}
              >
                <Plus size={13} />{t('todo.task.reminder_add')}
              </Button>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.tags_label')}</span>
          <div className="flex flex-wrap items-center gap-1">
            {tagNames.map((name) => {
              const known = tags.find((tag) => tag.name.toLowerCase() === name.toLowerCase())
              return (
                <TagPill
                  key={name}
                  tone="tinted"
                  label={name}
                  color={known?.color ?? 'var(--text-secondary)'}
                  trailing={(
                    <button
                      type="button"
                      aria-label={`${t('todo.action.delete')} ${name}`}
                      onClick={() => setTagNames((current) => current.filter((entry) => entry !== name))}
                      /* 28px rather than the 16px glyph it replaces: a 16px × is a target a thumb misses,
                         and it was the smallest control in the panel. The negative block margin keeps
                         the pill's own height, so the row does not grow around it. */
                      className="-my-1 ml-0.5 flex size-7 items-center justify-center rounded-full text-current opacity-60 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    >
                      <X size={11} />
                    </button>
                  )}
                />
              )
            })}
            <Input
              ref={tagRef}
              value={tagInput}
              placeholder={t('todo.task.tags_label')}
              aria-label={t('todo.task.tags_label')}
              aria-expanded={tagMenuOpen && tagSuggestions.length > 0}
              aria-haspopup="menu"
              onChange={(event) => { setTagInput(event.target.value); setTagMenuOpen(true) }}
              onFocus={() => setTagMenuOpen(true)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); addTag(); setTagMenuOpen(false) }
                if (event.key === 'Escape') setTagMenuOpen(false)
              }}
              className="w-32"
            />
            {/* The notebook's tag list, offered as the menu a `<datalist>` could not be: real rows with
                the tag's colour, reachable by keyboard, and no native popup in the middle of a dialog. */}
            <Menu
              anchor={tagRef}
              open={tagMenuOpen && tagSuggestions.length > 0}
              onClose={() => setTagMenuOpen(false)}
              align="start"
              width={200}
              label={t('todo.task.tags_label')}
              items={tagSuggestions.map((tag) => ({
                id: tag.id,
                label: tag.name,
                icon: <span className="size-2 rounded-full" style={{ backgroundColor: tag.color ?? 'var(--accent)' }} aria-hidden="true" />,
                onSelect: () => {
                  setTagNames((current) => [...current, tag.name])
                  setTagInput('')
                  setTagMenuOpen(false)
                },
              }))}
            />
          </div>
        </div>

        {/* Where this row sits in a tree. A parent gathers rows on screen and says nothing about their
            status: a child keeps its own list, dates, hours and counts, so the panel writes an id rather
            than a kind. Clearing it puts the row back at the top, which is an answer and not an absence. */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.parent_label')}</span>
          {parentId === null ? (
            <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('todo.task.no_parent')}</span>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <ListTree size={12} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)]">
                {parentUnreadable ? t('todo.task.parent_unreadable') : parentTitle ?? t('common.loading')}
              </span>
              <EditorIconButton
                label={t('todo.task.parent_clear')}
                size="xs"
                onClick={() => setParentId(null)}
              >
                <X size={11} />
              </EditorIconButton>
            </div>
          )}
          {parentId === null && (
            <TaskFinder
              findLabel={t('todo.task.parent_find')}
              statusId="todo-parent-status"
              excludeIds={existing ? [existing.id] : []}
              onPick={(hit) => {
                setParentId(hit.id)
                setParentTitle(hit.title)
                setParentUnreadable(false)
              }}
            />
          )}
        </div>

        {/* What this row waits on. A dependency is a reason, not a filter: the blocked task stays on the
            board, in the badges and on the calendar exactly where it was, and what it gains is the ability
            to say out loud why it is still open. The finder searches the server rather than the page in
            hand, because the task worth naming is usually not one currently on screen. */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.depends_label')}</span>
          {dependsOn.length === 0 && (
            <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('todo.task.no_depends')}</span>
          )}
          {dependsOn.map((entry) => (
            <div key={entry.id} className="flex min-w-0 items-center gap-2">
              <Link2 size={12} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden="true" />
              <span className={cn('min-w-0 flex-1 truncate text-[length:var(--text-12-5)]', isTaskDone(entry.status) && 'text-[var(--text-tertiary)] line-through')}>
                {entry.title}
              </span>
              {isTaskDone(entry.status) && <span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{t('todo.smart.completed')}</span>}
              <EditorIconButton
                label={`${t('todo.action.delete')} ${entry.title}`}
                size="xs"
                onClick={() => setDependsOn((current) => current.filter((one) => one.id !== entry.id))}
              >
                <X size={11} />
              </EditorIconButton>
            </div>
          ))}
          <TaskFinder
            findLabel={t('todo.task.depends_find')}
            statusId="todo-depends-status"
            excludeIds={[...(existing ? [existing.id] : []), ...dependsOn.map((entry) => entry.id)]}
            onPick={(hit) => setDependsOn((current) => [...current, hit])}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('todo.task.steps_label')}</span>
          {steps.length === 0 && <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('todo.task.no_steps')}</span>}
          {steps.map((step, index) => (
            <div key={step.id} className="flex items-center gap-2">
              <Checkbox
                checked={step.done}
                onChange={(done) => {
                  setSteps((current) => current.map((entry) => (entry.id === step.id ? { ...entry, done } : entry)))
                  if (existing) void updateStep(existing.id, step.id, { done })
                }}
                label={<span className={cn('block min-w-0 truncate text-[length:var(--text-12-5)]', step.done && 'text-[var(--text-tertiary)] line-through')}>{step.text}</span>}
                className="min-w-0 flex-1"
              />
              <EditorIconButton
                label={t('quickadd.move_step_up')}
                size="sm"
                disabled={index === 0 || ordering}
                onClick={() => { void moveStep(index, -1) }}
              >
                <ChevronUp size={12} />
              </EditorIconButton>
              <EditorIconButton
                label={t('quickadd.move_step_down')}
                size="sm"
                disabled={index === steps.length - 1 || ordering}
                onClick={() => { void moveStep(index, 1) }}
              >
                <ChevronDown size={12} />
              </EditorIconButton>
              <EditorIconButton
                label={t('todo.action.delete')}
                size="sm"
                onClick={() => {
                  setSteps((current) => current.filter((entry) => entry.id !== step.id))
                  if (existing) void removeStep(existing.id, step.id)
                }}
              >
                <X size={12} />
              </EditorIconButton>
            </div>
          ))}
          <div className="flex items-center gap-1.5">
            <Input
              value={stepInput}
              placeholder={t('todo.task.step_add')}
              aria-label={t('todo.task.step_add')}
              onChange={(event) => setStepInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                event.preventDefault()
                commitStep()
              }}
            />
            <EditorIconButton label={t('todo.task.step_add')} size="sm" onClick={commitStep}>
              <Plus size={13} />
            </EditorIconButton>
          </div>
        </div>

        {existing && <TaskTimeSection key={`time-${existing.id}`} taskId={existing.id} timezone={timezone} />}
        {existing && <TaskAttachments key={`attachments-${existing.id}`} taskId={existing.id} />}
        {existing && <TaskHistory key={existing.id} taskId={existing.id} />}
      </div>
    </Modal>
  )
}
