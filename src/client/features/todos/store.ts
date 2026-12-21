/**
 * The to-do app's state, and the only place it is written.
 *
 * Three rules shape it. Which tasks belong on screen is a question for the server and not for the
 * browser: the view, the list, the tag, the search text and the offset go out as query parameters, and the
 * store keeps one page of the answer plus the count of what the same filter matches — a page cannot be
 * filtered into news about the rows it never received. A write replaces the row with what the server
 * returned rather than patching a guess, so a repeat that rolled forward or a due date the server re-read
 * shows up as it actually is. And the counts are re-read after a write instead of being adjusted by hand:
 * they are a timezone-aware aggregate, and a second implementation in the browser is a second answer
 * waiting to be wrong.
 *
 * A fourth governs the view: which view is up, what it is filtered to, what is being searched for and
 * which task the panel is open on are the address bar's, not the store's private business. The store
 * reads the address when it is created, writes it back through `todo-address.ts` when the reader moves,
 * and follows it when the browser moves on its own — so a reload, a back button and an address pasted
 * into a chat all say the same thing about the screen they name.
 */
import { create } from 'zustand'
import { api, type TaskListEntry } from '../../lib/api'
import { localDb } from '../../lib/db'
import { t } from '../../lib/i18n'
import { subscribeToAddress } from '../../lib/app-history'
import { useUi } from '../../store/ui'
import { parseTodoFilter } from '@shared/todos/filter-query'
import { toggledStatus, type TaskStatsBucket, type TaskTag, type TodoTask } from '@shared/todos/model'
import { isTaskDone, isTaskOpen } from '@shared/todos/status'
import { pushTodoAddress, pushTodoTaskAddress, readTodoAddress, replaceTodoAddress, replaceTodoTaskAddress } from './todo-address'
import type { TodosState } from './todos-store-types'
import { bindTodosStore } from './todos-store-ref'
export * from './todos-store-types'
export * from './todos-store-support'
import { BATCH_TOAST_KEYS, PICKER_LIMIT, applyTodoPatch, cachedDependPartners, dependsIds, inFinishedPage, initialAddress, isCompletedPage, isRevisionConflict, listingKey, listingParams, logTimeSpan, needsDirectory, newLocalTodoId, offerUndo, offlineNow, optimisticTask, paintTimedRow, queuedTodoItem, refreshServerRows, removeServerTask, resolveRevisionConflict, scheduleListing, sortLists, storeOptimisticTask, storeServerTask, timedRowIds, toastError, isUndoing, runUndoLast, viewSelection, withoutExcludedTags } from './todos-store-support'
export type { TodoTimelineScale, TodoView } from './todo-address'

let listingSeq = 0
let loadMoreSeq = 0
let statsSeq = 0

export const useTodos = create<TodosState>((set, get) => ({
  status: 'idle',
  error: null,
  tasks: [],
  total: 0,
  fetched: 0,
  completed: [],
  completedTotal: 0,
  loadingMore: false,
  lists: [],
  archivedLists: [],
  tags: [],
  directoryKnown: false,
  counts: null,
  countsStale: false,
  collapsedTasks: [],
  dayEnd: 0,
  timezone: 'UTC',

  view: initialAddress.view,
  listId: initialAddress.listId,
  tagId: initialAddress.tagId,
  query: initialAddress.query,
  sort: initialAddress.sort,
  dueFrom: initialAddress.dueFrom,
  dueTo: initialAddress.dueTo,
  completedFrom: initialAddress.completedFrom ?? null,
  completedTo: initialAddress.completedTo ?? null,

  stats: null,
  statsStatus: 'idle',
  statsError: null,
  statsFrom: initialAddress.statsFrom ?? null,
  statsTo: initialAddress.statsTo ?? null,
  statsBucket: initialAddress.statsBucket ?? null,

  timelineFrom: initialAddress.timelineFrom ?? null,
  timelineTo: initialAddress.timelineTo ?? null,
  timelineScale: initialAddress.timelineScale ?? null,

  selectedId: null,
  selectedIds: new Set<string>(),
  editorOpen: false,
  draft: null,
  saving: false,
  undo: null,
  listEditor: { open: false, list: null },

  load: async () => {
    // A retry after a failure has to look like the first attempt, or the error stays on screen while
    // the new read is in flight. A page that already has its listing keeps it: a refresh is not a
    // reason to blank what the reader is looking at.
    const current = get().status
    if (current === 'idle' || current === 'error') set({ status: 'loading' })
    const seq = ++listingSeq
    // A first page supersedes any next-page request, including the spinner that belongs to it.
    ++loadMoreSeq
    set({ loadingMore: false })
    let key = listingKey(get())
    try {
      // A line that names a list or tag needs the directory before its id can be built. On a cold load
      // nothing is cached yet, so it is read first; the listing's own reads keep it current afterwards.
      let directory: { lists: TaskListEntry[]; tags: TaskTag[] } | null = null
      if (needsDirectory(get())) {
        const [lists, tags] = await Promise.all([api.todos.lists(), api.todos.tags()])
        if (seq !== listingSeq) return
        directory = { lists: lists.lists, tags: tags.tags }
        set({ ...directory, directoryKnown: true })
      }
      const requestState = get()
      const params = listingParams(requestState)
      key = listingKey(requestState)
      const excluded = parseTodoFilter(requestState.query).excludedTags
      const [page, lists, tags] = await Promise.all([
        api.todos.list(params),
        directory ? Promise.resolve({ lists: directory.lists }) : api.todos.lists(),
        directory ? Promise.resolve({ tags: directory.tags }) : api.todos.tags(),
      ])
      // A reader who moved on while this was in flight must not be shown the screen they left. The
      // key also catches a filter change made during the search debounce, before its new load starts.
      if (seq !== listingSeq || key !== listingKey(get())) return
      const visible = withoutExcludedTags(page.tasks, excluded)
      const shared = {
        counts: page.counts,
        countsStale: false,
        dayEnd: page.dayEnd,
        timezone: page.timezone,
        lists: lists.lists,
        tags: tags.tags,
        directoryKnown: true,
        status: 'ready' as const,
        error: null,
        // The offset belongs to the answer, hidden rows included, not to what is left on screen.
        fetched: page.tasks.length,
      }
      // A new listing starts its own first page: what the reader had scrolled to belongs to the filter
      // that produced it, and keeping it would show the old screen under the new heading.
      set(isCompletedPage(get().view)
        ? { ...shared, completed: visible, completedTotal: page.total }
        : { ...shared, tasks: visible, total: page.total })
    } catch (error) {
      if (seq !== listingSeq || key !== listingKey(get())) return
      set({ status: 'error', error: error instanceof Error ? error.message : String(error) })
      toastError(error)
    }
  },

  loadMore: async () => {
    const state = get()
    const completed = isCompletedPage(state.view)
    const total = completed ? state.completedTotal : state.total
    if (state.loadingMore || state.fetched >= total) return
    const listing = listingSeq
    const seq = ++loadMoreSeq
    const key = listingKey(state)
    set({ loadingMore: true })
    try {
      const page = await api.todos.list(listingParams(state, state.fetched))
      // The page belongs to the filter and first-page generation that asked for it. A view change,
      // a debounced filter change, or a newer first page makes this answer stale in its entirety.
      if (seq !== loadMoreSeq || listing !== listingSeq || key !== listingKey(get())) return
      const current = get()
      const visible = withoutExcludedTags(page.tasks, parseTodoFilter(current.query).excludedTags)
      const fetched = current.fetched + page.tasks.length
      // Appended to the current rows, not the snapshot captured before the request: a delta may have
      // replaced a row while this page was in flight, and that newer server truth must not be lost.
      if (completed) set({ completed: [...current.completed, ...visible], completedTotal: page.total, fetched })
      else set({ tasks: [...current.tasks, ...visible], total: page.total, fetched })
    } catch (error) {
      if (seq !== loadMoreSeq || listing !== listingSeq || key !== listingKey(get())) return
      toastError(error)
    } finally {
      // A newer first page owns the spinner now; otherwise this request is the one that must release it.
      if (seq === loadMoreSeq) set({ loadingMore: false })
    }
  },

  refreshCounts: async () => {
    // Counts are the server's aggregate; an offline read would replace them with a toast and nothing
    // else, so the numbers from the last landed pull stay on screen.
    if (offlineNow()) return
    try {
      // The counts endpoint rather than a page of one listing: this runs after every write the reader
      // lands, and the badges need three scalars, not a task row and the filter it was counted under.
      const fresh = await api.todos.counts()
      set({ counts: fresh.counts, countsStale: false, dayEnd: fresh.dayEnd, timezone: fresh.timezone })
    } catch (error) {
      // The numbers stay on screen because a blank badge helps nobody, but the reader is told they may
      // be behind: the nav reads `countsStale` beside them.
      set({ countsStale: true })
      toastError(error)
    }
  },

  undoLast: async () => runUndoLast(set, get),

  setView: (view, target) => {
    set({
      view,
      listId: target?.listId ?? null,
      tagId: target?.tagId ?? null,
      selectedId: null,
      // A selection belongs to the listing it was made on: carrying it to another screen would leave a
      // bar acting on rows the reader can no longer see.
      selectedIds: new Set<string>(),
      // Opening the finished view is a deliberate move, and the completion window is chosen on that
      // screen: it starts over at "all years". A back button or a reload restores one from the address
      // through `syncFromAddress`, which writes the state directly rather than coming through here.
      ...(view === 'completed' ? { completedFrom: null, completedTo: null } : {}),
      // A timeline opened from navigation starts at the current week; an address or back button restores
      // a named window through `syncFromAddress` instead of coming through this reset.
      ...(view === 'timeline' ? { timelineFrom: null, timelineTo: null, timelineScale: null } : {}),
    })
    // Opening a view is a move the reader made on purpose, so it gets a history entry: the back button
    // walks the views they stood in instead of dumping them on the board.
    pushTodoAddress(viewSelection(get()))
    // Every view is a different question, so it is asked rather than cut out of the answer to the last.
    if (view === 'stats') void get().loadStats()
    else void get().load()
  },

  // Typing is not a move: the address follows the text, but no extra back button is left behind for it.
  setQuery: (query) => {
    set({ query, selectedIds: new Set<string>() })
    replaceTodoAddress(viewSelection(get()))
    scheduleListing(get)
  },

  // Opening a saved filter is a deliberate move, so it gets a history entry and asks for its own page
  // rather than being dropped onto the rows of the screen it was opened from.
  applySavedFilter: (filter) => {
    set({
      view: 'board',
      listId: null,
      tagId: null,
      query: filter.query,
      dueFrom: null,
      dueTo: null,
      completedFrom: null,
      completedTo: null,
      selectedId: null,
      selectedIds: new Set<string>(),
    })
    pushTodoAddress(viewSelection(get()))
    void get().load()
  },

  // An order or a date window is a deliberate move, so it gets the same history entry a view change
  // does, and the listing is asked for again rather than re-sliced from the order it was read in.
  setSort: (sort) => {
    if (get().sort === sort) return
    set({ sort, selectedIds: new Set<string>() })
    pushTodoAddress(viewSelection(get()))
    void get().load()
  },

  setDueRange: ({ from, to }) => {
    set({ dueFrom: from, dueTo: to, selectedIds: new Set<string>() })
    pushTodoAddress(viewSelection(get()))
    void get().load()
  },

  // The completion window is a question about finished work, so it is only asked from that view and
  // takes the same history entry a date window does.
  setCompletedRange: ({ from, to }) => {
    if (get().completedFrom === from && get().completedTo === to) return
    set({ completedFrom: from, completedTo: to, selectedIds: new Set<string>() })
    pushTodoAddress(viewSelection(get()))
    void get().load()
  },

  loadStats: async () => {
    const state = get()
    const seq = ++statsSeq
    const params: { from?: string; to?: string; bucket?: TaskStatsBucket } = {}
    // An address that names both bounds is the question; one that names neither asks the route for its
    // own default, and the echoed range is then written back so a reload opens the same days.
    const explicit = Boolean(state.statsFrom && state.statsTo)
    if (explicit) {
      params.from = state.statsFrom!
      params.to = state.statsTo!
    }
    if (state.statsBucket) params.bucket = state.statsBucket
    set({ statsStatus: 'loading', statsError: null })
    try {
      const stats = await api.todos.stats(params)
      // A reader who picked another range while this was in flight must not see the old answer land.
      if (seq !== statsSeq) return
      set({
        stats,
        statsStatus: 'ready',
        statsError: null,
        statsFrom: stats.range.from,
        statsTo: stats.range.to,
        statsBucket: stats.range.bucket,
      })
      if (!explicit && get().view === 'stats') {
        // No back button for the range the server chose: the reader did not pick those days.
        replaceTodoAddress(viewSelection(get()))
      }
    } catch (error) {
      if (seq !== statsSeq) return
      set({ statsStatus: 'error', statsError: error instanceof Error ? error.message : String(error) })
    }
  },

  setStatsRange: (range) => {
    set({ statsFrom: range.from, statsTo: range.to, statsBucket: range.bucket })
    pushTodoAddress(viewSelection(get()))
    void get().loadStats()
  },

  setTimelineRange: (range) => {
    if (get().timelineFrom === range.from && get().timelineTo === range.to && get().timelineScale === range.scale) return
    set({ timelineFrom: range.from, timelineTo: range.to, timelineScale: range.scale })
    pushTodoAddress(viewSelection(get()))
  },

  syncFromAddress: () => {
    const address = readTodoAddress()
    const state = get()
    const completedFrom = address.completedFrom ?? null
    const completedTo = address.completedTo ?? null
    const statsFrom = address.statsFrom ?? null
    const statsTo = address.statsTo ?? null
    const statsBucket = address.statsBucket ?? null
    const timelineFrom = address.timelineFrom ?? null
    const timelineTo = address.timelineTo ?? null
    const timelineScale = address.timelineScale ?? null
    if (
      address.view !== state.view || address.listId !== state.listId || address.tagId !== state.tagId
      || address.query !== state.query || address.sort !== state.sort
      || address.dueFrom !== state.dueFrom || address.dueTo !== state.dueTo
      || completedFrom !== state.completedFrom || completedTo !== state.completedTo
      || statsFrom !== state.statsFrom || statsTo !== state.statsTo || statsBucket !== state.statsBucket
      || timelineFrom !== state.timelineFrom || timelineTo !== state.timelineTo || timelineScale !== state.timelineScale
    ) {
      set({
        view: address.view,
        listId: address.listId,
        tagId: address.tagId,
        query: address.query,
        sort: address.sort,
        dueFrom: address.dueFrom,
        dueTo: address.dueTo,
        completedFrom,
        completedTo,
        statsFrom,
        statsTo,
        statsBucket,
        timelineFrom,
        timelineTo,
        timelineScale,
        // The back button moved the reader to another listing, so the rows picked on the old one are no
        // longer the rows on screen.
        selectedIds: new Set<string>(),
      })
      // The screen the address names has rows the store never asked for, so they are asked for now: this
      // is the back button, a forward, and an address read out of a chat.
      if (address.view === 'stats') void get().loadStats()
      else void get().load()
    }
    if (address.taskId) {
      // The panel is either already on that task or on its way there; anything else is a screen the
      // address names and the store has not caught up with.
      const open = state.editorOpen && state.draft?.id === address.taskId
      if (!open && state.selectedId !== address.taskId) void get().openTask(address.taskId)
      return
    }
    // Nothing names a task, so a panel left open on one belongs to an address the reader has moved off.
    if (state.editorOpen && state.draft?.id) set({ editorOpen: false, draft: null, selectedId: null })
  },

  select: (id) => set({ selectedId: id }),

  toggleSelected: (id) => set((state) => {
    const next = new Set(state.selectedIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return { selectedIds: next }
  }),

  clearSelection: () => set({ selectedIds: new Set<string>() }),

  openEditor: (draft) => {
    set({ editorOpen: true, draft })
    // An existing task has an address of its own, so opening its panel goes there: what the reader can
    // copy out of the bar is the task they are looking at, and back closes the panel. A draft for a new
    // task names no task, so it takes the previous one out of the bar instead of leaving it claiming the
    // screen the panel has stopped being.
    if (draft.id) pushTodoTaskAddress(draft.id, viewSelection(get()))
    else if (readTodoAddress().taskId) replaceTodoTaskAddress(viewSelection(get()))
  },

  closeEditor: () => {
    set({ editorOpen: false, draft: null })
    // The task screen is left behind rather than pushed: a back button after a close should go to where
    // the reader came from, not to a panel they just shut.
    if (readTodoAddress().taskId) replaceTodoTaskAddress(viewSelection(get()))
  },

  openListEditor: (list = null) => set({ listEditor: { open: true, list } }),

  closeListEditor: () => set({ listEditor: { open: false, list: null } }),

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
      set((state) => ({ tasks: [...state.tasks, task], saving: false }))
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
      set((state) => ({
        // The next occurrence of a repeating task arrives with the completion, so the reader who ticked
        // the box sees the following one on the list instead of finding out about it on the next reload.
        tasks: [
          ...state.tasks.filter((entry) => entry.id !== id && entry.id !== next?.id),
          ...(inFinishedPage(task.status) ? [] : [task]),
          ...(next ? [next] : []),
        ],
        completed: inFinishedPage(task.status)
          ? [task, ...state.completed.filter((entry) => entry.id !== id)]
          : state.completed.filter((entry) => entry.id !== id),
        saving: false,
      }))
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

  reportUndo: (label, undo) => {
    offerUndo(set, get, label, undo)
  },

  /**
   * Pick a task into today, or take it back out.
   *
   * The pick is a write like any other, so the listing is asked for again rather than patched here:
   * a row that leaves today because its plan was cleared and a row that enters it because of one are
   * the same question, and the server already answers it. The task's own answer is returned so the
   * caller can tell a landed pick from a refused one.
   */
  planTask: async (id, date) => {
    if (offlineNow()) {
      const before = get().tasks.find((entry) => entry.id === id)
        ?? get().completed.find((entry) => entry.id === id)
        ?? null
      const task = before ? { ...before, plannedFor: date, updatedAt: Date.now() } : null
      if (task) storeOptimisticTask(task)
      try {
        await localDb.enqueueOutbox(queuedTodoItem(id, {
          op: 'plan',
          date,
          ...(before?.rev !== undefined ? { rev: before.rev } : {}),
        }))
        return task
      } catch (error) {
        toastError(error)
        return null
      }
    }
    try {
      const { task } = await api.todos.plan(id, date)
      await get().load()
      return task
    } catch (error) {
      toastError(error)
      return null
    }
  },

  /**
   * Snooze one task: append a reminder a fixed distance from now.
   *
   * The server answers with the whole pending list, so the store replaces the row with what landed
   * rather than guessing one more timestamp. Both lists are patched because the notification centre
   * can snooze a task that the completed page is showing.
   */
  snoozeTask: async (id, minutes) => {
    if (offlineNow()) {
      const before = get().tasks.find((entry) => entry.id === id)
        ?? get().completed.find((entry) => entry.id === id)
        ?? null
      let task: TodoTask | null = null
      if (before) {
        const reminders = [...(before.reminders ?? []), Date.now() + minutes * 60_000]
        task = { ...before, reminders, remindAt: reminders[0] ?? null, updatedAt: Date.now() }
        storeOptimisticTask(task)
      }
      try {
        await localDb.enqueueOutbox(queuedTodoItem(id, {
          op: 'snooze',
          minutes,
          ...(before?.rev !== undefined ? { rev: before.rev } : {}),
        }))
        useUi.getState().toast({ title: t('todo.toast.snoozed'), tone: 'success' })
        return task
      } catch (error) {
        toastError(error)
        return null
      }
    }
    try {
      const { task } = await api.todos.snooze(id, minutes)
      set((state) => ({
        tasks: state.tasks.map((entry) => (entry.id === id ? task : entry)),
        completed: state.completed.map((entry) => (entry.id === id ? task : entry)),
      }))
      useUi.getState().toast({ title: t('todo.toast.snoozed'), tone: 'success' })
      return task
    } catch (error) {
      toastError(error)
      return null
    }
  },

  /**
   * Start the account's one running interval on this task, and move the row to `in_progress` with it.
   *
   * Two writes, and the status first: a row that says `in_progress` with nothing timed yet is a state
   * the reader can see and put down, while an interval running on a row that still says `todo` is the
   * second answer this gesture exists to prevent. The status write is the same guarded edit every other
   * card action makes, and it writes nothing else — `done` is `completeTask`'s own path, so a stopwatch
   * cannot finish a task by accident.
   *
   * The account holds at most one open interval, and the server closes the previous one where a new one
   * begins, so the mirror of that is taken here rather than asked for: every other row stops claiming a
   * running timer, and the rows the ledger moved are re-read for the revision it spent.
   *
   * With no network the press is queued, and it is queued **with its own timestamp**. The route takes
   * `startAt` for exactly this caller: online, "now" is the server's clock and nothing is sent, but a
   * device that was away has the only reading of when the reader actually began. Both halves of the
   * gesture are replayable — a start on the task already running answers with that interval, and the
   * `in_progress` write ahead of it in the queue has already put the row where a start belongs.
   */
  startTimer: async (task) => {
    if (task.status === 'todo') {
      const saved = await get().updateTask(task.id, { status: 'in_progress' })
      // The row guard has already said what went wrong. Starting an interval on top of a row that
      // refused to move would put the two truths back together again.
      if (!saved) return
    }
    const closed = timedRowIds(get()).filter((id) => id !== task.id)
    // The press happened at an instant only this device has a clock for. Online, the server's now is
    // the one the ledger trusts and nothing is sent; away from the network, this reading is the whole
    // of what the interval is, because by the time the queue drains the press is hours past.
    const at = Date.now()
    if (offlineNow()) {
      try {
        await localDb.enqueueOutbox(queuedTodoItem(task.id, { op: 'timer-start', at }))
      } catch (error) {
        // A gesture that could not be queued has no record anywhere, so it is not painted: an indicator
        // counting hours that no replay will ever file is the silent failure this door exists to avoid.
        toastError(error)
        return
      }
      paintTimedRow(task.id, at)
      return
    }
    try {
      const { entry } = await api.todos.startTimer(task.id)
      paintTimedRow(entry.taskId, entry.startAt)
      await refreshServerRows([entry.taskId, ...closed])
    } catch (error) {
      toastError(error)
    }
  },

  /**
   * Stop this task's running interval, and nothing else.
   *
   * The status stays as it was: putting a task down is not finishing it, and the one door to `done` is
   * `completeTask`. The row is read back rather than adjusted because the closed span is the server's
   * to divide — an interval that crossed the account's midnight became several rows, and re-doing that
   * arithmetic here would be a second ledger.
   */
  stopTimer: async (id) => {
    const at = Date.now()
    if (offlineNow()) {
      try {
        await localDb.enqueueOutbox(queuedTodoItem(id, { op: 'timer-stop', at }))
      } catch (error) {
        toastError(error)
        return
      }
      // The row stops counting right here. What the span is finally divided into is the server's
      // ledger to say, on the pass that lands it — the same reason the online branch re-reads.
      paintTimedRow(id, null)
      return
    }
    try {
      await api.todos.stopTimer(id)
      paintTimedRow(id, null)
      await refreshServerRows([id])
    } catch (error) {
      toastError(error)
    }
  },

  recordFocusRun: async (run) => {
    try {
      await api.todos.recordFocus(run)
    } catch (error) {
      toastError(error)
    }
  },

  /**
   * The picker's search: open tasks whose title (or note, or tag) says what the reader typed.
   *
   * A read on its own, not the page's listing: the picker is looking across the whole shelf while the
   * page behind it stays scoped to today. A failure is thrown to the caller rather than toasted here,
   * because the picker has to tell a failed search from one that found nothing.
   */
  searchTasks: async (query) => {
    const text = query.trim()
    if (!text) return []
    // The shelf is read from both sides here, and this is the surface that makes a put-away task
    // findable again: every listing hides it, so a search that hid it too would tell the reader the
    // work never existed. The hit still names which side it came from, so nothing downstream guesses.
    const page = await api.todos.list({ view: 'open', q: text, limit: PICKER_LIMIT, archived: 'any' })
    return page.tasks
  },

  createList: async (input) => {
    try {
      const { list } = await api.todos.createList(input)
      set((state) => ({ lists: sortLists([...state.lists.filter((entry) => entry.id !== list.id), list]) }))
      return list
    } catch (error) {
      toastError(error)
      return null
    }
  },

  updateList: async (id, patch) => {
    try {
      const { list } = await api.todos.updateList(id, patch)
      // Archiving moves the row between the working page and the shelf; the two arrays are the whole
      // difference, so one write updates both and no reload is needed.
      set((state) => ({
        lists: list.archivedAt === null
          ? sortLists([...state.lists.filter((entry) => entry.id !== id), list])
          : state.lists.filter((entry) => entry.id !== id),
        archivedLists: list.archivedAt !== null
          ? sortLists([...state.archivedLists.filter((entry) => entry.id !== id), list])
          : state.archivedLists.filter((entry) => entry.id !== id),
      }))
      // A put-away list leaves every account-wide count, so the badge has to be read again.
      if (patch.archived !== undefined) void get().refreshCounts()
      return list
    } catch (error) {
      toastError(error)
      return null
    }
  },

  removeList: async (id) => {
    try {
      await api.todos.removeList(id)
      set((state) => ({
        lists: state.lists
          .filter((entry) => entry.id !== id)
          // The server lifts a deleted container's children to the top level; the local copy follows
          // so the tree does not keep pointing at a row that is gone.
          .map((entry) => (entry.parentId === id ? { ...entry, parentId: null } : entry)),
        archivedLists: state.archivedLists.filter((entry) => entry.id !== id),
        tasks: state.tasks.map((task) => (task.listId === id ? { ...task, listId: null } : task)),
        view: state.view === 'list' && state.listId === id ? 'board' : state.view,
        listId: state.listId === id ? null : state.listId,
      }))
      // A view that was taken away is not a screen the reader chose, so the address is corrected in place
      // rather than given another entry to back out of.
      if (get().view === 'board' && !get().listId) replaceTodoAddress(viewSelection(get()))
      void get().refreshCounts()
    } catch (error) {
      toastError(error)
    }
  },

  loadArchivedLists: async () => {
    try {
      const { lists } = await api.todos.lists({ archived: '1' })
      set({ archivedLists: lists })
    } catch (error) {
      toastError(error)
    }
  },

  createTag: async (input) => {
    try {
      const { tag } = await api.todos.createTag(input)
      set((state) => ({ tags: [...state.tags.filter((entry) => entry.id !== tag.id), tag] }))
      return tag
    } catch (error) {
      toastError(error)
      return null
    }
  },

  updateTag: async (id, patch) => {
    try {
      const { tag } = await api.todos.updateTag(id, patch)
      set((state) => ({
        tags: state.tags.map((entry) => (entry.id === id ? tag : entry)),
        tasks: state.tasks.map((task) => ({
          ...task,
          tags: task.tags.map((entry) => (entry.id === id ? tag : entry)),
        })),
      }))
      return tag
    } catch (error) {
      toastError(error)
      return null
    }
  },

  removeTag: async (id) => {
    try {
      await api.todos.removeTag(id)
      set((state) => ({
        tags: state.tags.filter((entry) => entry.id !== id),
        tasks: state.tasks.map((task) => ({ ...task, tags: task.tags.filter((entry) => entry.id !== id) })),
        view: state.view === 'tag' && state.tagId === id ? 'board' : state.view,
        tagId: state.tagId === id ? null : state.tagId,
      }))
      // The same correction as a deleted list: the address must stop naming a tag that is gone.
      if (get().view === 'board' && !get().tagId) replaceTodoAddress(viewSelection(get()))
      void get().refreshCounts()
    } catch (error) {
      toastError(error)
    }
  },

  addStep: async (taskId, text) => {
    try {
      const { step } = await api.todos.addStep(taskId, text)
      void get().reloadSteps(taskId)
      return step
    } catch (error) {
      toastError(error)
      return null
    }
  },

  updateStep: async (taskId, stepId, patch) => {
    try {
      await api.todos.updateStep(taskId, stepId, patch)
      void get().reloadSteps(taskId)
    } catch (error) {
      toastError(error)
    }
  },

  removeStep: async (taskId, stepId) => {
    try {
      await api.todos.removeStep(taskId, stepId)
      void get().reloadSteps(taskId)
    } catch (error) {
      toastError(error)
    }
  },

  /** Re-reads one task so its step counts match the rows the detail panel is showing. */
  reloadSteps: async (taskId: string) => {
    try {
      const { task } = await api.todos.get(taskId)
      set((state) => ({
        tasks: state.tasks.map((entry) => (entry.id === taskId ? task : entry)),
        completed: state.completed.map((entry) => (entry.id === taskId ? task : entry)),
      }))
    } catch (error) {
      toastError(error)
    }
  },
}))

bindTodosStore(useTodos)

/**
 * Follow the address bar when the browser moves it.
 *
 * `popstate` is the back button, a forward, and a history entry the reader picked out of the bar's own
 * list — the moves the app was not asked for. A store that kept its own answer would leave the screen and
 * the address describing two different places, which is the failure this state was moved out of memory to
 * stop. The writers above announce their own changes through the same listener set, so the sync they
 * trigger is a comparison that finds nothing to do.
 *
 * The guard is for a build without a window: nothing here renders in one today, and an import that threw
 * on `addEventListener` would take the chat's task chips down with it, since they reach this store too.
 */
if (typeof window !== 'undefined') {
  subscribeToAddress(() => { useTodos.getState().syncFromAddress() })
}


