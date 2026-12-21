/** Todo outbox replay, delta sync and count refresh scheduling. */
import { api } from '../../lib/api'
import { localDb, type OutboxItem } from '../../lib/db'
import { replayTodoOutboxItem as replayTodoOutboxItemWithRuntime, todoQueuedRev, type TodoOutboxOutcome, type TodoOutboxPayload } from './todo-outbox'
import { t } from '../../lib/i18n'
import { parseTodoFilter } from '@shared/todos/filter-query'
import { type TodoTask } from '@shared/todos/model'
import type { TodosState } from './todos-store-types'
import { todosStore } from './todos-store-ref'
import { toastError } from './todos-store-errors'
import { isCompletedPage, listingParams, matchesListingParams, withoutExcludedTags } from './todos-store-listing'
import { cachedDependPartners, dependsIds, paintTimedRow, refreshServerRows, timedRowIds } from './todos-store-mutation'
import { removeServerTask, storeServerTask } from './todos-store-rows'
/** Move the queued writes that were made against the revision a landed write replaced. */
export async function advanceTodoDependents(
  item: OutboxItem,
  payload: TodoOutboxPayload,
  nextRev: number,
  siblings: OutboxItem[],
): Promise<void> {
  const rev = todoQueuedRev(payload)
  if (rev === undefined || nextRev <= rev) return
  await localDb.advanceOutboxEntityRevisions('todo', item.entityId, nextRev).catch(() => {})
  // The batch was loaded before this write landed; without the in-memory move the later edits in it
  // would still carry the old revision and report a conflict this tab itself created.
  for (const sibling of siblings) {
    if (sibling === item || sibling.entity !== 'todo' || sibling.entityId !== item.entityId) continue
    const queuedRev = sibling.payload.rev
    if (typeof queuedRev === 'number' && queuedRev < nextRev)
      sibling.payload = { ...sibling.payload, rev: nextRev }
  }
}

/**
 * What a replayed 409 offers, and what each answer does here.
 *
 * The row the server holds is read first, then the same two answers the live write offers: adopt it,
 * or send the queued edit again against the revision it reported. Until the reader answers, the
 * optimistic row stays exactly as it was painted — a conflict is not permission to overwrite it.
 */
export async function resolveTodoReplayConflict(
  item: OutboxItem,
  payload: TodoOutboxPayload,
  siblings: OutboxItem[],
): Promise<'retry' | 'adopted' | 'failed'> {
  let server: TodoTask
  try {
    server = (await api.todos.get(item.entityId)).task
  } catch (error) {
    toastError(error)
    return 'failed'
  }
  const { confirm } = await import('../../components/overlay')
  const retry = await confirm({
    title: t('todo.conflict.title'),
    description: t('todo.conflict.description'),
    confirmLabel: t('todo.conflict.retry'),
    cancelLabel: t('todo.conflict.use_server'),
  })
  if (retry) {
    // The queued row itself moves to the revision the server reported, so the next pass is a retry
    // of the same edit rather than a second conflict.
    await localDb.updateOutboxRevision(item.id, item.writeId, server.rev ?? 1)
    item.payload = { ...item.payload, rev: server.rev ?? 1 }
    payload.rev = server.rev ?? 1
    return 'retry'
  }
  storeServerTask(server, { addIfMissing: true })
  await advanceTodoDependents(item, payload, server.rev ?? 1, siblings)
  return 'adopted'
}

export async function replayTodoOutboxItem(
  item: OutboxItem,
  siblings: OutboxItem[] = [],
): Promise<TodoOutboxOutcome> {
  return await replayTodoOutboxItemWithRuntime(item, siblings, {
    tasks: () => todosStore().getState().tasks,
    timedRowIds: () => timedRowIds(todosStore().getState()),
    storeServerTask,
    removeServerTask,
    advanceTodoDependents,
    resolveTodoReplayConflict,
    refreshServerRows,
    cachedDependPartners,
    dependsIds,
    paintTimedRow,
    toastError,
  })
}

/**
 * Fold a server delta into the listing every tab holds.
 *
 * Existing rows are the delta's default business: they are replaced without widening the page. A row
 * this store has never seen joins the current listing only when it matches the same parameters that
 * produced that listing; a non-matching new row means the page may now be incomplete, so it is read
 * again. `fetched` moves with `total` for rows entering or leaving the active listing, including rows
 * hidden by the client-only tag exclusion, so the next offset and the remaining count describe one
 * answer rather than two.
 */
export function applyTodoSync(payload: { todos: TodoTask[]; deleted: string[] }): void {
  const deleted = new Set(payload.deleted)
  if (!payload.todos.length && !deleted.size) return
  const before = todosStore().getState()
  // A task can arrive on this stream from a list the device has never been told about: the directory
  // rides on a listing read, not here. Left alone, that task reads as unfiled work beside a sidebar with
  // no row for its list — so the one thing the merge can tell is that its picture is behind, and the
  // directory is asked again. Only once a directory exists: a cold screen reads it as its first step.
  const known = new Set(before.lists.map((entry) => entry.id))
  const unknownList = payload.todos.some((task) => task.listId !== null && !known.has(task.listId))
    && before.directoryKnown
  const merged = mergeTodoSync(before, payload.todos, deleted)
  todosStore().setState({
    tasks: merged.tasks,
    completed: merged.completed,
    total: merged.total,
    completedTotal: merged.completedTotal,
    fetched: merged.fetched,
  })
  if (unknownList || merged.reload) void todosStore().getState().load()
  // The badges and "today" are the server's aggregate, and the delta above moves the rows without
  // moving them: another device's tick leaves the sidebar a step behind until the next listing is
  // asked for. The counts now have a door of their own, so the refresh is one cheap read — throttled,
  // because a stream can deliver several deltas inside a second.
  else scheduleCountsRefresh()
}

/** The row and count changes one delta makes, plus whether the active listing needs an authoritative read. */
export function mergeTodoSync(
  state: TodosState,
  todos: readonly TodoTask[],
  deleted: ReadonlySet<string>,
): Pick<TodosState, 'tasks' | 'completed' | 'total' | 'completedTotal' | 'fetched'> & { reload: boolean } {
  const completedPage = isCompletedPage(state.view)
  const params = listingParams(state)
  const excluded = parseTodoFilter(state.query).excludedTags
  let tasks = state.tasks.filter((entry) => !deleted.has(entry.id))
  let completed = state.completed.filter((entry) => !deleted.has(entry.id))
  let total = state.total - (state.tasks.length - tasks.length)
  let completedTotal = state.completedTotal - (state.completed.length - completed.length)
  let fetched = state.fetched
  if (completedPage) {
    const removed = state.completed.length - completed.length
    completedTotal = Math.max(0, completedTotal)
    fetched = Math.max(0, fetched - removed)
  } else {
    const removed = state.tasks.length - tasks.length
    total = Math.max(0, total)
    fetched = Math.max(0, fetched - removed)
  }
  let reload = false
  for (const task of todos) {
    if (deleted.has(task.id)) continue
    const inTasks = tasks.some((entry) => entry.id === task.id)
    const inCompleted = completed.some((entry) => entry.id === task.id)
    const inActive = completedPage ? inCompleted : inTasks
    const matches = matchesListingParams(task, state, params)
    const visible = matches && withoutExcludedTags([task], excluded).length > 0
    if (inActive) {
      if (!matches) {
        if (completedPage) {
          completed = completed.filter((entry) => entry.id !== task.id)
          completedTotal = Math.max(0, completedTotal - 1)
        } else {
          tasks = tasks.filter((entry) => entry.id !== task.id)
          total = Math.max(0, total - 1)
        }
        fetched = Math.max(0, fetched - 1)
        reload = true
      } else if (!visible) {
        // The route still counts this row; only the client-only `-tag:` line hides it. Keep the
        // server's total and offset unchanged while taking it out of the visible page.
        if (completedPage) completed = completed.filter((entry) => entry.id !== task.id)
        else tasks = tasks.filter((entry) => entry.id !== task.id)
      } else if (completedPage) {
        completed = completed.map((entry) => (entry.id === task.id ? task : entry))
      } else {
        tasks = tasks.map((entry) => (entry.id === task.id ? task : entry))
      }
      continue
    }
    if (inTasks || inCompleted) {
      if (!matches) {
        // It is already cached in the other bucket, so replace that copy without inserting anything
        // into the listing on screen.
        if (inTasks) tasks = tasks.map((entry) => (entry.id === task.id ? task : entry))
        if (inCompleted) completed = completed.map((entry) => (entry.id === task.id ? task : entry))
        continue
      }
      if (excluded.length) {
        // Hidden rows are not kept in `tasks`, so the store cannot tell whether this cached row was
        // already among the active page's fetched offsets. Re-read instead of counting it twice.
        if (inTasks) tasks = tasks.map((entry) => (entry.id === task.id ? task : entry))
        if (inCompleted) completed = completed.map((entry) => (entry.id === task.id ? task : entry))
        reload = true
        continue
      }
      // A cached row that now belongs to the active listing moves across rather than being duplicated.
      if (inTasks) {
        tasks = tasks.filter((entry) => entry.id !== task.id)
        total = Math.max(0, total - 1)
      }
      if (inCompleted) {
        completed = completed.filter((entry) => entry.id !== task.id)
        completedTotal = Math.max(0, completedTotal - 1)
      }
      if (completedPage) completedTotal += 1
      else total += 1
      fetched += 1
      if (visible) {
        if (completedPage) completed = [task, ...completed]
        else tasks = [task, ...tasks]
      }
      continue
    }
    if (!matches || excluded.length) {
      reload = true
      continue
    }
    if (completedPage) completedTotal += 1
    else total += 1
    fetched += 1
    if (visible) {
      if (completedPage) completed = [task, ...completed]
      else tasks = [task, ...tasks]
    }
  }
  return { tasks, completed, total, completedTotal, fetched, reload }
}

/** How often a stream delta may re-read the counts; several can land inside a second. */
export const COUNTS_REFRESH_INTERVAL_MS = 5_000

let countsRefreshAt = 0

export function scheduleCountsRefresh(): void {
  const now = Date.now()
  if (now < countsRefreshAt) return
  countsRefreshAt = now + COUNTS_REFRESH_INTERVAL_MS
  void todosStore().getState().refreshCounts()
}
