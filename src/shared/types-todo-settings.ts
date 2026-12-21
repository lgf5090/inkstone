/** Todo, focus and workday settings contracts. */
import type { RemindOffset, TodoTask } from './todos/model'
/**
 * A filter line kept under a name, so the to-do sidebar can reopen it.
 *
 * `query` is the line exactly as the reader typed it in the search box, not the parameters it was read
 * into: the grammar can grow without rewriting what was saved. `id` is stable so a rename or a
 * reorder does not look like a delete plus an insert to the account snapshot.
 */
export interface SavedTodoFilter {
  id: string
  name: string
  query: string
}

/**
 * A task's shape, kept under a name so the same kind of work can be started again.
 *
 * It holds what a template is *for* — the words, the list, the tags, the steps, the estimate — and
 * deliberately none of what makes one occasion: no due date, no start date, no plan day and no
 * reminders. A template that carried yesterday's date would file today's work in the past, which is the
 * one mistake a template exists to avoid. `TaskDraft` is what it turns into, and that function is a
 * pure one in `features/todos/todo-templates.ts` so the mapping can be read on its own.
 */
export interface TodoTemplate {
  id: string
  name: string
  title: string
  description: string
  priority: TodoTask['priority']
  listId: string | null
  tags: string[]
  steps: string[]
  /** What the work is planned to take, in milliseconds, or null for no plan. */
  timeEstimate: number | null
}

/**
 * The to-do app's own preferences.
 *
 * `defaultRemind` is a rule for tasks not yet written, so it stores an offset rather than an instant:
 * there is no due date to measure from until one exists. Null means "no default reminder"; `none` is
 * folded to null by the merge so there is one spelling for nothing.
 */
export interface TodoSettings {
  defaultRemind: RemindOffset | null
  /**
   * A day's completion target, or null when the reader keeps none.
   *
   * Zero and an empty field both mean "off", and the settings merge stores that as null so there is
   * one spelling for no goal. Optional in the type for the same reason {@link savedFilters} is: a
   * settings object written by hand, or by a build before this field, may leave it out; the merge
   * fills it in, and every read of account settings goes through that merge.
   */
  dailyGoal?: number | null
  /** A week's completion target; {@link dailyGoal} says how off is spelled. */
  weeklyGoal?: number | null
  /**
   * The filter lines kept under a name.
   *
   * Optional in the type because a settings object written by hand (or by a build before this field)
   * may leave it out; `mergeSettings` always fills it in, and every read of account settings goes
   * through that merge.
   */
  savedFilters?: SavedTodoFilter[]
  singleKeyShortcuts?: boolean
  /**
   * How the focus overlay runs: which strategy, how long, and whether a break keeps counting.
   *
   * Optional for the same reason {@link savedFilters} is — the merge rebuilds the whole subgroup from
   * whatever the stored blob carried, so a blob from before this field reads as the documented
   * defaults rather than as half an object. `sound` is stored with the rest even while no cue plays
   * it: the four levels are the overlay's contract, and a setting the merge forgets is one the panel
   * cannot save.
   */
  focus?: TodoFocusSettings
  /** The finish-day page's inputs: the planned length of a working day, and whether the page is offered. */
  workday?: TodoWorkdaySettings
  /**
   * The shapes kept under a name, offered when a task is created.
   *
   * Optional for the same reason {@link savedFilters} is: the merge rebuilds this list from the stored
   * blob, so a settings object from before the field reads as no templates rather than as a missing
   * key the panel would then fail to save.
   */
  templates?: TodoTemplate[]
}

/** How a focus session is measured. See `TODO_FOCUS_STRATEGIES` for what each one means. */
export type TodoFocusStrategy = 'countdown' | 'pomodoro' | 'flowtime'

/**
 * What a focus session says out loud. `'off'` is the default; see D9 — the cues are synthesised on the
 * spot by WebAudio, so there is no audio asset behind any of these.
 */
export type TodoFocusSound = 'off' | 'tick' | 'chime' | 'both'

/** The four numbers a pomodoro cycle needs: three lengths and the round a long break comes at. */
export interface TodoPomodoroSettings {
  work: number
  short: number
  long: number
  every: number
}

/** Flowtime's only rule: after how much of the work just done a break is suggested. */
export interface TodoFlowtimeSettings {
  breakEnabled: boolean
  breakPercentage: number
}

export interface TodoFocusSettings {
  enabled: boolean
  strategy: TodoFocusStrategy
  /** The length a countdown session takes when the task it was opened from names no remaining estimate. */
  defaultMinutes: number
  pomodoro: TodoPomodoroSettings
  flowtime: TodoFlowtimeSettings
  /** Whether time entries keep running across a break, or the break is left out of the worklog. */
  pauseTrackingDuringBreak: boolean
  sound: TodoFocusSound
}

export interface TodoWorkdaySettings {
  /**
   * How many minutes of work a day plans for, or null when the reader names none.
   *
   * This is the denominator the finish-day page divides its load by. Zero and an empty field both
   * mean "no plan", stored as null so there is one spelling for it, exactly as {@link dailyGoal} does.
   */
  dailyEstimateMinutes: number | null
  finishDayEnabled: boolean
}
