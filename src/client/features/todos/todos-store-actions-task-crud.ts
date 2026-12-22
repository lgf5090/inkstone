
import { api } from '../../lib/api'
import { localDb } from '../../lib/db'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { toggledStatus } from '@shared/todos/model'
import { isTaskDone, isTaskOpen } from '@shared/todos/status'
import { pushTodoTaskAddress, readTodoAddress, replaceTodoTaskAddress } from './todo-address'
import type { TodosState } from './todos-store-types'
import { BATCH_TOAST_KEYS, applyTodoPatch, belongsToCurrentListing, cachedDependPartners, dependsIds, inFinishedPage, isCompletedPage, isRevisionConflict, logTimeSpan, newLocalTodoId, offerUndo, offlineNow, optimisticTask, queuedTodoItem, readsOwnRows, refreshServerRows, removeServerTask, resolveRevisionConflict, storeOptimisticTask, storeServerTask, toastError, isUndoing, viewSelection } from './todos-store-support'
import type { TodoStoreGet, TodoStoreSet } from './todos-store-action-context'

export function createTodoTaskCrudActions(set: TodoStoreSet, get: TodoStoreGet): Pick<TodosState, 'openTask' | 'createTask' | 'updateTask' | 'toggleTask' | 'toggleTaskCollapsed' | 'removeTask' | 'restoreTask' | 'batchTasks'> {
  return {
    /**
     * Open one task by id, wherever the reader came from.
     *
     * A chip in the chat names a task that may not be on the open page at all — it can be completed, or
     * older than the page the board loaded. The row is read on its own in that case, because the panel
     * edits from the store and an id it cannot find would open an empty form over a task that exists.
     *
     * The address is taken before the read, so a screen reached from two directions — a pasted link and a
     * press — arrives at the same place, and the selection is written first so the second arrival is
     * recognised as the same request rather than turned into a second fetch. A read that fails is corrected
     * out loud: the id goes back out of the address, leaving the view it was opened from.
     */
    openTask: async (id) => {
      set({ selectedId: id })
      if (readTodoAddress().taskId !== id) pushTodoTaskAddress(id, viewSelection(get()))
      if (get().status !== 'ready') await get().load()
      const found = get().tasks.find((task) => task.id === id) ?? get().completed.find((task) => task.id === id)
      if (!found) {
        try {
          const { task } = await api.todos.get(id)
          set((state) => (inFinishedPage(task.status)
            ? { completed: [task, ...state.completed.filter((entry) => entry.id !== task.id)] }
            : { tasks: [...state.tasks.filter((entry) => entry.id !== task.id), task] }))
        } catch (error) {
          toastError(error)
          set({ selectedId: null })
          if (readTodoAddress().taskId === id) replaceTodoTaskAddress(viewSelection(get()))
          return
        }
      }
      set({ selectedId: id, editorOpen: true, draft: { id } })
    },
    createTask: async (input) => {
      set({ saving: true })
      // The plan rides the create body as the row's own column; the hours the line says are already gone
      // do not, because they are ledger rows and the server decides which account day each of them falls
      // on. Both branches file that half afterwards, through `logTimeSpan` and the one door it has.
      const { id: _ignored, timeLoggedMs, ...body } = input
      if (offlineNow()) {
        const id = newLocalTodoId()
        const task = optimisticTask(id, input)
        storeOptimisticTask(task)
        try {
          await localDb.enqueueOutbox(queuedTodoItem(id, { op: 'create', task: body as Record<string, unknown> }))
          set({ saving: false })
          // The row is queued; the hours are not, and `logTimeSpan` is the door that says so out loud.
          // Sending them now would address a `local-` id the server has never seen, and queueing them
          // would risk filing them twice — the reason lives with the guard, not with this call.
          if (timeLoggedMs !== undefined) await logTimeSpan(id, timeLoggedMs)
          return task
        } catch (error) {
          // A queue write that could not be stored has nothing behind it: take the optimistic row back
          // rather than leave a task on screen that no replay will ever send.
          removeServerTask(id)
          set({ saving: false })
          toastError(error)
          return null
        }
      }
      try {
        const { task } = await api.todos.create(body as Record<string, unknown>)
        const state = get()
        set({ saving: false })
        if (!readsOwnRows(state.view)) {
          if (state.status === 'ready' && belongsToCurrentListing(task, state)) {
            set({ tasks: [...state.tasks, task], total: state.total + 1, fetched: state.fetched + 1 })
          } else {
            // The row does not satisfy the listing on screen (a search, list, tag or date filter hides
            // it), or the screen has no page yet: ask the server again rather than pasting it in.
            void get().load()
          }
        }
        void get().refreshCounts()
        // Each row this one starts waiting on now carries a fact of its own — somebody waits on it.
        await refreshServerRows(cachedDependPartners(dependsIds(body.dependsOn)))
        if (timeLoggedMs !== undefined) await logTimeSpan(task.id, timeLoggedMs)
        return task
      } catch (error) {
        set({ saving: false })
        toastError(error)
        return null
      }
    },
    updateTask: async (id, patch, rev) => {
      const before = get().tasks.find((entry) => entry.id === id)
        ?? get().completed.find((entry) => entry.id === id)
        ?? null
      // The guard names the row the reader is looking at. A caller that hands one in (the conflict
      // retry) wins, because the row on screen is the stale one in that case.
      const expectedRev = rev ?? before?.rev
      if (offlineNow()) {
        const optimistic = before ? applyTodoPatch(before, patch) : null
        if (optimistic) storeOptimisticTask(optimistic)
        try {
          await localDb.enqueueOutbox(queuedTodoItem(id, {
            op: 'update',
            patch,
            ...(expectedRev !== undefined ? { rev: expectedRev } : {}),
          }))
          set({ saving: false })
          return optimistic
        } catch (error) {
          set({ saving: false })
          toastError(error)
          return null
        }
      }
      set({ saving: true })
      try {
        const { task, next } = await api.todos.update(id, patch, expectedRev)
        const state = get()
        if (readsOwnRows(state.view)) {
          // A screen that reads its own rows (the end-of-day pass, the calendar) keeps its rows in its
          // own state and never shows the plate's listing; only the cached copies move here.
          set({
            tasks: [
              ...state.tasks.filter((entry) => entry.id !== id && entry.id !== next?.id),
              ...(inFinishedPage(task.status) ? [] : [task]),
              ...(next ? [next] : []),
            ],
            completed: inFinishedPage(task.status)
              ? [task, ...state.completed.filter((entry) => entry.id !== id)]
              : state.completed.filter((entry) => entry.id !== id),
            saving: false,
          })
        } else if (isCompletedPage(state.view)) {
          // The finished page keeps rows that still satisfy its own listing (the collection and the
          // completion window). A row that moved out — reopened, or edited out of the window — leaves
          // the page with the footer's count moved along and is never pasted into the hidden open list.
          const listed = state.completed.some((entry) => entry.id === id)
          const stays = belongsToCurrentListing(task, state)
          const completed = stays
            ? (listed ? state.completed.map((entry) => (entry.id === id ? task : entry)) : [task, ...state.completed])
            : state.completed.filter((entry) => entry.id !== id)
          const delta = (stays && !listed ? 1 : 0) - (!stays && listed ? 1 : 0)
          set({
            completed,
            tasks: state.tasks.filter((entry) => entry.id !== id && entry.id !== next?.id),
            saving: false,
            ...(delta !== 0
              ? { completedTotal: Math.max(0, state.completedTotal + delta), fetched: Math.max(0, state.fetched + delta) }
              : {}),
          })
        } else {
          // A row joins or leaves the open page by the same gate stream deltas pass: an edit that
          // carries it out of a search, list, tag, date or status filter removes it, the next
          // occurrence of a repeating task joins only when it belongs here, and the totals and the
          // page offset move with every membership change so the footer and the next page agree.
          const wasListed = state.tasks.some((entry) => entry.id === id)
          const wasNextListed = next ? state.tasks.some((entry) => entry.id === next.id) : false
          const stays = belongsToCurrentListing(task, state)
          const nextStays = next ? belongsToCurrentListing(next, state) : false
          const tasks = state.tasks.filter((entry) => entry.id !== id && entry.id !== next?.id)
          if (stays) tasks.push(task)
          if (next && nextStays) tasks.push(next)
          const delta = ((stays ? 1 : 0) - (wasListed ? 1 : 0)) + ((nextStays ? 1 : 0) - (wasNextListed ? 1 : 0))
          set({
            tasks,
            completed: inFinishedPage(task.status)
              ? [task, ...state.completed.filter((entry) => entry.id !== id)]
              : state.completed.filter((entry) => entry.id !== id),
            saving: false,
            ...(delta !== 0
              ? { total: Math.max(0, state.total + delta), fetched: Math.max(0, state.fetched + delta) }
              : {}),
          })
        }
        // A tick is the one write whose answer carries a second row, so its inverse owns both: the
        // occurrence the server filed goes back first, and only then does the original reopen.
        if (!isUndoing() && before && !isTaskDone(before.status) && isTaskDone(patch.status)) {
          const restoreStatus = before.status
          offerUndo(set, get, t('todo.toast.completed'), async () => {
            if (next) {
              await api.todos.remove(next.id)
              set((state) => ({ tasks: state.tasks.filter((entry) => entry.id !== next.id) }))
            }
            await get().updateTask(id, { status: restoreStatus })
          })
        } else if (!isUndoing() && before) {
          // A save may carry both fields at once, and half a step back is not a step back: one inverse
          // puts back whatever the save changed of the two.
          const listChanged = 'listId' in patch && (patch.listId ?? null) !== before.listId
          const priorityChanged = 'priority' in patch && patch.priority !== before.priority
          if (listChanged || priorityChanged) {
            const inverse = {
              ...(listChanged ? { listId: before.listId } : {}),
              ...(priorityChanged ? { priority: before.priority } : {}),
            }
            offerUndo(set, get, t(listChanged ? 'todo.toast.moved' : 'todo.toast.priority'), async () => {
              await get().updateTask(id, inverse)
            })
          }
        }
        void get().refreshCounts()
        // A partner row carries this one's title and status inside its own ref list, and the answer to this
        // write says nothing about those copies. Both ends are restated whenever the write moved a fact a
        // ref shows: the edges themselves, the row's name, or the row crossing between owed and done —
        // which is what lets finishing a blocker take the "waiting" sentence off its dependents without a
        // reload, the same way it takes a write off them.
        const movedARef = 'dependsOn' in patch || typeof patch.title === 'string'
          || (patch.status !== undefined && before !== null && isTaskDone(patch.status) !== isTaskDone(before.status))
        if (movedARef && before) {
          const partners = [
            ...before.dependsOn.map((entry) => entry.id),
            ...before.blocks.map((entry) => entry.id),
            ...dependsIds(patch.dependsOn),
          ]
          await refreshServerRows(cachedDependPartners(partners))
        }
        return task
      } catch (error) {
        set({ saving: false })
        if (isRevisionConflict(error)) {
          // Nothing landed, so nothing is painted: the choice decides between the server's row and
          // another guarded attempt at this one.
          await resolveRevisionConflict(id, patch, set, get)
          return null
        }
        toastError(error)
        return null
      }
    },
    toggleTask: async (task) => {
      const nextStatus = toggledStatus(task.status)
      if (isTaskDone(nextStatus)) {
        const children = get().tasks.filter((entry) => entry.parentId === task.id && isTaskOpen(entry.status))
        if (children.length) {
          const { confirm } = await import('../../components/overlay')
          const completeChildren = await confirm({
            title: t('todo.parent.complete_title'),
            description: t('todo.parent.complete_description', { count: children.length }),
            confirmLabel: t('todo.parent.complete_children'),
            cancelLabel: t('todo.parent.complete_only'),
          })
          if (completeChildren) {
            for (const child of children) await get().updateTask(child.id, { status: 'done' }, child.rev)
          }
        }
      }
      await get().updateTask(task.id, { status: nextStatus })
    },
    toggleTaskCollapsed: (id) => set((state) => ({
      collapsedTasks: state.collapsedTasks.includes(id)
        ? state.collapsedTasks.filter((entry) => entry !== id)
        : [...state.collapsedTasks, id],
    })),
    removeTask: async (id) => {
      if (offlineNow()) {
        const row = get().tasks.find((entry) => entry.id === id)
          ?? get().completed.find((entry) => entry.id === id)
          ?? null
        try {
          // A delete is queued as a delete, not as an update of a row that may already be gone by the
          // time the queue drains: a tombstone replays idempotently, an edit does not.
          await localDb.enqueueOutbox(queuedTodoItem(id, {
            op: 'delete',
            ...(row?.rev !== undefined ? { rev: row.rev } : {}),
          }))
        } catch (error) {
          toastError(error)
          return false
        }
        removeServerTask(id)
        return true
      }
      try {
        // The row's own ref lists are read before the delete, because a partner's copy of this row is a
        // fact about the partner: the rows that waited on this one, and the ones this one waited on, each
        // carry a ref that this delete makes untrue.
        const gone = get().tasks.find((entry) => entry.id === id)
          ?? get().completed.find((entry) => entry.id === id)
          ?? null
        await api.todos.remove(id)
        set((state) => ({
          tasks: state.tasks.filter((entry) => entry.id !== id),
          completed: state.completed.filter((entry) => entry.id !== id),
          selectedId: state.selectedId === id ? null : state.selectedId,
          selectedIds: state.selectedIds.has(id)
            ? new Set([...state.selectedIds].filter((entry) => entry !== id))
            : state.selectedIds,
        }))
        void get().refreshCounts()
        if (gone) {
          await refreshServerRows(cachedDependPartners([
            ...gone.dependsOn.map((entry) => entry.id),
            ...gone.blocks.map((entry) => entry.id),
          ]))
        }
        // The delete only stamps the row, so the step back is the server's restore of the same id —
        // not a re-creation that would lose steps and mint a second row.
        offerUndo(set, get, t('todo.toast.deleted'), async () => {
          await get().restoreTask(id)
        })
        return true
      } catch (error) {
        toastError(error)
        return false
      }
    },
    /** The way back from the trash, shared by the delete undo and the trash screen. */
    restoreTask: async (id) => {
      try {
        const { droppedReminders } = await api.todos.restore(id)
        useUi.getState().toast({
          // The row came back, but the alerts whose moment passed while it sat in the trash did not.
          // Saying only "restored" would let the reader keep expecting a reminder that is already gone.
          title: droppedReminders > 0 ? t('todo.toast.restored_dropped', { count: droppedReminders }) : t('todo.toast.restored'),
          tone: 'success',
        })
        await get().load()
        return true
      } catch (error) {
        toastError(error)
        return false
      }
    },
    /**
     * One change over the selection, then one read of the listing.
     *
     * The listing is asked for again rather than patched row by row: a completed row may leave the
     * filter, a moved one may leave the list, and a repeating task's completion files a row the client
     * has never seen. The server already answers which rows it changed and which it did not, and both
     * halves are reported: a toast that said "done" over a partly failed batch would be a lie.
     *
     * A delete leaves one undo on the rail. It restores every id the server said it changed, in the
     * order the server answered, because the rail holds one step; the batch is that step. Restoring
     * the same rows rather than re-creating them is what keeps their steps, tags and ids.
     */
    batchTasks: async (op, value) => {
      const state = get()
      const ids = [...state.selectedIds]
      if (!ids.length) return null
      try {
        const result = await api.todos.batch({ ids, op, ...(value !== undefined ? { value } : {}) })
        set({ selectedIds: new Set<string>() })
        // A completion files an occurrence for every repeating row it finished and the answer carries it,
        // so the next one is painted before the page is re-read: a reload that fails — a connection that
        // drops in the gap — must not be what tells the reader about the row the server already made.
        for (const entry of result.done) {
          if (entry.next) storeServerTask(entry.next, { addIfMissing: true })
        }
        await get().load()
        if (result.failed.length) {
          const reasons = [...new Set(result.failed.map((entry) => entry.reason))].slice(0, 3).join(' · ')
          useUi.getState().toast({
            title: t('todo.toast.batch_partial', { failed: result.failed.length, total: ids.length }),
            description: reasons,
            tone: 'danger',
          })
        } else {
          useUi.getState().toast({ title: t(BATCH_TOAST_KEYS[op], { count: result.done.length }), tone: 'success' })
        }
        if (op === 'delete' && result.done.length) {
          // The answer names each row as an object beside the occurrence a completion filed, so the ids
          // the undo has to hand back are read out of it rather than assumed.
          const deleted = result.done.map((entry) => entry.id)
          offerUndo(set, get, t('todo.toast.batch_deleted', { count: deleted.length }), async () => {
            // Every id is asked for at once, and the answers are counted rather than thrown away: the
            // restore door is one row at a time, so a loop that stopped at the first failure left the
            // rest in the trash with a single toast that named none of them. What a partial undo owes
            // the reader is the count of what came back and what did not.
            const outcomes = await Promise.allSettled(deleted.map((id) => api.todos.restore(id)))
            const restored = outcomes.filter((outcome) => outcome.status === 'fulfilled').length
            const failed = outcomes.length - restored
            if (failed > 0) {
              useUi.getState().toast({
                title: t('todo.toast.restore_partial', { restored, failed }),
                tone: 'danger',
              })
            }
            await get().load()
          })
        }
        if (op === 'archive' && result.done.length) {
          // The shelf is the one batch gesture that takes a row out of every list the reader browses, so
          // the toast is the way back — the same window the delete undo lives in, and the same reason: a
          // press that was a mistake should not need a search for the thing that disappeared.
          const shelved = result.done.map((entry) => entry.id)
          offerUndo(set, get, t('todo.toast.batch_archived', { count: shelved.length }), async () => {
            await api.todos.batch({ ids: shelved, op: 'archive', value: 'false' })
            await get().load()
          })
        }
        return result
      } catch (error) {
        toastError(error)
        return null
      }
    },
  }
}
