/** Todo detail and step route registration. */
import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { localDate, parseLocalTime } from '@shared/assistant-time'
import { MAX_STEP_TEXT_CHARS, type TodoTask } from '@shared/todos/model'
import { isTaskDone } from '@shared/todos/status'
import { runIdempotent } from '../mcp/operations'
import { syncTodoCompletionToCard } from '../project/enhance'
import { listTaskEvents } from '../todos/events'
import { BODY_LIMIT, DESCRIPTION_MAX, TITLE_MAX, asBoolean, asPriority, asRepeat, asStatus, asTimeEstimate, assertTaskDateOrder, colorValue, iconValue, listRef, optionalFlag, optionalId, optionalText, parseDue, parseDueOn, projectRef, reminderTimes, requestRevision, requiredId, revisionConflict, stepPlacement, store, tagNames, taskDepends, taskParent, text } from './todos-support'

/** Todo detail and step route registration. */
export function registerTodoDetailRoutes(todoRoutes: Hono<AppBindings>): void {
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
    // Whether this request also names content. The follow-up write — the completion or a reopen — is
    // guarded by the revision the row holds right now (`task.rev`): the field write just produced it,
    // and when there was no field write it is the revision this request read. Another writer landing
    // between the two writes therefore makes the follow-up answer 409 instead of overwriting that write.
    const wroteFields = Object.keys(patch).length > 0
    let task = wroteFields
      ? await s.updateTask(id, patch, settings.timezone, expectedRev)
      : existing
    if (!task) throw ApiError.notFound('Task not found')
    let next = null
    if (completing) {
      const done = await s.completeTask(id, settings.timezone, task.rev)
      if (!done) throw ApiError.notFound('Task not found')
      task = done.task
      next = done.next
      await s.recordActivity('task.completed', task.title)
    } else if (nextStatus !== undefined && nextStatus !== task.status) {
      const updated = await s.updateTask(id, { status: nextStatus }, settings.timezone, task.rev)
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
  }
