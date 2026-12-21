/**
 * The to-do app's HTTP surface.
 *
 * Static paths are registered before `/:id`, because Hono matches in registration order and `/lists`
 * would otherwise be read as the id of a task called "lists". Everything below `use` requires a
 * session, every mutating method spends the caller's write budget, and every query goes through the
 * store, which scopes by the account the session named — an id from another account is a 404 rather
 * than a 403, because a refusal that confirms an id exists is still a leak.
 *
 * Validation lives here rather than in the store: the store's job is the rules that must hold whatever
 * the caller sent, while "a title is required and at most 300 characters" is a property of the request.
 * The task list itself is shared with the assistant's tools, which call the same store methods.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { spendTodoReadBudget, spendTodoWriteBudget } from './todo-budget'
import { registerTodoTimeRoutes } from './todo-time'
import { registerTodoFeedOwnerRoutes } from './todo-feed-owner'
import { readJson } from '../lib/request'
import { requireAuth } from '../middleware/auth'
import { localDate, parseLocalTime } from '@shared/assistant-time'
import { MAX_COUNTERS_PER_ACCOUNT, WORKLOG_DIMENSIONS, WORKLOG_GROUP_LIMIT, type WorklogDimension, MAX_LIST_NAME_CHARS, MAX_REMINDERS_PER_TASK, MAX_SNOOZE_MINUTES, MAX_STEP_TEXT_CHARS, MAX_TAG_NAME_CHARS, MIN_SNOOZE_MINUTES, isTaskBatchRequestOp, normalizeTagNames, snoozeMinutesOrNull, type TaskBatchDone, type TodoTask } from '@shared/todos/model'
import { isTaskDone } from '@shared/todos/status'
import { type TaskPriority } from '@shared/assistant'
import { runIdempotent } from '../mcp/operations'
import { syncTodoCompletionToCard } from '../project/enhance'
import { addCounterTick, createCounter, deleteCounter, getCounter, loadCounterReadings, startCounterTimer, stopCounterTimer, updateCounter } from '../todos/counters'
import { addDays, loadTodoStats } from '../todos/stats'
import { buildTodoExportCsv, buildTodoExportJson, collectExportTasks, TodoExportTooLarge } from '../todos/export-tasks'
import { listTaskEvents } from '../todos/events'
import { loadTrackedTotals, loadWorklog } from '../todos/worklog'
import { focusRunProblem, focusTaskOwned, loadFocusStats, recordFocusRun } from '../todos/focus'
import { isFocusRunKind } from '@shared/todos/model'
import { BODY_LIMIT, DESCRIPTION_MAX, TITLE_MAX, asBatchFlag, asBoolean, asCounterGoal, asCounterKind, asPriority, asRepeat, asStatus, asTimeEstimate, assertTaskDateOrder, batchIds, batchRevisions, batchStarValue, colorValue, counterDay, counterDelta, defaultReminderTimes, finishBucket, finishDayLimit, finishDayQuery, iconValue, listPosition, listRef, listingQuery, moveAnchor, numberField, optionalFlag, optionalId, optionalText, parseDue, parseDueOn, plannedDay, projectRef, readerDayEnd, reminderOffsetTimes, reminderTimes, requestRevision, requiredId, revisionConflict, statsRange, statsWindow, stepPlacement, stepTexts, store, tagNames, taskDepends, taskParent, text, timerHabit, trashPageQuery } from './todos-support'
/**
 * How many writes one account may land in a minute, shared by every mutating route in this file.
 *
 * The bucket is the isolate's own: `lib/rate-limit.ts` keeps it in memory, so a cold isolate starts
 * counting again and two warm isolates each hold a full budget. That makes this a brake on a runaway
 * client — a retry loop, a scripted burst — and not a defence against abuse spread across regions. The
 * D1-backed `lib/throttle.ts` would be that defence, at the price of a database write in front of every
 * checkbox, so it stays on the paths where an attempt is genuinely expensive.
 *
 * 60 is someone working fast: ticking tasks off, retitling, moving one between lists and creating a
 * couple, all within a minute of tapping, lands well under it. A client that cannot stay under it is not
 * a person. Reads are unmetered because the app reloads the list whenever it comes back to the
 * foreground, and a limit there would only break the reader's own view.
 */
export { WRITE_BUDGET_PER_MINUTE } from './todo-budget'

export const todoRoutes = new Hono<AppBindings>()

todoRoutes.use('*', requireAuth)

/**
 * Spends the caller's write budget before any mutation runs.
 *
 * Mounted after `requireAuth` so the caller is known by the time a bucket is picked, and it spends even
 * when the handler then rejects the body — a client hammering invalid writes is exactly what this is
 * for. Ordered before every route, so a task, a list, a tag and a step come off the same budget.
 */
todoRoutes.use('*', async (c, next) => {
  const method = c.req.method.toUpperCase()
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') spendTodoWriteBudget(c.get('userId'))
  await next()
})

/**
 * The window and granularity a request names, read and no further judged.
 *
 * `from` and `to` are calendar days in the account's zone, both inclusive; missing values mean the last
 * 30 days, with `to` measured from the day the request lands on. A day that does not exist (30 February)
 * or a range that runs backwards is a 400 rather than an empty answer, because the reader asked a
 * different question than the one an empty range would answer. The comparison is lexical, which is exact
 * for `YYYY-MM-DD` and needs no zone arithmetic.
 *
 * How long the window may be is not decided here: `statsRange` adds that on for the reads whose answer
 * grows with the window, and the worklog, which reads one row per account day at most, is bounded by the
 * `eachDay` ceiling inside its own module.
 */
export { MAX_STATS_RANGE_DAYS } from '../todos/stats'

/** Reads one of the statistics screens may spend in a minute. */
export { READ_BUDGET_PER_MINUTE } from './todo-budget'

todoRoutes.get('/', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const dayEnd = readerDayEnd(settings.timezone)
  const today = localDate(Date.now(), settings.timezone)
  const query = listingQuery(c, settings.timezone, dayEnd, today)
  // The page, its count and the sidebar numbers are three reads of the same account and no shared
  // transaction: a listing is allowed to be one write behind, and saying so is better than a fourth
  // round trip made while the reader waits.
  const [tasks, total, counts] = await Promise.all([
    s.listTasks(query),
    s.countTasks(query),
    s.taskCounts(dayEnd, today, settings.timezone),
  ])
  return c.json({ tasks, total, counts, dayEnd, timezone: settings.timezone })
})

/**
 * The sidebar's three numbers, on their own.
 *
 * The listing carries `counts`, `dayEnd` and `timezone` beside its rows, and for a while the app asked
 * for a page of one task after every write just to read those three back — a whole row and the filter it
 * was counted under, dragged along for a badge. This route runs the same aggregate the listing runs,
 * through the same `s.taskCounts`, and returns nothing else. It is a read, so it spends no write budget:
 * the brake above only fires for a method that changes something, and this one is called after every
 * change that did.
 *
 * Registered before `/:id`, like `/stats` and `/worklog`: "counts" is a route, not a task called counts.
 */
todoRoutes.get('/counts', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const dayEnd = readerDayEnd(settings.timezone)
  // The same day the listing would have cut its badges by, so a refresh cannot print a number one day
  // ahead of the page it sits beside.
  const today = localDate(Date.now(), settings.timezone)
  return c.json({
    counts: await s.taskCounts(dayEnd, today, settings.timezone),
    dayEnd,
    timezone: settings.timezone,
  })
})

/**
 * The whole of the account's to-do list, as a file the reader keeps.
 *
 * The app has always been able to read its tasks in a page at a time and never able to hand them over:
 * the statistics file is an aggregate of the work, not the work, and the scheduled backup does not read a
 * `todos_*` table at all. This is the read half of that gap. The document is built in
 * `todos/export-tasks`, which owns the paging, the ceiling and the importer's column vocabulary; this
 * handler only answers with it, as an attachment, and picks the format.
 *
 * A read, so it spends no write budget — but it walks the account's rows a page at a time, which is more
 * work than any other read here, so it is bounded by that module's own ceiling rather than by the
 * listing's page size. Registered before `/:id`: "export" is a route, not a task called export.
 */
todoRoutes.get('/export', async (c) => {
  const s = store(c)
  const format = c.req.query('format') ?? 'json'
  if (format !== 'json' && format !== 'csv') {
    throw ApiError.badRequest('An export is written as json or csv.')
  }
  const settings = await s.getSettings()
  const [{ tasks, truncated }, lists, archivedLists] = await Promise.all([
    collectExportTasks(s),
    s.listTaskLists(),
    s.listTaskLists({ archived: true }),
  ])
  const names = new Map([...lists, ...archivedLists].map((list) => [list.id, list.name]))
  const exportedAt = Date.now()
  const filename = `inkstone-todos-${localDate(exportedAt, settings.timezone)}.${format}`
  const body = (() => {
    if (format !== 'csv') return buildTodoExportJson(tasks, { exportedAt, timezone: settings.timezone, truncated })
    try {
      // The CSV has nowhere to say "this is only part of the account", so an account past the ceiling is
      // refused by name rather than answered with a short file that reads as a complete one.
      return buildTodoExportCsv(tasks, {
        timezone: settings.timezone,
        truncated,
        listName: (task) => (task.listId === null ? null : names.get(task.listId) ?? null),
      })
    } catch (error) {
      if (error instanceof TodoExportTooLarge) throw ApiError.badRequest(error.message)
      throw error
    }
  })()
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      // The document is the account's own text, so nothing may hold a copy of it on the way out.
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

/**
 * The statistics screen's one read.
 *
 * Registered before `/:id` so "stats" is a route and not a task id. Validation and the account's zone
 * are all this handler adds; the rows, the arithmetic and the day boundaries live in `todos/stats`, which
 * keeps every query out of the route file.
 */
todoRoutes.get('/stats', async (c) => {
  // A read this wide spends the read budget: it is unmetered otherwise, and a loop over a
  // deliberately wide range is a way to make one account's screen slow for everyone on the isolate.
  spendTodoReadBudget(c.get('userId'))
  const settings = await store(c).getSettings()
  const range = statsRange(c, settings.timezone)
  const stats = await loadTodoStats(c.env.DB, c.get('userId'), {
    ...range,
    timezone: settings.timezone,
    now: Date.now(),
  })
  return c.json(stats)
})

/**
 * The worklog: where the hours went, over the same window the statistics read.
 *
 * A second endpoint rather than more fields on the first: the statistics replay the plate's rows and
 * this sums the ledger, and the two answer about different things — an account can hold forty hours in
 * a week whose tasks were mostly closed later. Folding them would make one number answer two questions,
 * and one request would always be paying for the half the screen did not show.
 *
 * It reads the window unbounded (`statsWindow`) and not bounded (`statsRange`), because its own answer
 * grows one row per account day and `todos/worklog` cuts that at `eachDay`'s ceiling. The statistics
 * answer had no such cut, which is the difference the span ceiling is for.
 */
todoRoutes.get('/worklog', async (c) => {
  // A read this wide spends the read budget: it is unmetered otherwise, and a loop over a
  // deliberately wide range is a way to make one account's screen slow for everyone on the isolate.
  spendTodoReadBudget(c.get('userId'))
  const settings = await store(c).getSettings()
  const range = statsWindow(c, settings.timezone)
  const asked = c.req.query('group')
  if (asked !== undefined && !(WORKLOG_DIMENSIONS as readonly string[]).includes(asked))
    throw ApiError.badRequest('The worklog groups by list, tag or task.')
  return c.json(await loadWorklog(c.env.DB, c.get('userId'), {
    from: range.from,
    to: range.to,
    dimension: (asked ?? 'list') as WorklogDimension,
    limit: WORKLOG_GROUP_LIMIT,
  }))
})

/**
 * The focus history for the statistics window, plus today's reading even when the window excludes it.
 *
 * A record is written by the overlay at the end of every phase, so a break or a skipped block is part
 * of the history rather than an absence the statistics would have to infer.
 */
todoRoutes.get('/focus', async (c) => {
  const settings = await store(c).getSettings()
  const range = statsWindow(c, settings.timezone)
  return c.json(await loadFocusStats(c.env.DB, c.get('userId'), {
    from: range.from,
    to: range.to,
    timezone: settings.timezone,
    now: Date.now(),
  }))
})

/** One finished focus phase. The account zone is read here; the client never names the day. */
todoRoutes.post('/focus', async (c) => {
  const settings = await store(c).getSettings()
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const kind = body.kind
  if (!isFocusRunKind(kind)) throw ApiError.badRequest('A focus record names a work block or a break.')
  const taskId = body.taskId === null || body.taskId === undefined
    ? null
    : optionalId(body.taskId, 'taskId') ?? null
  const input = {
    taskId,
    kind,
    startedAt: numberField(body.startedAt, 'startedAt'),
    endedAt: numberField(body.endedAt, 'endedAt'),
    plannedMs: numberField(body.plannedMs, 'plannedMs'),
    actualMs: numberField(body.actualMs, 'actualMs'),
    completed: Boolean(body.completed),
  }
  const problem = focusRunProblem(input)
  if (problem) throw ApiError.badRequest(problem)
  // A record may only point at this account's own task; another account's id is refused rather than
  // stored as a reference the statistics join would then silently drop the title from.
  if (taskId !== null) {
    const owned = await focusTaskOwned(c.env.DB, c.get('userId'), taskId)
    if (!owned) throw ApiError.badRequest('A focus record names a task this account does not hold.')
  }
  return c.json({ run: await recordFocusRun(c.env.DB, c.get('userId'), input, settings.timezone) }, 201)
})

/**
 * The end-of-day pass: the four questions one close-out asks about one day.
 *
 * Four reads through the listing's own filter builder, not four hand-written statements. Every bucket is
 * a question this app already knows how to ask — finished on a day, past due, owed on a day — and the one
 * that is new ("the ledger holds a closed span for it today") is a clause in the same builder. A second
 * spelling of "overdue" here is how the plate and the close-out start disagreeing about the same task,
 * which is the defect this plan has been removing all round.
 *
 * Registered before `/:id`, like the worklog: "finish-day" is a route, not a task called finish-day.
 */
todoRoutes.get('/finish-day', async (c) => {
  // A read this wide spends the read budget: it is unmetered otherwise, and a loop over a
  // deliberately wide range is a way to make one account's screen slow for everyone on the isolate.
  spendTodoReadBudget(c.get('userId'))
  const s = store(c)
  const settings = await s.getSettings()
  const day = finishDayQuery(c, settings.timezone)
  const tomorrow = addDays(day, 1)
  const limit = finishDayLimit(c)
  const [done, worked, overdue, planned, tracked] = await Promise.all([
    finishBucket(s, { view: 'completed', completedFrom: day, completedTo: tomorrow }, limit),
    finishBucket(s, { workedOn: day }, limit),
    finishBucket(s, { view: 'overdue' }, limit),
    finishBucket(s, { owedOn: tomorrow }, limit),
    loadTrackedTotals(c.env.DB, c.get('userId'), { from: day, to: day }),
  ])
  return c.json({
    day,
    tomorrow,
    timezone: settings.timezone,
    trackedMs: tracked.totalMs,
    done,
    worked,
    overdue,
    planned,
  })
})

registerTodoTimeRoutes(todoRoutes)

/**
 * The account's deleted tasks, and the two doors out of the trash.
 *
 * A deleted row is only hidden from every other read, so this is the one listing that asks for it
 * by name; restoring puts the same row back, and purging removes it with its children. Both writes
 * answer 404 for a live row or another account's id: the trash is a door, not a way around the
 * account scoping every other task route already carries. Static `/trash` is registered above
 * `/:id`, or it would be read as a task id.
 */
todoRoutes.get('/trash', async (c) => {
  return c.json(await store(c).listTrash(trashPageQuery(c)))
})

todoRoutes.post('/:id/restore', async (c) => {
  const s = store(c)
  const { task, droppedReminders } = await s.restoreTask(requiredId(c.req.param('id')))
  if (!task) throw ApiError.notFound('Task not found')
  return c.json({ task, droppedReminders })
})

todoRoutes.delete('/:id/purge', async (c) => {
  const id = requiredId(c.req.param('id'))
  if (!(await store(c).purgeTask(id))) throw ApiError.notFound('Task not found')
  return c.json({ purged: true })
})

registerTodoFeedOwnerRoutes(todoRoutes)

/**
 * One change applied to every task the caller picked.
 *
 * A batch is not a transaction: the rows that can change do, and the rows that cannot are named with
 * the reason they did not. That is what lets a selection survive a row another tab finished and a
 * stale id: a 200 that says ninety-nine changed and one was gone is a more useful answer than a 409
 * that leaves the reader guessing which. Ids are scoped by the store, so another account's id is
 * `not found` here exactly as it is on the single-task routes; the answer never says whether it exists
 * somewhere else.
 *
 * The write bucket counts the call once, through the middleware every other write already passes: a
 * batch is one gesture from the client, and a second, unmetered door for it is how a batch becomes a
 * bypass. The work inside is bounded by `MAX_BATCH_TASKS`.
 *
 * A row that changed is answered as `{id, next}` rather than as an id: finishing a repeating row
 * creates another row, and the caller that pressed the bar is owed the new one, exactly as the
 * single-task PATCH hands it over. The other six operations answer `next` as null.
 *
 * The rows are all read once before the first write, in the chunked read `getTasks` owns: reading each
 * row as its turn came was three statements a row, so a hundred-row batch spent most of its budget
 * before it changed anything.
 */
todoRoutes.post('/batch', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  if (!isTaskBatchRequestOp(body.op)) {
    throw ApiError.badRequest('A batch operation must be complete, delete, move, priority, star, tag, due or archive.')
  }
  const op = body.op
  const ids = batchIds(body.ids)
  const revisions = batchRevisions(body.revs)
  // The target is validated once, before any row changes: a list that does not exist is a bad request
  // about the batch, not a failure of each row inside it.
  let moveListId: string | null = null
  let priority: TaskPriority = 'medium'
  let starred = true
  let archive = true
  let tagAdd: string[] = []
  let dueAt: number | null = null
  switch (op) {
    case 'move':
      if (body.value === undefined) throw ApiError.badRequest('A move needs a list id, or null for the inbox.')
      moveListId = await listRef(s, body.value)
      break
    case 'priority':
      priority = asPriority(body.value)
      break
    case 'star':
      starred = batchStarValue(body.value)
      break
    case 'archive':
      // The day's close files rows away; the same door with `false` is the way back, which is what makes
      // a result toast that offers undo a real offer rather than a one-way write.
      archive = asBatchFlag(body.value, 'archive')
      break
    case 'tag':
      if (typeof body.value !== 'string' && !Array.isArray(body.value)) {
        throw ApiError.badRequest('Tags must be a list of names.')
      }
      tagAdd = normalizeTagNames(body.value)
      if (!tagAdd.length) throw ApiError.badRequest('A tag batch needs at least one tag name.')
      break
    case 'due': {
      // The banner's gesture: absent value means "the end of the reader's today", which is the one
      // instant that is both not overdue and still inside today. An explicit value uses the same
      // grammar a single task's due date does, so a day or a date-time both read as they always do.
      const target = body.value === undefined || body.value === null || body.value === ''
        ? parseLocalTime(localDate(Date.now(), settings.timezone), settings.timezone)
        : parseDue(body.value, settings.timezone)
      if (target === null) throw ApiError.badRequest('A due batch needs a day like 2026-01-31.')
      dueAt = target
      break
    }
    default:
      break
  }

  const done: TaskBatchDone[] = []
  const failed: { id: string; reason: string }[] = []
  // Every row the batch names is read once, before any of them changes: a hundred ids read one at a
  // time is three statements each, which is more work than the writes that follow. A dedicated budget
  // for this door is a follow-up — it still spends the one write budget the middleware charges, which
  // is the brake a runaway client meets.
  const rows = await s.getTasks(ids)
  for (const id of ids) {
    // The occurrence a completion files, answered beside the id so the caller does not have to reload
    // the listing to find the row it just created. Every other operation leaves it null.
    let filed: TodoTask | null = null
    try {
      const existing = rows.get(id)
      if (!existing) {
        failed.push({ id, reason: 'not found' })
        continue
      }
      const expectedRev = revisions.get(id)
      if (expectedRev !== undefined && existing.rev !== expectedRev) {
        failed.push({ id, reason: 'conflict' })
        continue
      }
      switch (op) {
        case 'complete': {
          // The store method, not a status column: a repeating task has to file its next occurrence,
          // and that happens in exactly one place. The row the batch already read is handed over so
          // the completion does not read it a second time, and the revision the caller named still
          // rides along — a row that moved between the read above and this press is refused per row
          // rather than finished over whoever changed it.
          const finished = await s.completeTask(id, settings.timezone, expectedRev, existing)
          if (!finished) {
            failed.push({ id, reason: 'not found' })
            continue
          }
          filed = finished.next
          break
        }
        case 'delete':
          if (!(await s.deleteTask(id, expectedRev))) {
            failed.push({ id, reason: expectedRev === undefined ? 'not found' : 'conflict' })
            continue
          }
          break
        case 'move':
          // The same door a card drop uses, with a null anchor: the end of the destination. Naming only
          // the list would leave the row's old place on it, and it would sort into the middle of an
          // order the reader never put it in — a batch is not a different kind of move.
          if (!(await s.moveTask(id, { beforeId: null, listId: moveListId }, expectedRev))) {
            failed.push({ id, reason: 'not found' })
            continue
          }
          break
        case 'priority':
          if (!(await s.writeTaskPatch(id, { priority }, settings.timezone, expectedRev, existing))) {
            failed.push({ id, reason: 'not found' })
            continue
          }
          break
        case 'star':
          if (!(await s.writeTaskPatch(id, { starred }, settings.timezone, expectedRev, existing))) {
            failed.push({ id, reason: 'not found' })
            continue
          }
          break
        case 'archive':
          // Only the stamp moves. The status, the hours and the row are untouched — the shelf is about
          // which screens show it, and `taskVisible` is the one place that knows.
          if (!(await s.writeTaskPatch(id, { archivedAt: archive ? Date.now() : null }, settings.timezone, expectedRev, existing))) {
            failed.push({ id, reason: 'not found' })
            continue
          }
          break
        case 'tag':
          // `setTaskTags` replaces, so the row's own words go back in front of the new ones: the bar's
          // action is "add a tag", not "set this row's whole vocabulary".
          await s.setTaskTags(id, [...existing.tags.map((tag) => tag.name), ...tagAdd], expectedRev)
          break
        case 'due':
          // Only `due_at` moves. `planned_for` is the reader's own pick and stays exactly where it was,
          // which is why this goes through a partial patch rather than a read-modify-write of the row.
          if (!(await s.writeTaskPatch(id, { dueAt: dueAt as number }, settings.timezone, expectedRev, existing))) {
            failed.push({ id, reason: 'not found' })
            continue
          }
          break
      }
      done.push({ id, next: filed })
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        // The row moved between the read above and the guarded write: the same per-row answer the
        // pre-check gives, and the rest of the batch still lands.
        failed.push({ id, reason: 'conflict' })
        continue
      }
      if (!(error instanceof ApiError)) {
        // Reported per row below; the log is what tells an operator a batch failure was the database
        // rather than the id.
        console.error(`[inkstone] batch ${op} failed for task ${id}:`, error)
      }
      failed.push({ id, reason: error instanceof Error ? error.message : 'failed' })
    }
  }
  return c.json({ done, failed })
})

/**
 * A new task.
 *
 * `Idempotency-Key` is optional and turns a retried create into one create: the client that queued the
 * write offline replays it, and a first attempt the server landed but whose response was lost would
 * otherwise mint a second task. The key is answered by `runIdempotent`, the very door every MCP write
 * already goes through, so no second operation table is added and the sweep that expires MCP
 * operations expires these keys too. A key reused with a different body is a 409 rather than a second
 * row: two different questions cannot share one answer. A key that is not 8-128 safe ASCII characters
 * is a 400, which is `runIdempotent`'s own rule for the id it stores beside the response.
 */
todoRoutes.post('/', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const dueAt = parseDue(body.dueAt, settings.timezone)
  const dueAllDay = body.dueAllDay === undefined ? false : asBoolean(body.dueAllDay, 'dueAllDay')
  const dueOn = parseDueOn(body.dueOn) ?? (dueAllDay && dueAt !== null ? localDate(dueAt, settings.timezone) : null)
  if (dueAllDay && (dueOn === null || dueAt === null)) {
    throw ApiError.badRequest('An all-day task needs a due date.')
  }
  if (!dueAllDay && body.dueOn !== undefined) throw ApiError.badRequest('dueOn is only valid for an all-day task.')
  const resolvedDueAt = dueAllDay && dueOn !== null ? parseLocalTime(dueOn, settings.timezone) : dueAt
  // A start date is read with the due date's own grammar — a local date, a local date-time, an instant
  // or nothing — because it is the same kind of fact and a second parser would eventually disagree.
  const startAt = parseDue(body.startAt, settings.timezone)
  assertTaskDateOrder(startAt, resolvedDueAt)
  const reminders = body.reminders !== undefined
    ? reminderTimes(body.reminders)
    : body.remind !== undefined
      ? reminderOffsetTimes(body.remind, resolvedDueAt)
      : defaultReminderTimes(c.get('user')?.settingsRaw ?? '', resolvedDueAt)
  const input = {
    title: text(body.title, TITLE_MAX, 'A task title'),
    description: optionalText(body.description, DESCRIPTION_MAX, 'A task note') ?? '',
    status: body.status === undefined ? undefined : asStatus(body.status),
    priority: body.priority === undefined ? undefined : asPriority(body.priority),
    important: body.important === undefined ? null : optionalFlag(body.important, 'important'),
    urgent: body.urgent === undefined ? null : optionalFlag(body.urgent, 'urgent'),
    dueAt: resolvedDueAt,
    dueAllDay,
    dueOn,
    startAt,
    projectId: await projectRef(s, body.projectId),
    listId: await listRef(s, body.listId),
    // The task's own face, judged by the list and tag routes' own validators: a colour outside the
    // palette and an icon name past the ceiling are a 400 here rather than a face the pickers could
    // never produce again. Absent leaves the list's to show through.
    icon: iconValue(body.icon) ?? null,
    color: colorValue(body.color) ?? null,
    starred: body.starred === undefined ? undefined : asBoolean(body.starred, 'starred'),
    repeat: asRepeat(body.repeat),
    // A new row has no plan of its own to leave alone, so an absent field is "none" rather than absent.
    timeEstimateMs: asTimeEstimate(body.timeEstimate) ?? null,
    reminders,
    noteId: optionalId(body.noteId, 'noteId') ?? null,
    conversationId: optionalId(body.conversationId, 'conversationId') ?? null,
    tags: tagNames(body.tags),
    steps: stepTexts(body.steps),
    dependsOn: await taskDepends(s, body.dependsOn, ''),
    parentId: await taskParent(s, body.parentId, ''),
  }
  // Everything the request has to say about itself is read above, so a body that is refused never
  // spends an operation row, and what the key is hashed over is the task this call asks for rather
  // than the spelling it happened to arrive in.
  const write = async (): Promise<{ task: TodoTask }> => {
    const task = await s.createTask(input)
    await s.recordActivity('task.created', task.title)
    return { task }
  }
  const key = c.req.header('idempotency-key')?.trim()
  const { task } = key
    ? await runIdempotent<{ task: TodoTask }>({
      db: c.env.DB,
      userId: c.get('userId'),
      operationId: key,
      // Named apart from the MCP tool's own `create_todo`, so one account's agent and its app cannot
      // collide on an id and answer each other's question with a conflict.
      tool: 'http.todos.create',
      request: input,
      execute: write,
    })
    : await write()
  return c.json({ task }, 201)
})

/**
 * Picks one task into a day, or takes it back out with `null`.
 *
 * A separate endpoint rather than a `plannedFor` field on PATCH: the pick is its own gesture with its
 * own body shape (`{date}`), and the old client's PATCH never has to learn about a column it does not
 * send. The task id is scoped by the store, so another account's id is a 404 like every other id here.
 *
 * The guard is the store's, not a read of this row's own: the route hands over the revision the caller
 * named and the write either matches it or refuses. Reading the row here to compare first was a second
 * copy of the same rule, and the two disagreed inside the window between the read and the write — the
 * exact window a conditional write exists to close.
 */
todoRoutes.post('/:id/plan', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const expectedRev = requestRevision(c, body)
  const task = await s.planTask(id, plannedDay(body.date), expectedRev)
  if (!task) throw ApiError.notFound('Task not found')
  return c.json({ task })
})

/**
 * Places one task before another row, optionally in another list.
 *
 * A route of its own rather than a field on PATCH: a move is one answer about order (and maybe one
 * collection), while PATCH owns the row's content. The anchor is scoped by the store, so another
 * account's task is a 404 and an anchor outside the destination is a 400 that names the request.
 * `listId` absent keeps the task where it is; null is the inbox, the same reading every other list
 * field in this file gives it.
 *
 * The revision the caller named goes to the store rather than being checked against a read here: a
 * drop computed from a listing the row has already moved past must not land, and the guard that says so
 * belongs on the write, not beside it.
 */
todoRoutes.post('/:id/move', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const beforeId = moveAnchor(body.beforeId, id)
  const expectedRev = requestRevision(c, body)
  const listId = body.listId === undefined ? undefined : await listRef(s, body.listId)
  const task = await s.moveTask(id, { beforeId, listId }, expectedRev)
  if (!task) throw ApiError.notFound('Task not found')
  return c.json({ task })
})

/**
 * "Remind me again": append one reminder some minutes from now.
 *
 * Appended, never substituted — a snooze is a second chance, and the reminder the reader set earlier
 * is still theirs to receive. The four durations are the only body shape; absolute instants are what
 * the task endpoints already take, and a second way to say the same thing would be a second validator
 * to keep in step. A finished task is refused because nothing will ever be announced for it, and a
 * task already at the five-reminder ceiling is refused rather than silently dropping one.
 *
 * The row is read here for those two questions only — what this request is asking for. Whether the
 * caller still holds it is the store's guard to answer, so the revision rides to `snoozeTask` and the
 * reminder is queued only when the row it lands on is the row the caller saw.
 */
todoRoutes.post('/:id/snooze', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  // Any whole number of minutes inside the range, not only the four the menu offers: the presets are
  // a shortcut, and "in 45 minutes" is a real answer to a reminder that arrived at the wrong moment.
  const minutes = snoozeMinutesOrNull(body.minutes)
  if (minutes === null) {
    throw ApiError.badRequest(`A snooze must be a whole number of minutes from ${MIN_SNOOZE_MINUTES} to ${MAX_SNOOZE_MINUTES}.`)
  }
  const expectedRev = requestRevision(c, body)
  const existing = await s.getTask(id)
  if (!existing) throw ApiError.notFound('Task not found')
  if (isTaskDone(existing.status)) throw ApiError.badRequest('A finished task cannot be snoozed.')
  if ((existing.reminders?.length ?? 0) >= MAX_REMINDERS_PER_TASK) {
    throw ApiError.badRequest(`This task already has ${MAX_REMINDERS_PER_TASK} reminders.`)
  }
  const task = await s.snoozeTask(id, Date.now() + minutes * 60_000, expectedRev)
  if (!task) throw ApiError.notFound('Task not found')
  return c.json({ task, reminders: task.reminders ?? [] })
})

// ------------------------------------------------------------------- lists

/**
 * The account's lists: the working ones by default, the archive when it is asked for by name.
 *
 * Archiving is a shelf, not a deletion: a list asked for under `archived=1` still carries the tasks
 * it holds, and the archive section is the only screen that reads that half. Every account-wide
 * count leaves a put-away list's tasks out, so the badge and the working page agree.
 */
todoRoutes.get('/lists', async (c) => {
  return c.json({ lists: await store(c).listTaskLists({ archived: c.req.query('archived') === '1' }) })
})

todoRoutes.post('/lists', async (c) => {
  const s = store(c)
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const list = await s.createTaskList({
    name: text(body.name, MAX_LIST_NAME_CHARS, 'A list name'),
    icon: iconValue(body.icon) ?? null,
    color: colorValue(body.color) ?? null,
  })
  return c.json({ list }, 201)
})

todoRoutes.patch('/lists/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const position = listPosition(body)
  const existing = await s.getTaskList(id)
  if (!existing) throw ApiError.notFound('List not found')
  // Grouping is one level deep. The parent is read first, so "that parent does not exist" is a 400
  // about the request rather than a 404 that would confirm an id in another account; a child used as
  // a parent, a list put under itself and a container moved under another list are all the same
  // refusal, because each would make the tree more than one level tall.
  let parentId: string | null | undefined
  if (body.parentId !== undefined) {
    parentId = optionalId(body.parentId, 'parentId')
    if (parentId != null) {
      if (parentId === id) throw ApiError.badRequest('A list cannot be grouped under itself.')
      const parent = await s.getTaskList(parentId)
      if (!parent) throw ApiError.badRequest('That parent list does not exist.')
      if (parent.parentId !== null) throw ApiError.badRequest('Lists can only be grouped one level deep.')
      if ((await s.countTaskListChildren(id)) > 0) {
        throw ApiError.badRequest('A list with its own sub-lists cannot be grouped under another list.')
      }
    }
  }
  const list = await s.updateTaskList(id, {
    ...(body.name !== undefined ? { name: text(body.name, MAX_LIST_NAME_CHARS, 'A list name') } : {}),
    ...(body.icon !== undefined ? { icon: iconValue(body.icon) ?? null } : {}),
    ...(body.color !== undefined ? { color: colorValue(body.color) ?? null } : {}),
    ...(position !== undefined ? { position } : {}),
    // The stamp is the moment the list left the working page. A false answer clears it instead of
    // writing a second value, so unarchiving restores exactly the state the list was in.
    ...(body.archived !== undefined ? { archivedAt: asBoolean(body.archived, 'archived') ? Date.now() : null } : {}),
    ...(parentId !== undefined ? { parentId } : {}),
  })
  if (!list) throw ApiError.notFound('List not found')
  return c.json({ list })
})

todoRoutes.delete('/lists/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getTaskList(id))) throw ApiError.notFound('List not found')
  await s.deleteTaskList(id)
  return c.json({ deleted: true })
})

// -------------------------------------------------------------------- tags

todoRoutes.get('/tags', async (c) => {
  return c.json({ tags: await store(c).listTaskTags() })
})

todoRoutes.post('/tags', async (c) => {
  const s = store(c)
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const tag = await s.createTaskTag({
    name: text(body.name, MAX_TAG_NAME_CHARS, 'A tag name'),
    color: colorValue(body.color) ?? null,
  })
  return c.json({ tag }, 201)
})

todoRoutes.patch('/tags/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const tag = await s.updateTaskTag(id, {
    ...(body.name !== undefined ? { name: text(body.name, MAX_TAG_NAME_CHARS, 'A tag name') } : {}),
    ...(body.color !== undefined ? { color: colorValue(body.color) ?? null } : {}),
  })
  if (!tag) throw ApiError.notFound('Tag not found')
  return c.json({ tag })
})

todoRoutes.delete('/tags/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getTaskTag(id))) throw ApiError.notFound('Tag not found')
  await s.deleteTaskTag(id)
  return c.json({ deleted: true })
})

// ------------------------------------------------------------------ habits

/**
 * The habits page in one read: every habit with the days behind it.
 *
 * The listing carries each habit's day window as well as its row, because the screen shades a year behind
 * every name and asking per habit would be one round trip per habit. `today` travels with the answer for
 * the reason it travels on the end-of-day pass: a run of days is counted back from the reader's day, not
 * from the server's clock.
 */
todoRoutes.get('/counters', async (c) => {
  const timezone = (await store(c).getSettings()).timezone
  const today = localDate(Date.now(), timezone)
  return c.json({ today, readings: await loadCounterReadings(c.env.DB, c.get('userId'), today) })
})

todoRoutes.post('/counters', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const counter = await createCounter(c.env.DB, c.get('userId'), {
    title: text(body.title, MAX_LIST_NAME_CHARS, 'A habit name'),
    kind: asCounterKind(body.kind),
    icon: iconValue(body.icon) ?? null,
    color: colorValue(body.color) ?? null,
    goal: asCounterGoal(body.goal),
  })
  if (!counter) throw ApiError.badRequest(`A reader can keep at most ${MAX_COUNTERS_PER_ACCOUNT} habits.`)
  return c.json({ counter }, 201)
})

todoRoutes.patch('/counters/:id', async (c) => {
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const counter = await updateCounter(c.env.DB, c.get('userId'), id, {
    ...(body.title !== undefined ? { title: text(body.title, MAX_LIST_NAME_CHARS, 'A habit name') } : {}),
    ...(body.kind !== undefined ? { kind: asCounterKind(body.kind) } : {}),
    ...(body.icon !== undefined ? { icon: iconValue(body.icon) ?? null } : {}),
    ...(body.color !== undefined ? { color: colorValue(body.color) ?? null } : {}),
    ...(body.goal !== undefined ? { goal: asCounterGoal(body.goal) } : {}),
  })
  if (!counter) throw ApiError.notFound('Habit not found')
  return c.json({ counter })
})

todoRoutes.delete('/counters/:id', async (c) => {
  const id = requiredId(c.req.param('id'))
  if (!await deleteCounter(c.env.DB, c.get('userId'), id)) throw ApiError.notFound('Habit not found')
  return c.json({ deleted: true })
})

todoRoutes.post('/counters/:id/tick', async (c) => {
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const userId = c.get('userId')
  if (!await getCounter(c.env.DB, userId, id)) throw ApiError.notFound('Habit not found')
  const timezone = (await store(c).getSettings()).timezone
  const today = localDate(Date.now(), timezone)
  const day = counterDay(body.day, today)
  return c.json({ day, amount: await addCounterTick(c.env.DB, userId, id, day, counterDelta(body.delta)) })
})

/**
 * Starting a habit's run, on the server's clock.
 *
 * The request names no instant, so a device whose clock is wrong cannot move a run to another day, and a
 * press replayed after a dropped response takes the run that is already going. An offline habit is not
 * queued the way a task timer is: a tap that arrives an hour late has no honest day to land on.
 */
todoRoutes.post('/counters/:id/timer/start', async (c) => {
  const id = await timerHabit(c)
  const counter = await startCounterTimer(c.env.DB, c.get('userId'), id, Date.now())
  if (!counter) throw ApiError.notFound('Habit not found')
  return c.json({ counter })
})

todoRoutes.post('/counters/:id/timer/stop', async (c) => {
  const id = await timerHabit(c)
  const timezone = (await store(c).getSettings()).timezone
  const stopped = await stopCounterTimer(c.env.DB, c.get('userId'), id, Date.now(), timezone)
  if (!stopped) throw ApiError.notFound('Habit not found')
  return c.json(stopped)
})

todoRoutes.get('/:id', async (c) => {
  const s = store(c)
  const task = await s.getTask(requiredId(c.req.param('id')))
  if (!task) throw ApiError.notFound('Task not found')
  return c.json({ task, steps: await s.listSteps(task.id) })
})

/**
 * A task's history: its birth and every move between statuses, newest first.
 *
 * The row is read before its events so another account's id answers 404 rather than an empty history —
 * "no events" and "not yours" must not be the same answer. The read is bounded by the reader's own
 * table (`user_id` first), so the events of a task this account cannot see are unreachable even if an
 * id were guessed.
 */
todoRoutes.get('/:id/events', async (c) => {
  const s = store(c)
  const task = await s.getTask(requiredId(c.req.param('id')))
  if (!task) throw ApiError.notFound('Task not found')
  return c.json({ events: await listTaskEvents(c.env.DB, c.get('userId'), task.id) })
})

todoRoutes.patch('/:id', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const expectedRev = requestRevision(c, body)
  const execute = async (): Promise<{ task: TodoTask; next?: TodoTask | null }> => {
  const existing = await s.getTask(id)
  if (!existing) throw ApiError.notFound('Task not found')
  // A guard that already disagrees is refused before anything is written. Once the patch below has
  // written, that write has spent the revision, and the completion after it can only lean on this
  // pre-check as its conflict check. While nothing has been written — a bare tick — the revision the
  // caller named still stands, so `completeTask` is guarded by it too.
  if (expectedRev !== undefined && existing.rev !== expectedRev) throw revisionConflict(id, existing.rev)
  const dueAt = body.dueAt === undefined ? undefined : parseDue(body.dueAt, settings.timezone)
  let dueAllDay = body.dueAllDay === undefined ? undefined : asBoolean(body.dueAllDay, 'dueAllDay')
  if (dueAt === null && dueAllDay === undefined && existing.dueAllDay === true) dueAllDay = false
  const nextAllDay = dueAllDay ?? existing.dueAllDay === true
  const namedDueOn = body.dueOn === undefined ? undefined : parseDueOn(body.dueOn)
  const nextDueOn = dueAllDay === false
    ? null
    : namedDueOn ?? (nextAllDay && dueAt !== undefined && dueAt !== null
      ? localDate(dueAt, settings.timezone)
      : existing.dueOn ?? null)
  if (nextAllDay && (dueAllDay === true || namedDueOn !== undefined) && nextDueOn === null) {
    throw ApiError.badRequest('An all-day task needs a due date.')
  }
  if (!nextAllDay && namedDueOn !== undefined && namedDueOn !== null) {
    throw ApiError.badRequest('dueOn is only valid for an all-day task.')
  }
  const resolvedDueAt = nextAllDay && nextDueOn !== null && (dueAllDay === true || namedDueOn !== undefined || dueAt !== undefined)
    ? parseLocalTime(nextDueOn, settings.timezone)
    : dueAt
  // Absent leaves the column alone; null clears it, exactly as the due date's own field reads.
  const startAt = body.startAt === undefined ? undefined : parseDue(body.startAt, settings.timezone)
  assertTaskDateOrder(startAt === undefined ? existing.startAt : startAt, resolvedDueAt === undefined ? existing.dueAt : resolvedDueAt)
  const nextStatus = body.status !== undefined ? asStatus(body.status) : undefined
  /**
   * Whether this request is the reader finishing the task.
   *
   * Finishing is not just a column: a repeating task files its next occurrence, and that has to happen
   * exactly once, in `completeTask`. Writing `status = 'done'` through the general patch would move the
   * row and drop the occurrence — which is what the checkbox did until this branch existed, so the same
   * press meant different things depending on whether it came from the app or from the chat.
   */
  const completing = isTaskDone(nextStatus) && !isTaskDone(existing.status)
  // Every other column lands first, so the row being completed already carries the new title, due date
  // and tags — `completeTask` copies those into the next occurrence.
  const patch = {
    ...(body.title !== undefined ? { title: text(body.title, TITLE_MAX, 'A task title') } : {}),
    ...(body.description !== undefined ? { description: optionalText(body.description, DESCRIPTION_MAX, 'A task note') ?? '' } : {}),
    ...(body.priority !== undefined ? { priority: asPriority(body.priority) } : {}),
    ...(body.important !== undefined ? { important: optionalFlag(body.important, 'important') } : {}),
    ...(body.urgent !== undefined ? { urgent: optionalFlag(body.urgent, 'urgent') } : {}),
    ...(resolvedDueAt !== undefined ? { dueAt: resolvedDueAt } : {}),
    ...(dueAllDay !== undefined ? { dueAllDay } : {}),
    ...(dueAllDay !== undefined || namedDueOn !== undefined || (nextAllDay && dueAt !== undefined) ? { dueOn: nextDueOn } : {}),
    ...(startAt !== undefined ? { startAt } : {}),
    ...(body.projectId !== undefined ? { projectId: await projectRef(s, body.projectId) } : {}),
    ...(body.listId !== undefined ? { listId: await listRef(s, body.listId) } : {}),
    // The face columns follow the list route's own reading: absent leaves the column alone, null
    // clears it back to the list's, and an unusable value is a 400 rather than a silent drop.
    ...(body.icon !== undefined ? { icon: iconValue(body.icon) ?? null } : {}),
    ...(body.color !== undefined ? { color: colorValue(body.color) ?? null } : {}),
    ...(body.starred !== undefined ? { starred: asBoolean(body.starred, 'starred') } : {}),
    ...(body.repeat !== undefined ? { repeat: asRepeat(body.repeat) } : {}),
    // Absent leaves the reader's own plan in place; null is the gesture that takes it back out.
    ...(body.timeEstimate !== undefined ? { timeEstimateMs: asTimeEstimate(body.timeEstimate) ?? null } : {}),
    ...(body.reminders !== undefined ? { reminders: reminderTimes(body.reminders) } : {}),
    ...(body.noteId !== undefined ? { noteId: optionalId(body.noteId, 'noteId') } : {}),
    ...(body.conversationId !== undefined ? { conversationId: optionalId(body.conversationId, 'conversationId') } : {}),
    ...(body.tags !== undefined ? { tags: tagNames(body.tags) ?? [] } : {}),
    ...(body.dependsOn !== undefined ? { dependsOn: await taskDepends(s, body.dependsOn, id) } : {}),
    ...(body.parentId !== undefined ? { parentId: await taskParent(s, body.parentId, id) } : {}),
  }
  // Whether this request also names content. A write here spends the revision the caller named, so a
  // second write made by the same request — the completion, or a reopen — must not name it again: the
  // guard would refuse this caller's own follow-up. A bare tick writes nothing first, and so keeps its
  // guard: the completion is that request's only write, and it should answer for the read it came from.
  const wroteFields = Object.keys(patch).length > 0
  let task = wroteFields
    ? await s.updateTask(id, patch, settings.timezone, expectedRev)
    : existing
  if (!task) throw ApiError.notFound('Task not found')
  let next = null
  if (completing) {
    const done = await s.completeTask(id, settings.timezone, wroteFields ? undefined : expectedRev)
    if (!done) throw ApiError.notFound('Task not found')
    task = done.task
    next = done.next
    await s.recordActivity('task.completed', task.title)
  } else if (nextStatus !== undefined && nextStatus !== task.status) {
    const updated = await s.updateTask(
      id,
      { status: nextStatus },
      settings.timezone,
      wroteFields ? undefined : expectedRev,
    )
    if (!updated) throw ApiError.notFound('Task not found')
    task = updated
  }
  await syncTodoCompletionToCard(c.env.DB, id, isTaskDone(task.status), Date.now())
  return { task, ...(next ? { next } : {}) }
  }
  const operationId = c.req.header('Idempotency-Key')
  if (operationId) {
    const result = await runIdempotent({
      db: c.env.DB,
      userId: c.get('userId'),
      operationId,
      tool: 'http.todos.update',
      request: { id, body, ifMatch: c.req.header('If-Match') ?? null },
      execute,
    })
    return c.json(result)
  }
  return c.json(await execute())
})

todoRoutes.delete('/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const expectedRev = requestRevision(c, {})
  const existing = await s.getTask(id)
  if (!existing) throw ApiError.notFound('Task not found')
  if (expectedRev !== undefined && existing.rev !== expectedRev) throw revisionConflict(id, existing.rev)
  if (!(await s.deleteTask(id, expectedRev))) throw revisionConflict(id, (existing.rev ?? 1) + 1)
  await s.recordActivity('task.deleted', existing.title)
  return c.json({ deleted: true })
})

// ------------------------------------------------------------------- steps

todoRoutes.post('/:id/steps', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getTask(id))) throw ApiError.notFound('Task not found')
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const step = await s.addStep(id, text(body.text, MAX_STEP_TEXT_CHARS, 'A step'))
  if (!step) throw ApiError.badRequest('This task already has the maximum number of steps.')
  return c.json({ step }, 201)
})

todoRoutes.patch('/:id/steps/:stepId', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const stepId = requiredId(c.req.param('stepId'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  // Text and tick are validated before anything is written, so a body that is half wrong cannot
  // leave the row moved. The move goes first: its anchor can still be refused, and a refusal after
  // the text had landed would be a partial edit.
  const patch = {
    ...(body.text !== undefined ? { text: text(body.text, MAX_STEP_TEXT_CHARS, 'A step') } : {}),
    ...(body.done !== undefined ? { done: asBoolean(body.done, 'done') } : {}),
  }
  const placement = stepPlacement(body)
  if (placement && 'beforeStepId' in placement && placement.beforeStepId === stepId) {
    throw ApiError.badRequest('A step cannot be placed before itself.')
  }
  let step = placement ? await s.moveStep(id, stepId, placement) : null
  if (placement && !step) throw ApiError.notFound('Step not found')
  if (Object.keys(patch).length) step = await s.updateStep(id, stepId, patch)
  if (!step) throw ApiError.notFound('Step not found')
  return c.json({ step })
})

todoRoutes.delete('/:id/steps/:stepId', async (c) => {
  const s = store(c)
  const removed = await s.deleteStep(requiredId(c.req.param('id')), requiredId(c.req.param('stepId')))
  if (!removed) throw ApiError.notFound('Step not found')
  return c.json({ deleted: true })
})
