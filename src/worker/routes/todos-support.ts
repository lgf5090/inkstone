/** Constants, types, parsing and validation helpers for the to-do routes. */
import { type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { storedObject } from '../lib/json'
import { JSON_BODY_LIMITS } from '../lib/request'
import { mergeSettings } from '@shared/constants'
import { localDate, localDayBounds, parseLocalTime } from '@shared/assistant-time'
import { organizerColorOrNull } from '@shared/organizer-colors'
import { MAX_BATCH_TASKS, COUNTER_KINDS, COUNTER_WINDOW_DAYS, MAX_COUNTER_DAY_AMOUNT, type CounterKind, type FinishDayBucket, MAX_REMINDERS_PER_TASK, MAX_STEPS_PER_TASK, MAX_STEP_TEXT_CHARS, MAX_TAGS_PER_TASK, MAX_TASKS_PER_QUERY, MAX_TIME_ESTIMATE_MS, REMIND_OFFSETS, isTaskSort, isTaskStatsBucket, isTaskView, isTimeEstimateMs, isTodoTimestamp, normalizeReminderTimes, normalizeTagNames, parseRepeatRule, remindAtFor, type RemindOffset, type RepeatRule, type TaskSort, type TaskStatsBucket } from '@shared/todos/model'
import { TASK_STATUSES, type TaskPriority, type TaskStatus } from '@shared/assistant'
import { AssistantStore, TaskRefusal, type TaskQuery } from '../assistant/store'
import { getCounter } from '../todos/counters'
import { addDays, countStatBuckets, isStatsDay, MAX_STATS_BUCKETS } from '../todos/stats'
export const BODY_LIMIT = JSON_BODY_LIMITS.settings

export const TITLE_MAX = 300

export const DESCRIPTION_MAX = 10_000

export type Ctx = Context<AppBindings>

export function store(c: Ctx): AssistantStore {
  return new AssistantStore(c.env.DB, c.get('userId'), c.env)
}

/** The end of the reader's local day, so "today" is theirs and not the server's. */
export function readerDayEnd(timezone: string): number {
  return localDayBounds(timezone).end
}

export function text(value: unknown, max: number, field = 'text'): string {
  if (typeof value !== 'string') throw ApiError.badRequest(`${field} must be text`)
  const trimmed = value.trim()
  if (!trimmed) throw ApiError.badRequest(`${field} is required`)
  if (trimmed.length > max) throw ApiError.badRequest(`${field} is longer than ${max} characters`)
  return trimmed
}

export function optionalText(value: unknown, max: number, field = 'text'): string | undefined {
  if (value === undefined) return undefined
  if (value === null) return ''
  if (typeof value !== 'string') throw ApiError.badRequest(`${field} must be text`)
  const trimmed = value.trim()
  if (trimmed.length > max) throw ApiError.badRequest(`${field} is longer than ${max} characters`)
  return trimmed
}

export function requiredId(value: unknown): string {
  if (!isValidId(value)) throw ApiError.notFound('Not found')
  return value
}

export function asStatus(value: unknown): TaskStatus {
  // Read off the enum the whole app shares, not a re-listed set of words: the moment a status joins
  // `TASK_STATUSES` the route has to accept it, and a hand-copied list here would silently refuse a
  // value the store and the schema already understand (a `cancelled` write rejected with 400 while the
  // row below could hold it). The cast is safe because membership was just proven against the array
  // that defines the union.
  if (typeof value === 'string' && (TASK_STATUSES as readonly string[]).includes(value)) return value as TaskStatus
  throw ApiError.badRequest('Unknown task status.')
}

export function asPriority(value: unknown): TaskPriority {
  if (value === 'low' || value === 'medium' || value === 'high' || value === 'urgent') return value
  throw ApiError.badRequest('Unknown task priority.')
}

export function asBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw ApiError.badRequest(`${field} must be true or false`)
  return value
}

/** A matrix answer: true, false, or null to clear it back to the derived classification. */
export function optionalFlag(value: unknown, field: string): boolean | null {
  if (value === null) return null
  return asBoolean(value, field)
}

/** A whole, non-negative number a focus record is measured in. */
export function numberField(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw ApiError.badRequest(`${field} must be a whole, non-negative number`)
  return value
}

/**
 * A planned duration, in milliseconds — or nothing at all.
 *
 * Absent leaves the task's own estimate alone and null takes it back out, because "nobody estimated"
 * and "the reader estimated zero" are different answers that the worklog has to tell apart. A number is
 * accepted only as a whole count of milliseconds inside {@link MAX_TIME_ESTIMATE_MS}: a fractional or
 * wildly large one is a client that mistyped its unit, and storing it would make every consumption bar
 * on the row read as empty rather than telling the reader what went wrong.
 */
export function asTimeEstimate(value: unknown): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (!isTimeEstimateMs(value)) {
    throw ApiError.badRequest(
      `timeEstimate must be a whole number of milliseconds between 0 and ${MAX_TIME_ESTIMATE_MS}.`,
    )
  }
  return value
}

/** A local date, a local date-time, an instant, or nothing. */
export function parseDue(value: unknown, timezone: string): number | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'number') {
    if (!isTodoTimestamp(value)) throw ApiError.badRequest('That date is outside the supported range.')
    return value
  }
  if (typeof value === 'string') {
    const parsed = parseLocalTime(value, timezone)
    if (parsed === null) throw ApiError.badRequest('That date could not be read.')
    return parsed
  }
  throw ApiError.badRequest('A due date must be text or a number.')
}

export function parseDueOn(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
    || Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
    throw ApiError.badRequest('An all-day due date must be a day like 2026-01-31.')
  }
  return value
}

export function assertTaskDateOrder(startAt: number | null | undefined, dueAt: number | null | undefined): void {
  if (startAt != null && dueAt != null && startAt > dueAt) {
    throw ApiError.badRequest('A task cannot start after its due date.')
  }
}

export function asRepeat(value: unknown): RepeatRule | null {
  if (value === undefined || value === null || value === '') return null
  const parsed = parseRepeatRule(value)
  if (!parsed) throw ApiError.badRequest('A repeat rule needs a frequency of daily, weekly, monthly or yearly.')
  return parsed
}

/**
 * The day a plan names: one calendar date, or `null` for "not today".
 *
 * A day in the past is deliberately allowed. Picking a task into a day that has already happened is a
 * backfilled record — it is not shown in today, because today is compared as a string — and refusing
 * it would lose the fact rather than the membership. What is refused is text that is not a day at all,
 * including a date that does not exist on the calendar.
 */
/** Which side of the shelf a listing parameter names, or none for the ordinary listing. */
export function asShelf(value: string | undefined): boolean | 'any' | undefined {
  if (value === '1' || value === 'true') return true
  return value === 'any' ? 'any' : undefined
}

/**
 * Whether a listing wants a list's sections along with it, where a section is a child list.
 *
 * Absent is the plain reading. Any other word is a 400: a scope silently dropped hands back one
 * collection's rows while the reader asked for a whole group of them, and the page would read as short
 * rather than as wrong. A scope with no list is refused for the same family of reason — there is no
 * collection whose sections it could mean.
 */
export function listScope(value: string | undefined, list: string | undefined): boolean | undefined {
  if (value === undefined || value === '') return undefined
  if (value !== 'subtree') throw ApiError.badRequest('A list scope is either `subtree` or absent.')
  if (list === undefined || list === 'none') {
    throw ApiError.badRequest('A scope of `subtree` names the list it is the subtree of.')
  }
  return true
}

export function plannedDay(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !isStatsDay(value)) {
    throw ApiError.badRequest('A planned day must be a date like 2026-01-31, or null.')
  }
  return value
}

/**
 * The reminders a task request names: absolute instants, at most five, ascending and deduplicated.
 *
 * Absolute times rather than offsets from the due date, because a reminder is a fact about when to
 * speak and not about what the due date happens to be: moving the date later must not silently move
 * every reminder the reader set. The presets in the editor are a form shortcut that computes these
 * instants before saving. A list longer than the ceiling is refused rather than trimmed — silently
 * dropping the sixth would tell the reader it was saved.
 */
export function reminderTimes(value: unknown): number[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw ApiError.badRequest('Reminders must be a list of instants.')
  for (const entry of value) {
    if (!isTodoTimestamp(entry)) {
      throw ApiError.badRequest('Each reminder must be a supported millisecond timestamp.')
    }
  }
  const unique = new Set(value.map((entry) => Math.trunc(entry)))
  if (unique.size > MAX_REMINDERS_PER_TASK) {
    throw ApiError.badRequest(`A task can carry at most ${MAX_REMINDERS_PER_TASK} reminders.`)
  }
  return normalizeReminderTimes(value)
}

/**
 * A reminder offset the request named, as the absolute instants the store takes.
 *
 * `none` is an explicit empty answer rather than a missing one — it suppresses the account's default.
 * The four real offsets are measured from this task's due date, so without one there is no instant.
 */
export function reminderOffsetTimes(value: unknown, dueAt: number | null): number[] {
  if (typeof value !== 'string' || !REMIND_OFFSETS.includes(value as RemindOffset)) {
    throw ApiError.badRequest('A reminder offset must be none, due, 15m, 1h or 1d.')
  }
  const at = remindAtFor(dueAt, value as RemindOffset)
  return at === null ? [] : [at]
}

/**
 * The reminder a create writes when the body named neither a list nor an offset.
 *
 * The account's to-do default is an offset, measured once against this task's own due date: editing
 * the date later must not move a reminder the reader has already been given. A task with no date has
 * nothing to measure from, and a reader who never chose a default has null, so both get no reminder.
 */
export function defaultReminderTimes(settingsRaw: string, dueAt: number | null): number[] {
  if (dueAt === null) return []
  const offset = mergeSettings(storedObject(settingsRaw)).todo.defaultRemind
  const at = offset === null ? null : remindAtFor(dueAt, offset)
  return at === null ? [] : [at]
}

export async function listRef(s: AssistantStore, value: unknown): Promise<string | null> {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw ApiError.badRequest('A list must be named by id.')
  const found = await s.resolveTaskList(value)
  if (!found) throw ApiError.badRequest('That list does not exist.')
  return found.id
}

export async function projectRef(s: AssistantStore, value: unknown): Promise<string | null> {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') throw ApiError.badRequest('A project must be named by id.')
  const found = await s.resolveProject(value)
  if (!found) throw ApiError.badRequest('That project does not exist.')
  return found.id
}

export function optionalId(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string' || !isValidId(value)) throw ApiError.badRequest(`${field} must be an id.`)
  return value
}

export function stepTexts(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw ApiError.badRequest('Steps must be a list of texts.')
  }
  if (value.length > MAX_STEPS_PER_TASK) {
    throw ApiError.badRequest(`A task can carry at most ${MAX_STEPS_PER_TASK} steps.`)
  }
  return value.map((entry) => entry.trim().slice(0, MAX_STEP_TEXT_CHARS)).filter(Boolean)
}

/**
 * The dependency list a request names, judged by the same rule the store enforces.
 *
 * The route asks it so a bad set is a 400 with the store's own sentence rather than a 500 — the store
 * re-checks on the write, because the assistant's tools and the MCP surface come in through it and must
 * not get a weaker answer. `selfId` is the task being edited, or '' for a create, whose id nothing
 * knows yet; a new row cannot already wait on itself.
 */
export async function taskDepends(s: AssistantStore, value: unknown, selfId: string): Promise<string[] | undefined> {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw ApiError.badRequest('dependsOn must be a list of task ids.')
  }
  try {
    return await s.checkedTaskDeps(selfId, value as string[])
  } catch (error) {
    if (error instanceof TaskRefusal) throw ApiError.badRequest(error.message)
    throw error
  }
}

/**
 * The parent a request names, judged by the same rule the store enforces.
 *
 * `null` is the reader putting the row back at the top — an answer rather than an absence, so it travels
 * as null and not as "nothing said". A bad id is a 400 with the store's own sentence, the way a bad
 * dependency set is; `selfId` is '' for a create, whose id nothing knows yet.
 */
export async function taskParent(s: AssistantStore, value: unknown, selfId: string): Promise<string | null | undefined> {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') throw ApiError.badRequest('parentId must name a task or be null.')
  try {
    return await s.checkedTaskParent(selfId, value)
  } catch (error) {
    if (error instanceof TaskRefusal) throw ApiError.badRequest(error.message)
    throw error
  }
}

export function tagNames(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) && typeof value !== 'string') throw ApiError.badRequest('Tags must be a list of names.')
  const names = normalizeTagNames(value, Number.MAX_SAFE_INTEGER)
  if (names.length > MAX_TAGS_PER_TASK) {
    throw ApiError.badRequest(`A task can carry at most ${MAX_TAGS_PER_TASK} tags.`)
  }
  return names
}

/**
 * The ids a batch names: one to a hundred strings, in the order given, each once.
 *
 * A repeated id is one task, and completing or deleting it twice is not what the caller meant. The
 * ceiling is measured before deduplication, so a request that names 101 copies of one id is refused
 * rather than quietly answered — the limit is about what the client sent, not about what survived.
 */
export function batchIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw ApiError.badRequest('A batch needs at least one task id.')
  }
  if (value.length > MAX_BATCH_TASKS) {
    throw ApiError.badRequest(`A batch may name at most ${MAX_BATCH_TASKS} tasks.`)
  }
  const ids: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') throw ApiError.badRequest('Each task id must be text.')
    if (seen.has(entry)) continue
    seen.add(entry)
    ids.push(entry)
  }
  return ids
}

/**
 * The revision a conditional write names.
 *
 * `If-Match` wins over a body field: it is the standard place for a precondition, and a client library
 * that adds the header must not be overruled by a body a caller forgot to update. `*` means "some live
 * row", which every route here already requires. A header the route cannot read is a 400 rather than an
 * unconditional write — silently dropping a guard is how the lost update came back.
 */
export function requestRevision(c: Ctx, body: Record<string, unknown>): number | undefined {
  const header = c.req.header('If-Match')
  if (header !== undefined) {
    const value = header.trim()
    if (value === '*') return undefined
    const match = /^(?:W\/)?"?(\d+)"?$/.exec(value)
    const rev = match ? Number(match[1]) : Number.NaN
    if (!Number.isSafeInteger(rev) || rev < 1) {
      throw ApiError.badRequest('If-Match must name a task revision.')
    }
    return rev
  }
  const rev = body.rev
  if (rev === undefined || rev === null) return undefined
  if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 1) {
    throw ApiError.badRequest('rev must be the task revision.')
  }
  return rev
}

/**
 * The revision each row of a batch was read at, keyed by task id.
 *
 * A batch carries many revisions and one header cannot name them, so the map is the body's own shape.
 * A row whose revision does not match is a failure of that row, not of the batch: the same per-row
 * answer a missing id already gets.
 */
export function batchRevisions(value: unknown): Map<string, number> {
  const revisions = new Map<string, number>()
  if (value === undefined || value === null) return revisions
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw ApiError.badRequest('A batch revision map must be an object keyed by task id.')
  }
  for (const [id, rev] of Object.entries(value)) {
    if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 1) {
      throw ApiError.badRequest('Each batch revision must be a task revision.')
    }
    revisions.set(id, rev)
  }
  return revisions
}

/** The 409 a guarded write answers with when the row moved: the store's own shape for a single task. */
export function revisionConflict(id: string, rev: number | undefined): ApiError {
  return ApiError.conflict('The task changed since it was read. Reload it and try again.', { id, rev })
}

/** The flag a star batch sets. Absent means "star them", which is the gesture the bar offers. */
/**
 * A batch's on/off target, in the two shapes a client actually sends.
 *
 * `value` arrives as a JSON boolean from the app and as the string a form or a script writes, and
 * `undefined` is the answer a bare "do it" gesture means: star a batch, archive a batch. `what` names
 * the operation in the refusal, because a message that blames the wrong control is a dead end.
 */
export function asBatchFlag(value: unknown, what: string): boolean {
  if (value === undefined || value === null || value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  throw ApiError.badRequest(`A ${what} batch takes true or false.`)
}

export function batchStarValue(value: unknown): boolean {
  return asBatchFlag(value, 'star')
}

/**
 * A list's or task's colour: one of the shared palette, or a hex the reader mixed themselves.
 *
 * Exported beside the icon validator below because the task routes judge the same two columns the
 * list and tag routes do, and a second copy of the rule would eventually disagree with this one.
 */
export function colorValue(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string') throw ApiError.badRequest('A colour must be text.')
  const colour = organizerColorOrNull(value)
  if (!colour) throw ApiError.badRequest('That colour is not one of the palette.')
  return colour
}

/**
 * A list's or task's icon: one emoji, or the name of an icon the picker offers.
 *
 * Deliberately not `normalizeOrganizerIcon`, whose 8-unit ceiling is sized for the emoji a folder
 * stores — an icon name such as `Briefcase` is longer than that, and truncating it would leave a
 * value no picker could ever produce again. Exported for the same reason as the colour validator:
 * one rule for the list, the tag and the task faces.
 */
export function iconValue(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string') throw ApiError.badRequest('An icon must be text.')
  const icon = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (icon.length > 40) throw ApiError.badRequest('That icon name is too long.')
  return icon || null
}

// ------------------------------------------------------------------- tasks

/**
 * The listing a request is asking for, in the shape the store reads it.
 *
 * Every filter the to-do app's screen can state is a parameter here, and this is the only place that
 * decides whether a parameter is one the app has a meaning for: an unreadable status, sort or date is a
 * 400 rather than a filter quietly dropped, because a listing that ignores the condition it was given
 * answers a different question than the one the reader asked.
 *
 * A completion window belongs to the finished view alone. On any other view it would either be dropped
 * (answering the unfiltered question) or empty the page (every open row has no completion day), so it is
 * refused there instead.
 */
export function listingQuery(c: Ctx, timezone: string, dayEnd: number, today: string): TaskQuery {
  const list = c.req.query('list')
  const tag = c.req.query('tag')
  const priority = c.req.query('priority')
  const namedView = c.req.query('view')
  // A view word this build does not know is refused like any other unreadable filter: falling back to
  // the unfiltered listing would answer a different question than the one the caller asked.
  if (namedView !== undefined && namedView !== '' && !isTaskView(namedView)) {
    throw ApiError.badRequest('Unknown task view.')
  }
  const view = isTaskView(namedView) ? namedView : 'all'
  const completedFrom = completionDay(c.req.query('completedFrom'), 'completedFrom')
  const completedTo = completionDay(c.req.query('completedTo'), 'completedTo')
  if ((completedFrom !== undefined || completedTo !== undefined) && view !== 'completed') {
    throw ApiError.badRequest('A completion window only applies to the completed view.')
  }
  const limit = Number(c.req.query('limit'))
  const offset = Number(c.req.query('offset'))
  return {
    status: taskStatusFilter(c.req.query('status')),
    view,
    // The inbox is a collection with no row behind it, so the address spells it `none` rather than
    // leaving the parameter out, which would mean "any list".
    listId: list === undefined ? undefined : list === 'none' ? null : requiredId(list),
    // `scope=subtree` is how the list page asks for its sections too, where a section is a child list.
    // It is refused without a list and refused for any other word: a scope that was silently ignored
    // would answer for one collection while the reader asked about a whole group of them.
    listSubtree: listScope(c.req.query('scope'), list),
    tagId: tag ? requiredId(tag) : undefined,
    priority: priority ? asPriority(priority) : undefined,
    starred: c.req.query('starred') === '1' ? true : undefined,
    // `archived=1` asks for the shelf, `archived=any` for both sides of it. Anything else — including a
    // word nobody spelled — means the ordinary listing, because widening what a reader sees has to be
    // something they asked for, not a fallback for a malformed parameter.
    archived: asShelf(c.req.query('archived')),
    query: c.req.query('q')?.trim().slice(0, 200) || undefined,
    dueFrom: optionalDue(c.req.query('dueFrom'), timezone),
    dueTo: optionalDue(c.req.query('dueTo'), timezone),
    completedFrom,
    completedTo,
    sort: asSort(c.req.query('sort')),
    limit: Number.isFinite(limit) ? Math.max(1, Math.min(MAX_TASKS_PER_QUERY, Math.trunc(limit))) : undefined,
    offset: Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : undefined,
    dayEnd,
    // The one day the today view adds its picked rows by. Handed to the listing and the counts from
    // the same request, so the badge cannot be a day ahead of the page it opens.
    today,
    // The zone behind that day, so the three reads below cut their windows by one answer too.
    zone: timezone,
  }
}

export function statsWindow(c: Ctx, timezone: string): { from: string; to: string; bucket: TaskStatsBucket } {
  const today = localDate(Date.now(), timezone)
  const to = c.req.query('to') || today
  if (!isStatsDay(to)) throw ApiError.badRequest('A statistics range must end on a date like 2026-01-31.')
  const from = c.req.query('from') || addDays(to, -29)
  if (!isStatsDay(from)) throw ApiError.badRequest('A statistics range must start on a date like 2026-01-31.')
  if (from > to) throw ApiError.badRequest('A statistics range cannot start after it ends.')
  const bucket = c.req.query('bucket') ?? 'day'
  if (!isTaskStatsBucket(bucket)) throw ApiError.badRequest('A bucket must be day, week or month.')
  return { from, to, bucket }
}

/**
 * The window a statistics read asks for, with its span bounded.
 *
 * The span is the one parameter nobody checked, and it is the one that decides how big the answer is:
 * this read emits a bucket per day, week or month, and the arithmetic that emits them costs per bucket.
 * Measured against the real builders, a day-bucket range from 1900 to 2100 is 73 050 buckets — a
 * 7 379 780-byte answer and ~309 ms of pure computation before D1 is asked anything at all. The UI only
 * offers presets, but `todo-address.ts` reads `from`, `to` and `bucket` out of the address bar with
 * format-only validation, so that range is a URL someone can paste and the assistant can build, which is
 * also why the ceiling belongs server-side rather than in the picker (AGENTS.md rule 1).
 *
 * The ceiling is counted in buckets and differs per bucket, because buckets are what the answer carries.
 * Above it the request is a 400 that names the coarser reading — a silently narrowed window would answer
 * a different question than the one asked (rule 2).
 */
export function statsRange(c: Ctx, timezone: string): { from: string; to: string; bucket: TaskStatsBucket } {
  const range = statsWindow(c, timezone)
  const buckets = countStatBuckets(range.from, range.to, range.bucket)
  if (buckets > MAX_STATS_BUCKETS[range.bucket]) {
    throw ApiError.badRequest(
      `A ${range.bucket} statistics range spans at most ${MAX_STATS_BUCKETS[range.bucket]} buckets; this one spans ${buckets}.`
      + ' Use a coarser bucket or a narrower window.',
    )
  }
  return range
}

/** The day a close-out reads: the one the address names, or the account's own today. */
export function finishDayQuery(c: Ctx, timezone: string): string {
  const day = c.req.query('day') || localDate(Date.now(), timezone)
  if (!isStatsDay(day)) throw ApiError.badRequest('An end-of-day pass reads one date like 2026-01-31.')
  return day
}

/**
 * How many rows one bucket carries.
 *
 * A close-out is a screen of decisions, not a report, so the ceiling is the listing's own. What a reader
 * cannot see here is counted into `more` beside it: fifty of ninety finished tasks would otherwise read
 * as a day that held fifty.
 */
export function finishDayLimit(c: Ctx): number {
  const asked = Number(c.req.query('limit'))
  return Number.isFinite(asked) && asked >= 1 ? Math.min(MAX_TASKS_PER_QUERY, Math.trunc(asked)) : MAX_TASKS_PER_QUERY
}

/** One bucket: the rows the page carries, and how many the account held behind them. */
export async function finishBucket(s: AssistantStore, query: TaskQuery, limit: number): Promise<FinishDayBucket> {
  const [rows, total] = await Promise.all([s.listTasks({ ...query, limit }), s.countTasks(query)])
  return { rows, more: Math.max(0, total - rows.length) }
}

/** One page of the trash, newest deletion first; `total` counts the whole trash, not the page. */
export function trashPageQuery(c: Ctx): { limit?: number; offset?: number } {
  const limit = Number(c.req.query('limit'))
  const offset = Number(c.req.query('offset'))
  return {
    limit: Number.isFinite(limit) ? Math.max(1, Math.min(MAX_TASKS_PER_QUERY, Math.trunc(limit))) : undefined,
    offset: Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : undefined,
  }
}

/**
 * Where a move wants the task: before this row, or at the end with null.
 *
 * The anchor is required rather than optional, because an absent field would make an empty body mean
 * "append" — silently moving a task the caller forgot to describe. A missing anchor is a 400, the
 * same way a malformed one is.
 */
export function moveAnchor(value: unknown, taskId: string): string | null {
  if (value === undefined) throw ApiError.badRequest('A move needs beforeId, or null for the end.')
  if (value === null) return null
  if (!isValidId(value)) throw ApiError.badRequest('beforeId must be a task id, or null.')
  if (value === taskId) throw ApiError.badRequest('A task cannot be placed before itself.')
  return value
}

/**
 * Where a PATCH wants the list in the order, read from the body.
 *
 * The store only truncates what it is handed and binds the answer to an INTEGER column, and
 * `Math.trunc(NaN)` is NaN — so the route says no first: a finite, whole, non-negative number, or a
 * 400 naming the field. Absent is not a move. Same grammar as `stepPlacement` for a step.
 */
export function listPosition(body: Record<string, unknown>): number | undefined {
  const value = body.position
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw ApiError.badRequest('position must be a whole list number from zero.')
  }
  return value
}

/**
 * What a habit asks of a day: a whole number of its own unit, or null for no target at all.
 *
 * Three states because the editor's three gestures reach the same field — absent is "leave the target
 * alone", null is "the reader cleared it" — and folding the second into the first is how a clear silently
 * keeps the old number.
 */
export function asCounterGoal(value: unknown): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_COUNTER_DAY_AMOUNT) {
    throw ApiError.badRequest(`A habit target is a whole number from 0 to ${MAX_COUNTER_DAY_AMOUNT}.`)
  }
  return value
}

/**
 * The kind a request names, read off the shared enum.
 *
 * A habit created without one counts taps, which is what a reader means by a checkbox; a kind the app
 * does not have is refused by name rather than folded into the nearest one, because a "remind me every
 * N minutes" habit accepted as a counter would be a silent promise nobody keeps.
 */
export function asCounterKind(value: unknown): CounterKind {
  if (value === undefined) return 'clicks'
  if (typeof value === 'string' && (COUNTER_KINDS as readonly string[]).includes(value)) return value as CounterKind
  throw ApiError.badRequest('A habit counts taps or seconds.')
}

/** How much one press adds or takes back, in the habit's unit. Zero is not a press. */
export function counterDelta(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw ApiError.badRequest('A habit tap is a whole number.')
  if (value === 0) throw ApiError.badRequest('A tap of nothing changes nothing.')
  if (Math.abs(value) > MAX_COUNTER_DAY_AMOUNT) {
    throw ApiError.badRequest(`One tap reaches at most ${MAX_COUNTER_DAY_AMOUNT} times or seconds.`)
  }
  return value
}

/**
 * The day a tap lands on: the reader's today, or the day they name for one they forgot.
 *
 * A habit cannot be tapped on a day that has not arrived, and a back-fill stops where the screen's own
 * window stops — a day the habits page cannot draw is a day nobody can reach again, so writing one would
 * be filing a record into the dark.
 */
export function counterDay(value: unknown, today: string): string {
  if (value === undefined) return today
  if (typeof value !== 'string' || !isStatsDay(value)) throw ApiError.badRequest('A habit day is a date like 2026-01-31.')
  if (value > today) throw ApiError.badRequest('A habit cannot be tapped on a day that has not arrived.')
  if (value < addDays(today, -(COUNTER_WINDOW_DAYS - 1))) {
    throw ApiError.badRequest(`A habit back-fill reaches back ${COUNTER_WINDOW_DAYS} days at most.`)
  }
  return value
}

/**
 * The habit a stopwatch runs on, or the refusal for one that counts taps.
 *
 * The kind is asked here rather than left to the store because "start the timer" on a tap habit is not a
 * row the ledger cannot hold — it is a request the screen should never have offered, and a 400 naming it
 * is the answer that says what happened.
 */
export async function timerHabit(c: Ctx): Promise<string> {
  const id = requiredId(c.req.param('id'))
  const existing = await getCounter(c.env.DB, c.get('userId'), id)
  if (!existing) throw ApiError.notFound('Habit not found')
  if (existing.kind !== 'stopwatch') throw ApiError.badRequest('Only a habit that counts seconds can run a timer.')
  return id
}

/**
 * Where a step move wants the row, read from a PATCH body.
 *
 * `position` is the zero-based index the step lands on after the move, and `beforeStepId` is the
 * sibling it should sit before (`null` is the end) — the same anchor folders take. Naming both leaves
 * two answers to one question, so it is refused; naming neither is not a move and answers null. The
 * index is validated here and clamped by the store, because a place past the end is the last place.
 */
export function stepPlacement(body: Record<string, unknown>): { beforeStepId: string | null } | { position: number } | null {
  const numbered = body.position !== undefined
  const anchored = body.beforeStepId !== undefined
  if (!numbered && !anchored) return null
  if (numbered && anchored) throw ApiError.badRequest('A step move names position or beforeStepId, not both.')
  if (numbered) {
    const value = body.position
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw ApiError.badRequest('position must be a whole step number from zero.')
    }
    return { position: value }
  }
  const value = body.beforeStepId
  if (value === null) return { beforeStepId: null }
  if (!isValidId(value)) throw ApiError.badRequest('beforeStepId must be a step id, or null.')
  return { beforeStepId: value }
}

export function taskStatusFilter(value: string | undefined): TaskQuery['status'] {
  if (!value || value === 'all' || value === 'open') return (value ?? 'all') as TaskStatus | 'open' | 'all'
  // One status answers with the single-value form, several with the set; either way an unknown word is a
  // refusal and not a filter that happens to match everything.
  const wanted = [...new Set(value.split(',').map((entry) => entry.trim()).filter(Boolean))].map(asStatus)
  return wanted.length > 1 ? wanted : wanted[0] ?? 'all'
}

/** A due bound: a local date, a local date-time, or nothing at all. */
export function optionalDue(value: string | undefined, timezone: string): number | undefined {
  if (value === undefined || value === '') return undefined
  // `parseDue` reads a blank as "no date", which is the parameter being absent; a date it cannot read at
  // all is the 400 it throws rather than a filter that silently matches everything.
  return parseDue(value, timezone) ?? undefined
}

/**
 * A completion bound: one account-zone calendar day, or nothing at all.
 *
 * No range check is made on the pair — a window that ends before it starts matches no row, and saying
 * "nothing was finished then" is the honest answer to a question with nothing in it, not a 400.
 */
export function completionDay(value: string | undefined, field: string): string | undefined {
  if (value === undefined || value === '') return undefined
  if (!isStatsDay(value)) throw ApiError.badRequest(`${field} must be a date like 2026-01-31.`)
  return value
}

/** The order the caller asked the listing to be read in, or none. */
export function asSort(value: string | undefined): TaskSort | undefined {
  if (value === undefined || value === '') return undefined
  if (!isTaskSort(value)) throw ApiError.badRequest('A sort must be due, priority, created or completed.')
  return value
}
