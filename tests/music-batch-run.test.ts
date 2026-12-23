// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { runBatch, uniqueTracksByIdentity } from '../src/client/features/music/player/batch-run'

describe('music batch runs', () => {
  it('deduplicates tracks by provider identity and preserves order', () => {
    const tracks = [
      { id: '1', provider: 'netease', providerId: 'a' },
      { id: '2', provider: 'netease', providerId: 'a' },
      { id: '3', provider: 'qq', providerId: 'a' },
    ]
    expect(uniqueTracksByIdentity(tracks).map((track) => track.id)).toEqual(['1', '3'])
  })

  it('runs bounded workers, records failures and reports progress', async () => {
    const progress: number[] = []
    const result = await runBatch([1, 2, 3, 4], {
      concurrency: 2,
      onProgress: ({ completed, failed }) => progress.push(completed * 10 + failed),
      run: async (item) => {
        if (item === 2) throw new Error('failed')
      },
    })
    expect(result.completed).toBe(3)
    expect(result.failed).toHaveLength(1)
    expect(progress.at(-1)).toBe(31)
  })
})