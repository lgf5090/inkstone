/** Todo overview, stats, focus, and trash route registration. */
import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { spendTodoReadBudget } from './todo-budget'
import { registerTodoTimeRoutes } from './todo-time'
import { registerTodoFeedOwnerRoutes } from './todo-feed-owner'
import { readJson } from '../lib/request'
import { localDate } from '@shared/assistant-time'
import { WORKLOG_DIMENSIONS, WORKLOG_GROUP_LIMIT, type WorklogDimension, isFocusRunKind } from '@shared/todos/model'
import { addDays, loadTodoStats } from '../todos/stats'
import { buildTodoExportCsv, buildTodoExportJson, collectExportTasks, TodoExportTooLarge } from '../todos/export-tasks'
import { loadTrackedTotals, loadWorklog } from '../todos/worklog'
import { focusRunProblem, focusTaskOwned, loadFocusStats, recordFocusRun } from '../todos/focus'
import { BODY_LIMIT, finishBucket, finishDayLimit, finishDayQuery, listingQuery, numberField, optionalId, readerDayEnd, requiredId, statsRange, statsWindow, store, trashPageQuery } from './todos-support'

/** Todo overview, stats, focus, and trash route registration. */
export function registerTodoOverviewRoutes(todoRoutes: Hono<AppBindings>): void {
  todoRoutes.get('/', async (c) => {
    const s = store(c)
    const settings = await s.getSettings()
    const dayEnd = readerDayEnd(settings.timezone)
    const today = localDate(Date.now(), settings.timezone)
    const query = listingQuery(c, settings.timezone, dayEnd, today)
    // The page, its count and the sidebar numbers are three reads of the same account and no shared
    // transaction: a listing is allowed to be one write behind, and saying so is better than a fourth
    // round trip made while the reader waits.
    const [tasks, total, counts, completedYears] = await Promise.all([
      s.listTasks(query),
      s.countTasks(query),
      s.taskCounts(dayEnd, today, settings.timezone),
      query.view === 'completed' ? s.completedYears(query) : Promise.resolve(undefined),
    ])
    return c.json({
      tasks,
      total,
      counts,
      dayEnd,
      timezone: settings.timezone,
      ...(completedYears ? { completedYears } : {}),
    })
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
   * the statistics file is an aggregate of the work rather than the work, and the scheduled backup now
   * covers the to-do tables behind the backup system instead of as a file the reader asks for here. This
   * is the read half of that gap. The document is built in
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
  }
