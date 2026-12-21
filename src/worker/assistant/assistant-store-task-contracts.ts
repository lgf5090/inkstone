/** Notification, task and automation write contracts and ordering helpers. */
import { parseCustomParams } from '@shared/assistant'
import { parsePricePeriods } from '@shared/price-periods'
import { parseAssistantIcon } from '@shared/assistant-icons'
import type { AssistantPricePeriod, AssistantModelKind, AssistantModelPurpose, AssistantCustomParam, AssistantReasoning, TaskPriority, TaskStatus, UsageCounters } from '@shared/assistant'
import { MAX_STEPS_PER_TASK, MAX_STEP_TEXT_CHARS, UPCOMING_DAYS, normalizeReminderTimes, type RepeatRule, type TaskFaceDrop, type TaskList, type TaskSort, type TaskView, type TodoTask } from '@shared/todos/model'
import { parseModelModalities, type AssistantModelModality } from '@shared/assistant'
import { type AssistantProtocol } from '@shared/assistant'
import { getZonedParts, zonedTimeToUtc } from '@shared/assistant-schedule'
import { ApiError } from '../lib/errors'
export interface NewNotification {
  id?: string
  title: string
  body: string
  automationId?: string | null
  /**
   * Where the notice is about, as `<app>:<id>` — `todo:<task id>` first.
   *
   * Not a URL, and not the caller's to shape: the client resolves the pair inside its own origin, so a
   * writer cannot aim a reader's press somewhere this deployment never chose. Absent or blank is a notice
   * that points nowhere — a digest, a finished run — which the notification centre expands instead of
   * navigating on. Clamped like the title, because the column is a pointer and not a place to park text.
   */
  link?: string | null
  subscriptionId?: string | null
}

export interface NewTask {
  title: string
  description?: string
  status?: TaskStatus
  priority?: TaskPriority
  /** The importance answer for the matrix, or null to let the priority ladder derive it again. */
  important?: boolean | null
  /** The urgency answer for the matrix, or null to let the due date derive it again. */
  urgent?: boolean | null
  dueAt?: number | null
  /** Whether the due date is a whole calendar day rather than a timed instant. */
  dueAllDay?: boolean
  /** The account-zone day for an all-day due date. */
  dueOn?: string | null
  /** When the task may be begun. Independent of `dueAt`; null clears it. */
  startAt?: number | null
  projectId?: string | null
  listId?: string | null
  /**
   * The task this one is a step of, or null to put it back at the top.
   *
   * A place in a tree, not a kind of row: a child keeps its own list, status, due date and hours.
   * Refused before anything is written when the id is not this account's own live task, is the row
   * itself, would close a loop, or would bury the row past `MAX_TREE_DEPTH` — see
   * {@link checkedTaskParent}.
   */
  parentId?: string | null
  /** The task's own icon — `lucide:<Name>` or a single emoji — or null to wear the list's. */
  icon?: string | null
  /** The task's own colour from the shared palette, or null to wear the list's. */
  color?: string | null
  /**
   * The day (`YYYY-MM-DD`, in the reader's zone) the task is picked into a My Day for.
   *
   * `planTask` is the door a reader uses to pick one; this is the door a copy comes in through: the
   * next occurrence of a task that had been picked arrives picked, on the day its own cycle opens.
   */
  plannedFor?: string | null
  starred?: boolean
  /**
   * When the reader put the task away, or null to take it off the shelf.
   *
   * Not a field the task endpoints accept: only the batch door stamps it, because "finish day" is the
   * gesture that files a set of rows and a single edit is not. `completeTask`'s copy of a repeating row
   * deliberately does not carry it either — the next occurrence of a task is a new debt, put away or not
   * is the reader's answer about *this* row.
   */
  archivedAt?: number | null
  repeat?: RepeatRule | null
  /** The task's reminders as absolute instants. Replaces the pending list when given to `updateTask`. */
  reminders?: number[]
  /**
   * One reminder as an absolute instant.
   *
   * The assistant's tool and the MCP surface still speak a single instant, so the store accepts it and
   * writes a `todos_reminders` row; the old `todos_tasks.remind_at` column is never written. A caller
   * that names `reminders` wins over this field.
   */
  remindAt?: number | null
  noteId?: string | null
  conversationId?: string | null
  /** Tag names; an unknown one is created. Replaces the task's tags when given to `updateTask`. */
  tags?: string[]
  /** Step texts, created in order. Only read by `createTask`. */
  steps?: string[]
  /**
   * The tasks this one waits on, by id, in the order the reader named them.
   *
   * Replaces the row's whole dependency set when given to `updateTask`; an empty list clears it, and
   * absent leaves it alone. Refused before anything is written when one of the ids is not this account's
   * own task, is the task itself, or would close a cycle — see {@link replaceTaskDeps}.
   */
  dependsOn?: string[]
  /**
   * What the reader plans this task to take, in milliseconds, or null for no estimate.
   *
   * The row's own column rather than a ledger fact: a plan is something a person stated. The route
   * judges the ceiling and the shape; a caller that names it in `updateTask` replaces it, and null takes
   * it back out — which is a different answer from `0`, and both are different from "nobody said".
   */
  timeEstimateMs?: number | null
}

/**
 * A list as the organizer page reads it: the shared list shape plus where it sits.
 *
 * The shared model is what every surface reads; the archive stamp and the parent pointer are
 * organizer facts rather than properties of a list's tasks, so they travel beside it instead of
 * widening the model every consumer would have to learn. Both null mean "in use" and "top level".
 */
export interface TaskListEntry extends TaskList {
  archivedAt: number | null
  parentId: string | null
}

export interface TaskQuery {
  /** One status, the two words that stand for a set of them, or the set itself. */
  status?: TaskStatus | 'open' | 'all' | readonly TaskStatus[]
  view?: TaskView
  projectId?: string
  /** `null` asks for the inbox; leaving it out applies no list filter at all. */
  listId?: string | null
  /**
   * Read a list together with the sections filed under it.
   *
   * A section is a child list, and the list page wants it and its parent in one answer: a page built from
   * one read per section shows whichever sections happened to answer first, and a reader dragging a row
   * from one to another would be dropping it into a list the page had not finished loading.
   */
  listSubtree?: boolean
  tagId?: string
  priority?: TaskPriority
  starred?: boolean
  /**
   * Which side of the shelf to read: omitted or `false` is what every listing has always meant, `true`
   * is the shelf itself, and `any` is for the surfaces whose job is to find a row by what it says rather
   * than by where it is kept.
   *
   * `any` is not a looser default: it is only reachable when a caller names it, so a screen that forgets
   * to ask can never start showing the reader work they put away.
   */
  archived?: boolean | 'any'
  /**
   * Include rows filed in a list the reader put away, which the shelf predicate normally hides.
   *
   * Only a document that hands the account back wholesale asks for this (`todos/export-tasks.ts`):
   * a listing still means "what the reader can find on screen", and an export that skipped a shelved
   * list would silently arrive without work the reader still owns.
   */
  includeShelvedLists?: boolean
  query?: string
  /** Only tasks due at or after this instant. An undated task is in no due range. */
  dueFrom?: number
  /** Only tasks due before this instant — the bound is the start of the day after the one asked for. */
  dueTo?: number
  /**
   * Completion-day bounds, as the account-zone `YYYY-MM-DD` the task was finished on.
   *
   * The route only accepts these on the finished view; the store applies them wherever they are set.
   * They compare as strings because the column already holds a calendar day in a sortable form: no
   * zone arithmetic at query time, and a row whose day was never filled is in no window.
   */
  completedFrom?: string
  completedTo?: string
  /** The order the caller wants. Left out, the view decides, which is how a listing has always read. */
  sort?: TaskSort
  limit?: number
  offset?: number
  /** End of the reader's local day, in UTC milliseconds. */
  dayEnd?: number
  /**
   * The account-zone day (`YYYY-MM-DD`) `view=today` is read against in its "picked for today" half.
   *
   * The route passes the same string it hands `taskCounts`, so the page and the badge answer one
   * question. Left out, the store resolves it from the account's own zone — the shape the MCP and
   * assistant callers use, which have a `dayEnd` but no reason to compute a day themselves.
   */
  today?: string
  /**
   * The account's scheduling zone, for the filters that cut a day or a window out of it.
   *
   * Same reason as `today`, one step earlier: the page, its count and the badge are three reads made in
   * one request, and a reader who saved a new zone between two of them would be shown a page cut by one
   * zone and a badge by another. Callers that name it are read without touching the settings row.
   */
  zone?: string
  /**
   * Only open tasks the time ledger holds a closed span for on this account-zone day.
   *
   * The end-of-day pass asks "what did I actually work on today and leave open". No column on
   * `todos_tasks` answers that — the answer is in `todos_time_entries`, which is why this filter reaches
   * across rather than pretending a rollup column knows which day the hours belong to. Closed spans
   * only: a timer still running is not yet work anybody spent.
   */
  workedOn?: string
  /**
   * Only open tasks owed on this account-zone day: picked for it, or due somewhere inside it.
   *
   * This is what `view=today` means, spelled for a day that is not today — tomorrow's preview needs the
   * same two halves (a plan the reader made, a date the world set) without today's "and anything already
   * overdue" and "in progress with no date", which would pull yesterday into a preview of tomorrow.
   */
  owedOn?: string
}

/** One day-and-model slice of the usage series, whichever dimension table answered it. */
export type UsageSeriesRow = {
  day: string
  modelLabel: string
  /** The model this slice was billed to, empty when the row was filed before the id was kept. */
  modelId: string
  providerId: string
  providerLabel: string
  keyId: string
  keyLabel: string
} & UsageCounters

export const TASK_PRIORITY_ORDER = `CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`

/**
 * The reader's own order, ahead of whatever order the view would otherwise use.
 *
 * A row that carries a place is read first, by that place; a row nobody has moved carries null and
 * follows in the view's existing order. That is the whole reading of "position ?? sort key": the
 * stored place wins where it exists, and its absence costs nothing. The first move materialises the
 * target list's current order, so the boundary between the two groups never splits a list in half.
 */
export const TASK_MANUAL_ORDER = `CASE WHEN position IS NULL THEN 1 ELSE 0 END, position ASC`

/** The room between two written places: an append is a whole step past the end, a drop is the midpoint. */
export const TASK_POSITION_STEP = 1000

/**
 * The order each sort key names, with a tiebreaker written into all of them.
 *
 * A page is read by `LIMIT`/`OFFSET`, so rows that share a value have to come out in the same order
 * twice running: without the `id` tail, the row a second page starts on is whichever one the engine
 * happened to reach first, and the reader either loses it or reads it twice.
 */
export const TASK_SORT_ORDERS: Record<TaskSort, string> = {
  due: `CASE WHEN due_at IS NULL THEN 1 ELSE 0 END, due_at ASC, ${TASK_PRIORITY_ORDER}, created_at ASC, id ASC`,
  priority: `${TASK_PRIORITY_ORDER}, created_at ASC, id ASC`,
  created: `created_at DESC, id DESC`,
  completed: `completed_at DESC, created_at DESC, id DESC`,
}

/**
 * The order a listing answers in.
 *
 * With no key asked for, the view decides, which is the order a completed list has always had and the
 * one a plan or a board is read in — dated rows first, soonest first, then anything undated. A stored
 * manual place leads that order (see `TASK_MANUAL_ORDER`); an explicit sort is the caller's chosen
 * reading and is not second-guessed by a place the reader left behind in another mode.
 */
export function taskOrder(sort: TaskSort | undefined, view: TaskView | undefined): string {
  if (sort) return TASK_SORT_ORDERS[sort]
  const fallback = view === 'completed' ? TASK_SORT_ORDERS.completed : TASK_SORT_ORDERS.due
  return `${TASK_MANUAL_ORDER}, ${fallback}`
}

/** How many rows one page of a backwards read carries, and the size of the newest page `messages` hands back. */
export const MESSAGE_READ_PAGE = 500

/** Every field a model PATCH may name; anything absent leaves its column exactly as the row has it. */
export type ModelPatch = {
  label?: string, model?: string, icon?: string, temperature?: number | null, maxOutputTokens?: number | null,
  reasoning?: AssistantReasoning, contextTokens?: number | null, vision?: boolean, enabled?: boolean,
  purpose?: AssistantModelPurpose, kind?: AssistantModelKind, supportsTools?: boolean,
  noTools?: boolean,
  maxInputTokens?: number | null, topP?: number | null, customParams?: AssistantCustomParam[],
  modalities?: readonly AssistantModelModality[]
  protocol?: AssistantProtocol | null
  /** Null is "no spare"; a value names the model to try when this one cannot answer. */
  fallbackModelId?: string | null
  inputPrice?: number | null
  outputPrice?: number | null
  priceCurrency?: string
  pricePeriods?: AssistantPricePeriod[]
}

/**
 * The patch fields paired with the column each one writes.
 *
 * A partial `UPDATE` has to name columns, so those names come from this fixed list and never from
 * anything the request carried: a caller can only ask for a field the patch type already allows.
 */
export const MODEL_UPDATES: readonly {
  readonly key: keyof ModelPatch
  readonly column: string
  readonly bind: (patch: ModelPatch) => unknown
}[] = [
  { key: 'label', column: 'label', bind: (patch) => patch.label },
  { key: 'model', column: 'model', bind: (patch) => patch.model },
  { key: 'icon', column: 'icon', bind: (patch) => parseAssistantIcon(patch.icon) },
  // Null is a value in each field below rather than an absent patch: it is the reader emptying the box,
  // which for temperature and `maxOutputTokens` hands the model back to the account's own setting.
  { key: 'temperature', column: 'temperature', bind: (patch) => patch.temperature },
  { key: 'maxOutputTokens', column: 'max_output_tokens', bind: (patch) => patch.maxOutputTokens },
  { key: 'reasoning', column: 'reasoning', bind: (patch) => patch.reasoning },
  { key: 'contextTokens', column: 'context_tokens', bind: (patch) => patch.contextTokens },
  { key: 'vision', column: 'vision', bind: (patch) => (patch.vision ? 1 : 0) },
  { key: 'enabled', column: 'enabled', bind: (patch) => (patch.enabled ? 1 : 0) },
  { key: 'purpose', column: 'purpose', bind: (patch) => patch.purpose },
  { key: 'kind', column: 'kind', bind: (patch) => patch.kind },
  { key: 'supportsTools', column: 'supports_tools', bind: (patch) => (patch.supportsTools ? 1 : 0) },
  { key: 'noTools', column: 'no_tools', bind: (patch) => (patch.noTools ? 1 : 0) },
  { key: 'maxInputTokens', column: 'max_input_tokens', bind: (patch) => patch.maxInputTokens },
  { key: 'topP', column: 'top_p', bind: (patch) => patch.topP },
  { key: 'customParams', column: 'custom_params', bind: (patch) => JSON.stringify(parseCustomParams(patch.customParams ?? [])) },
  { key: 'modalities', column: 'modalities', bind: (patch) => JSON.stringify(parseModelModalities(patch.modalities ?? [])) },
  // Null is the reader putting the model back on the provider's own protocol.
  { key: 'protocol', column: 'protocol', bind: (patch) => patch.protocol },
  { key: 'fallbackModelId', column: 'fallback_model_id', bind: (patch) => patch.fallbackModelId },
  { key: 'inputPrice', column: 'input_price', bind: (patch) => patch.inputPrice },
  { key: 'outputPrice', column: 'output_price', bind: (patch) => patch.outputPrice },
  { key: 'priceCurrency', column: 'price_currency', bind: (patch) => patch.priceCurrency },
  { key: 'pricePeriods', column: 'price_periods', bind: (patch) => JSON.stringify(parsePricePeriods(patch.pricePeriods ?? [])) },
]

/**
 * A task row's pending reminders as one comma-separated column.
 *
 * A correlated subquery rather than a second read for the page: a listing already loads tags and step
 * counts, and a third round trip made the statement count grow with every page — the contract
 * `tests/todos-server-filter.test.ts` pins. The `(user_id, task_id)` index answers it per row, and the
 * values are parsed back into instants and sorted, because `group_concat` makes no ordering promise.
 * Fired rows stay out: the panel shows what will happen next.
 */
export const TASK_REMINDER_TIMES = `(
  SELECT group_concat(r.remind_at, ',') FROM todos_reminders r
   WHERE r.user_id = todos_tasks.user_id AND r.task_id = todos_tasks.id AND r.fired_at IS NULL
) AS reminder_times`

/** The instants `TASK_REMINDER_TIMES` packed into one column, or none. */
export function reminderTimesOf(packed: string | null): number[] {
  if (!packed) return []
  return normalizeReminderTimes(packed.split(',').map(Number))
}

/**
 * The step texts a create writes, in the order given and under the task's ceiling.
 *
 * This is the same cleaning `addStep` applies to one text — trim, clip, drop an empty — done before
 * the bulk insert so an empty line never spends a position. The ceiling stops the list rather than
 * refusing it, which is what the per-step loop already did: a create naming more steps than a task
 * may hold keeps the first ones and silently drops the rest.
 */
export function cleanStepTexts(texts: readonly string[]): string[] {
  const out: string[] = []
  for (const text of texts) {
    if (out.length >= MAX_STEPS_PER_TASK) break
    const clean = text.trim().slice(0, MAX_STEP_TEXT_CHARS)
    if (clean) out.push(clean)
  }
  return out
}

/**
 * The ledger's two readings of a task, packed into the columns of the page that lists it.
 *
 * `time_spent_ms` sums the task's closed intervals and `running_since` is the instant of its open one
 * — the two derived fields every task face shows, computed by the same statement that reads the rows
 * rather than by a read per row. That is the whole reason for the shape, and it is the reason a
 * aggregate over an id list is not: a listing already carries the tags and the step counts of its rows,
 * and `tests/todos-server-filter.test.ts` pins the number of statements one page costs. A second read
 * would have to name the page's ids, and ids are chunked at `ID_READ_BATCH` (90) because of the
 * bound-variable ceiling — so a hundred tasks would be *two* aggregate round trips and a thousand would
 * be six. Cut into the page's own select, one hundred tasks and five hundred are the same one statement,
 * which is the contract `tests/todo-time.test.ts` holds this to.
 *
 * The running interval is deliberately absent from the sum: a timer nobody has stopped is not yet a
 * fact, and counting it is how "yesterday" starts growing while nobody watches. It is reported beside
 * the sum instead, so a screen can show both without guessing which one is live.
 *
 * `ux_todos_time_open` makes the open row at most one for the account, so the second subquery returns
 * a scalar by the same guarantee the timer methods rely on.
 */
export const TASK_TIME_ROLLUP = `(
  SELECT COALESCE(SUM(e.end_at - e.start_at), 0) FROM todos_time_entries e
   WHERE e.user_id = todos_tasks.user_id AND e.task_id = todos_tasks.id AND e.end_at IS NOT NULL
) AS time_spent_ms, (
  SELECT o.start_at FROM todos_time_entries o
   WHERE o.user_id = todos_tasks.user_id AND o.task_id = todos_tasks.id AND o.end_at IS NULL
) AS running_since`

/**
 * Attach the face a write lost to the row it landed on, leaving the row untouched when it lost nothing.
 *
 * The store's door answers an unusable icon or colour with null — a field the caller cannot use must
 * not undo the rest of the write — and null is also what clearing a face writes, so the row by itself
 * cannot tell the caller which of the two happened. `droppedFace` is that difference, and it rides only
 * on the row a write returned, never on one read back.
 */
export function withDroppedFace(task: TodoTask, dropped: TaskFaceDrop[]): TodoTask {
  return dropped.length ? { ...task, droppedFace: dropped } : task
}

/**
 * A general patch was asked to finish a task.
 *
 * Finishing is not one column: it files the next occurrence of a repeating task, and only
 * `AssistantStore.completeTask` has ever done that. A caller that wrote `status = 'done'` through
 * `updateTask` moved the row, wrote its event, and left the rhythm dead — the mistake the card's
 * checkbox made before the route's own `completing` branch existed, and what a chat tool, a batch and
 * a CSV import could still make.
 *
 * Thrown rather than downgraded: a missed caller has to show up as a red answer naming the task, not
 * as a second path that runs and means something else. Every caller in this repo goes through
 * `completeTask` now, and a new one that does not is a bug this error reports.
 */
export class TaskCompletionRequiresCompleteTask extends Error {
  constructor(readonly taskId: string) {
    super(
      `Task ${taskId} cannot be finished by a general patch: completing a task goes through `
      + 'AssistantStore.completeTask, the only place the next occurrence of a repeating task is filed.',
    )
    this.name = 'TaskCompletionRequiresCompleteTask'
  }
}

/**
 * The instant `UPCOMING_DAYS` calendar days after the day that ends at `dayEnd`.
 *
 * "The coming week" counts days, not hours. `dayEnd` is the first instant of a reader's next day, and
 * adding 7 × 24 h to it lands an hour inside that eighth day whenever the window crosses a
 * daylight-saving change — the week that follows 8 March 2026 in New York is 167 hours long. So the
 * arithmetic goes the way `dayEnd` itself was made: read the day out of the zone, count days on the
 * calendar, and turn the result back into an instant. A task owed in the hour the arithmetic lost is
 * then in no window, which is what the reader's own calendar says about it.
 */
export function upcomingBoundary(dayEnd: number, timeZone: string): number {
  const parts = getZonedParts(new Date(dayEnd), timeZone)
  const target = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + UPCOMING_DAYS))
  return zonedTimeToUtc(
    target.getUTCFullYear(),
    target.getUTCMonth() + 1,
    target.getUTCDate(),
    0,
    0,
    timeZone,
  ).getTime()
}

export function unreadableStoredCredential(): ApiError {
  return new ApiError(502, 'credential_unreadable', 'A stored credential could not be decrypted. Enter it again.')
}
