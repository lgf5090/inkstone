/** Todo bulk operation, list, tag, and counter route registration. */
import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { localDate, parseLocalTime } from '@shared/assistant-time'
import { MAX_COUNTERS_PER_ACCOUNT, MAX_LIST_NAME_CHARS, MAX_REMINDERS_PER_TASK, MAX_SNOOZE_MINUTES, MAX_TAG_NAME_CHARS, MIN_SNOOZE_MINUTES, isTaskBatchRequestOp, normalizeTagNames, snoozeMinutesOrNull, type TaskBatchDone, type TodoTask } from '@shared/todos/model'
import { isTaskDone } from '@shared/todos/status'
import { type TaskPriority } from '@shared/assistant'
import { runIdempotent } from '../mcp/operations'
import { addCounterTick, createCounter, deleteCounter, getCounter, loadCounterReadings, startCounterTimer, stopCounterTimer, updateCounter } from '../todos/counters'
import { BODY_LIMIT, DESCRIPTION_MAX, TITLE_MAX, asBatchFlag, asBoolean, asCounterGoal, asCounterKind, asPriority, asRepeat, asStatus, asTimeEstimate, assertTaskDateOrder, batchIds, batchRevisions, batchStarValue, colorValue, counterDay, counterDelta, defaultReminderTimes, iconValue, listPosition, listRef, moveAnchor, optionalFlag, optionalId, optionalText, parseDue, parseDueOn, plannedDay, projectRef, reminderOffsetTimes, reminderTimes, requestRevision, requiredId, stepTexts, store, tagNames, taskDepends, taskParent, text, timerHabit } from './todos-support'

/** Todo bulk operation, list, tag, and counter route registration. */
export function registerTodoManageRoutes(todoRoutes: Hono<AppBindings>): void {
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
            const finished = await s.completeTaskForBatch(id, settings.timezone, expectedRev, existing)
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
  }
