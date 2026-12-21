/** Mutable queues and metadata refresh coordination for the YouTube client store. */
import { saveYouTubeUiPrefs, type YouTubeUiPrefs } from './prefs'
import { messageOf } from './errors'
import type { MetadataRefreshSummary } from './metadata'
import type { YouTubeState } from './store'

/** Runtime shared by the YouTube action factories. */
export function createYoutubeStoreRuntime(
  set: (partial: Partial<YouTubeState> | ((state: YouTubeState) => Partial<YouTubeState>)) => void,
  get: () => YouTubeState,
) {
const writes = new Map<string, Promise<void>>()
let reloadGeneration = 0
let metadataGeneration = 0
let metadataController: AbortController | null = null

const serialize = <T>(key: string, write: () => Promise<T>): Promise<T> => {
  const previous = writes.get(key)
  // A failed predecessor still rejects to its caller; the queue only continues with later work.
  const run = previous ? previous.then(() => write(), () => write()) : write()
  const tail = run.then(() => undefined, () => undefined)
  writes.set(key, tail)
  void tail.then(() => {
    if (writes.get(key) === tail) writes.delete(key)
  })
  return run
}

const persist = (patch: Partial<YouTubeUiPrefs>) => {
  const next = { ...readPrefs(get()), ...patch }
  saveYouTubeUiPrefs(next)
  set(patch as Partial<YouTubeState>)
}

const beginMetadataRefresh = (ids: readonly string[]) => {
  metadataController?.abort()
  const controller = new AbortController()
  metadataController = controller
  const generation = ++metadataGeneration
  const uniqueIds = [...new Set(ids.filter((id) => id.trim().length > 0))]
  const total = uniqueIds.length
  set({
    metadataRefresh: {
      status: total > 0 ? 'loading' : 'success',
      total,
      completed: 0,
      succeeded: 0,
      failed: 0,
      failures: [],
      error: null,
    },
  })
  return { controller, generation, uniqueIds, total }
}

const recordMetadataProgress = (
  generation: number,
  result: { id: string; message?: string },
): void => {
  if (generation !== metadataGeneration) return
  set((state) => ({
    metadataRefresh: {
      ...state.metadataRefresh,
      completed: state.metadataRefresh.completed + 1,
      succeeded: state.metadataRefresh.succeeded + (result.message === undefined ? 1 : 0),
      failed: state.metadataRefresh.failed + (result.message === undefined ? 0 : 1),
      failures: result.message === undefined ? state.metadataRefresh.failures : [...state.metadataRefresh.failures, { id: result.id, message: result.message }],
    },
  }))
}

const finishMetadataRefresh = (
  generation: number,
  summary: MetadataRefreshSummary,
): MetadataRefreshSummary => {
  if (generation === metadataGeneration) {
    const status = summary.failed === 0 ? 'success' : summary.succeeded === 0 ? 'error' : 'partial'
    set((state) => ({
      metadataRefresh: {
        ...state.metadataRefresh,
        status,
        total: summary.total,
        completed: summary.total,
        succeeded: summary.succeeded,
        failed: summary.failed,
        failures: summary.failures,
        error: summary.failures[0]?.message ?? null,
      },
    }))
  }
  return summary
}

const failMetadataRefresh = (generation: number, error: unknown): void => {
  if (generation !== metadataGeneration) return
  set((state) => ({
    metadataRefresh: { ...state.metadataRefresh, status: 'error', error: messageOf(error) },
  }))
}
  const isReloadCurrent = (generation: number) => generation === reloadGeneration
  const nextReloadGeneration = () => ++reloadGeneration
  const isMetadataCurrent = (generation: number) => generation === metadataGeneration
  const endMetadataRefresh = (controller: AbortController) => {
    if (metadataController === controller) metadataController = null
  }
  return { serialize, persist, beginMetadataRefresh, recordMetadataProgress, finishMetadataRefresh, failMetadataRefresh, nextReloadGeneration, isReloadCurrent, isMetadataCurrent, endMetadataRefresh }
}

export type YouTubeStoreRuntime = ReturnType<typeof createYoutubeStoreRuntime>

function readPrefs(state: YouTubeState): YouTubeUiPrefs {
  return {
    sort: state.sort,
    range: state.range,
    sidebarWidth: state.sidebarWidth,
    sidebarCollapsed: state.sidebarCollapsed,
    splitRatio: state.splitRatio,
    showComments: state.showComments,
    expandedSections: state.expandedSections,
    expandedTags: state.expandedTags,
  }
}
