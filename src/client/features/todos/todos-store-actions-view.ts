
import { pushTodoAddress, readTodoAddress, replaceTodoAddress } from './todo-address'
import type { TodosState } from './todos-store-types'
import { scheduleListing, runUndoLast, viewSelection } from './todos-store-support'
import type { TodoStoreGet, TodoStoreSet } from './todos-store-action-context'

export function createTodoViewActions(set: TodoStoreSet, get: TodoStoreGet): Pick<TodosState, 'undoLast' | 'setView' | 'setQuery' | 'applySavedFilter' | 'setSort' | 'setDueRange' | 'setCompletedRange' | 'setTimelineRange' | 'syncFromAddress'> {
  return {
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
  }
}
