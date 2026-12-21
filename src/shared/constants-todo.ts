/** Todo defaults, limits and focus/workday option contracts. */
import type { TodoFocusSettings, TodoWorkdaySettings } from './types'
/**
 * The focus settings as they stand for an account that never touched them.
 *
 * Spelled out here rather than left to the overlay: these are the documented defaults the merge falls
 * back to, the numbers the settings fields offer, and the values a test names when it checks that an
 * impossible input degraded to something legal. `sound` starts silent — see D9: the cues are
 * synthesised when the overlay plays them, and a reader who has not asked for sound gets none.
 */
export const DEFAULT_TODO_FOCUS: TodoFocusSettings = {
  enabled: true,
  strategy: 'countdown',
  defaultMinutes: 25,
  pomodoro: { work: 25, short: 5, long: 15, every: 4 },
  flowtime: { breakEnabled: false, breakPercentage: 20 },
  pauseTrackingDuringBreak: true,
  sound: 'off',
}

/**
 * The finish-day settings an account starts with.
 *
 * No daily estimate is stored for a reader who has not named one: the page reads `null` as "no plan to
 * compare against" rather than as a zero-length day, which would report every task as over budget.
 */
export const DEFAULT_TODO_WORKDAY: TodoWorkdaySettings = {
  dailyEstimateMinutes: null,
  finishDayEnabled: true,
}

export const TODO_TAG_LIST_MAX = 8

/**
 * The saved filter lines one account may keep.
 *
 * A saved filter is a shortcut to a screen the reader already has; a few dozen is more than a sidebar
 * can show without becoming a second list of views. The name and line ceilings are the settings
 * blob's own budget, and match the lengths the settings row's fields accept.
 */
export const TODO_SAVED_FILTER_MAX = 30

export const TODO_SAVED_FILTER_NAME_MAX = 60

export const TODO_SAVED_FILTER_QUERY_MAX = 200

/**
 * The task templates one account may keep, and how much of a task one may carry.
 *
 * A template is a shape, not an archive: twenty is more than a menu can offer without becoming a second
 * task list. The title and note ceilings are the task's own (`TITLE_MAX` / `DESCRIPTION_MAX` on the
 * route), repeated here because the settings blob is written by a different door and has to hold the
 * same line. Tags and steps keep the task's own counts for the same reason.
 */
export const TODO_TEMPLATE_MAX = 20

export const TODO_TEMPLATE_NAME_MAX = 60

export const TODO_TEMPLATE_TITLE_MAX = 300

export const TODO_TEMPLATE_DESCRIPTION_MAX = 2_000

export const TODO_TEMPLATE_STEP_MAX = 50

export const TODO_TEMPLATE_TAG_MAX = 8

/**
 * The range a daily or weekly goal may name, in whole tasks.
 *
 * A goal is a nudge rather than a workload plan, and a three-digit ceiling is already more finished
 * tasks than one day or week holds for a person. It is also the field's own `min`/`max`, so the
 * number the reader types and the number the merge keeps share one edge.
 */
export const TODO_GOAL_RANGE = [0, 999] as const

/**
 * How a focus session is measured.
 *
 * `countdown` runs one fixed block, `pomodoro` cycles work against short and long breaks, `flowtime`
 * runs until the reader stops and only then suggests a break. The overlay is the only thing that reads
 * this, and it dispatches on exactly these three ids.
 */
export const TODO_FOCUS_STRATEGIES = ['countdown', 'pomodoro', 'flowtime'] as const

/**
 * What a focus session says out loud. D9: every cue behind these is synthesised by WebAudio, so no
 * asset and no download sits behind any of them, and `'off'` is the default for shared rooms.
 */
export const TODO_FOCUS_SOUNDS = ['off', 'tick', 'chime', 'both'] as const

/**
 * The shortest and longest focus block the settings will hold, in whole minutes.
 *
 * One minute is the smallest thing a timer can meaningfully show and four hours is longer than a
 * session a reader should be nudged to sit through; both edges are also the field's own `min`/`max`,
 * so the number typed and the number kept share one edge. The same range bounds each pomodoro length.
 */
export const TODO_FOCUS_MINUTES_RANGE = [1, 240] as const

/** How many work rounds make a long break. Past a dozen the cycle is too loose to be a rhythm. */
export const TODO_POMODORO_EVERY_RANGE = [1, 12] as const

/**
 * How much of the work just done flowtime suggests a break for, as a percentage.
 *
 * Held to whole percents because the suggestion is a nudge, not an alarm, and 100 means the break is
 * only ever due after a full block.
 */
export const TODO_FLOWTIME_BREAK_PERCENT_RANGE = [1, 100] as const

/**
 * The longest working day a daily estimate may name, in whole minutes.
 *
 * 960 is sixteen hours: past that the number has stopped being a plan and is either a typo or a week.
 * Zero and an empty field mean no estimate, the same way {@link TODO_GOAL_RANGE}'s floor means no goal.
 */
export const TODO_WORKDAY_ESTIMATE_RANGE = [1, 960] as const
