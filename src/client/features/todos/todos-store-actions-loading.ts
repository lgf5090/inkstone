
import { api, type TaskListEntry } from '../../lib/api'
import { parseTodoFilter } from '@shared/todos/filter-query'
import { type TaskStatsBucket, type TaskTag } from '@shared/todos/model'
import { pushTodoAddress, replaceTodoAddress } from './todo-address'
import type { TodosState } from './todos-store-types'
import { isCompletedPage, listingKey, listingParams, needsDirectory, offlineNow, toastError, viewSelection, withoutExcludedTags } from './todos-store-support'
import type { TodoStoreGet, TodoStoreSet } from './todos-store-action-context'

let listingSeq = 0
let loadMoreSeq = 0
let statsSeq = 0

export function createTodoLoadingActions(set: TodoStoreSet, get: TodoStoreGet): Pick<TodosState, 'load' | 'loadMore' | 'refreshCounts' | 'loadStats' | 'setStatsRange'> {
  return {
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
          ? { ...shared, completed: visible, completedTotal: page.total, completedYears: page.completedYears ?? [] }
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
  }
}
