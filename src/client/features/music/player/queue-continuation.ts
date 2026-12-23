import type { MusicTrack } from '@shared/music/model'

export interface QueueContinuation {
  firstTrackId: string
  hasMore: () => boolean
  loadNext: () => Promise<readonly MusicTrack[]>
}

export interface PagedQueueContinuationInput {
  firstTrackId: string
  initialPage: number
  initialHasMore: boolean
  fetchPage: (page: number) => Promise<{ items?: MusicTrack[]; tracks?: MusicTrack[]; hasMore?: boolean; has_more?: boolean }>
  maxFailures?: number
}

const DEFAULT_MAX_FAILURES = 3
let activeContinuation: QueueContinuation | null = null

export function createPagedQueueContinuation(input: PagedQueueContinuationInput): QueueContinuation {
  let nextPage = input.initialPage + 1
  let more = input.initialHasMore
  let failures = 0
  const maxFailures = input.maxFailures ?? DEFAULT_MAX_FAILURES
  return {
    firstTrackId: input.firstTrackId,
    hasMore: () => more,
    loadNext: async () => {
      if (!more) return []
      try {
        const result = await input.fetchPage(nextPage)
        nextPage += 1
        more = Boolean(result.hasMore ?? result.has_more)
        failures = 0
        return result.tracks ?? result.items ?? []
      } catch (error) {
        failures += 1
        if (failures >= maxFailures) more = false
        throw error
      }
    },
  }
}

export function setQueueContinuation(continuation: QueueContinuation | null): void {
  activeContinuation = continuation
}

export function queueContinuationFor(queue: { tracks: readonly MusicTrack[] }): QueueContinuation | null {
  const first = queue.tracks[0]
  if (!first || !activeContinuation || activeContinuation.firstTrackId !== first.id) return null
  return activeContinuation
}

export function clearQueueContinuation(): void {
  activeContinuation = null
}