import { afterEach, describe, expect, it } from 'vitest'
import type { MusicTrack } from '@shared/music/model'
import {
  clearQueueContinuation,
  createPagedQueueContinuation,
  queueContinuationFor,
  setQueueContinuation,
} from '../src/client/features/music/player/queue-continuation'

function track(id: string): MusicTrack {
  return { id } as MusicTrack
}

afterEach(() => clearQueueContinuation())

describe('music queue pagination continuation', () => {
  it('loads consecutive pages and stops when hasMore is false', async () => {
    const pages: number[] = []
    const continuation = createPagedQueueContinuation({
      firstTrackId: 'a',
      initialPage: 1,
      initialHasMore: true,
      fetchPage: async (page) => {
        pages.push(page)
        return { tracks: [track(`t${page}`)], hasMore: page < 3 }
      },
    })
    expect(continuation.hasMore()).toBe(true)
    expect((await continuation.loadNext()).map((item) => item.id)).toEqual(['t2'])
    expect(continuation.hasMore()).toBe(true)
    expect((await continuation.loadNext()).map((item) => item.id)).toEqual(['t3'])
    expect(continuation.hasMore()).toBe(false)
    expect(await continuation.loadNext()).toEqual([])
    expect(pages).toEqual([2, 3])
  })

  it('stops continuing after repeated page failures', async () => {
    const continuation = createPagedQueueContinuation({
      firstTrackId: 'a',
      initialPage: 1,
      initialHasMore: true,
      maxFailures: 2,
      fetchPage: async () => { throw new Error('offline') },
    })
    await expect(continuation.loadNext()).rejects.toThrow('offline')
    expect(continuation.hasMore()).toBe(true)
    await expect(continuation.loadNext()).rejects.toThrow('offline')
    expect(continuation.hasMore()).toBe(false)
  })

  it('matches only the queue whose first track registered it', () => {
    const continuation = createPagedQueueContinuation({
      firstTrackId: 'first',
      initialPage: 1,
      initialHasMore: true,
      fetchPage: async () => ({ tracks: [] }),
    })
    setQueueContinuation(continuation)
    expect(queueContinuationFor({ tracks: [track('first')] })).toBe(continuation)
    expect(queueContinuationFor({ tracks: [track('other')] })).toBeNull()
  })
})